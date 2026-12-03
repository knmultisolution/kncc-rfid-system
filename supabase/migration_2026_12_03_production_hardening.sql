-- KNCC Production hardening and updated attendance rules.
-- Apply AFTER migration_2026_12_03_attendance_reports_calendar.sql,
-- migration_2026_12_03_custom_role_permissions.sql, and
-- migration_2026_10_06_rfid_data_only.sql.
-- This migration is additive/non-destructive: it preserves existing rows.

begin;

-- Archive fields let the application retire a student without deleting
-- attendance, RFID scan events, comments, or other historical relationships.
alter table public.students
  add column if not exists archived_at timestamptz,
  add column if not exists archived_by uuid references public.profiles(id) on delete set null,
  add column if not exists archive_reason text;

create unique index if not exists uq_sectional_head_one_grade
  on public.sectional_head_assignments (sectional_head_id);

create index if not exists idx_students_active_grade_class
  on public.students (grade_id, class_id, full_name)
  where status = 'active';
create index if not exists idx_attendance_records_date_type_status
  on public.attendance_records (attendance_date, attendance_type, status);
create index if not exists idx_attendance_records_student_date_type
  on public.attendance_records (student_id, attendance_date, attendance_type);
create index if not exists idx_scan_events_scanned_at
  on public.attendance_scan_events (scanned_at desc);

-- Never permit permanent student deletion via the authenticated dashboard.
-- The Super Admin still has insert/update rights; archival is a status update.
drop policy if exists students_write on public.students;
drop policy if exists students_delete on public.students;
drop policy if exists students_super_admin_write on public.students;
create policy students_super_admin_insert
  on public.students for insert to authenticated
  with check (exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.role = 'super_admin' and p.status = 'approved'
  ));
create policy students_super_admin_update
  on public.students for update to authenticated
  using (exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.role = 'super_admin' and p.status = 'approved'
  ))
  with check (exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.role = 'super_admin' and p.status = 'approved'
  ));

create or replace function public.prevent_student_hard_delete()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  raise exception 'Permanent student deletion is disabled. Archive the student to preserve attendance and comments history.';
  return old;
end;
$$;

drop trigger if exists trg_prevent_student_hard_delete on public.students;
create trigger trg_prevent_student_hard_delete
before delete on public.students
for each row execute function public.prevent_student_hard_delete();

-- A single locked guard row serializes Super Admin role/status changes so the
-- existing three-approved-Super-Admin limit is enforced under concurrency.
create table if not exists public.super_admin_guard (
  guard_key boolean primary key default true check (guard_key = true),
  touched_at timestamptz not null default now()
);
insert into public.super_admin_guard (guard_key) values (true)
on conflict (guard_key) do nothing;
alter table public.super_admin_guard enable row level security;
revoke all on public.super_admin_guard from public, anon, authenticated;

create or replace function public.enforce_super_admin_capacity()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_other_approved integer;
  v_needs_guard boolean := false;
begin
  if tg_op = 'INSERT' then
    v_needs_guard := new.role = 'super_admin' and new.status = 'approved';
  else
    v_needs_guard := (new.role = 'super_admin' and new.status = 'approved')
      or (old.role = 'super_admin' and old.status = 'approved'
          and (new.role is distinct from old.role or new.status is distinct from old.status));
  end if;

  if v_needs_guard then
    perform 1 from public.super_admin_guard where guard_key = true for update;
  end if;

  if new.role = 'super_admin' and new.status = 'approved' then
    select count(*) into v_other_approved
    from public.profiles p
    where p.role = 'super_admin' and p.status = 'approved'
      and p.id is distinct from new.id;
    if v_other_approved >= 3 then
      raise exception 'The school is limited to three approved Super Admin accounts.';
    end if;
  end if;

  if tg_op = 'UPDATE' and old.role = 'super_admin' and old.status = 'approved'
     and not (new.role = 'super_admin' and new.status = 'approved') then
    select count(*) into v_other_approved
    from public.profiles p
    where p.role = 'super_admin' and p.status = 'approved'
      and p.id is distinct from old.id;
    if v_other_approved < 1 then
      raise exception 'The last approved Super Admin cannot be disabled or demoted.';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_enforce_super_admin_capacity on public.profiles;
create trigger trg_enforce_super_admin_capacity
before insert or update of role, status on public.profiles
for each row execute function public.enforce_super_admin_capacity();

-- Remove broad profile disclosure to pending/unapproved authenticated users.
-- A SECURITY DEFINER helper prevents recursive RLS evaluation on profiles.
create or replace function public.is_approved_super_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.status = 'approved' and p.role = 'super_admin'
  );
$$;
revoke all on function public.is_approved_super_admin() from public, anon;
grant execute on function public.is_approved_super_admin() to authenticated;

drop policy if exists profiles_select on public.profiles;
create policy profiles_select
  on public.profiles for select to authenticated
  using (id = auth.uid() or public.is_approved_super_admin());

-- Remove the school-calendar permission from role configuration. The table and
-- historical records remain in place but are no longer used for attendance.
delete from public.role_permissions where permission_key = 'school_calendar.manage';

update public.school_settings set late_after_time = time '08:30', updated_at = now() where id = 1;

create or replace function public.fix_kncc_late_cutoff()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.late_after_time := time '08:30';
  return new;
end;
$$;

drop trigger if exists trg_fix_kncc_late_cutoff on public.school_settings;
create trigger trg_fix_kncc_late_cutoff
before insert or update on public.school_settings
for each row execute function public.fix_kncc_late_cutoff();

-- A student who is archived/inactive/transferred/graduated must not keep
-- an active RFID credential. This update is in the same database transaction.
create or replace function public.disable_cards_for_inactive_students()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.status <> 'active' or new.archived_at is not null then
    update public.rfid_cards
    set status = 'disabled', disabled_at = coalesce(disabled_at, now()), updated_at = now()
    where student_id = new.id and status = 'active';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_disable_cards_for_inactive_students on public.students;
create trigger trg_disable_cards_for_inactive_students
after update of status, archived_at on public.students
for each row execute function public.disable_cards_for_inactive_students();

-- Backfill previously inactive/archived students so their old cards cannot scan.
update public.rfid_cards c
set status = 'disabled', disabled_at = coalesce(c.disabled_at, now()), updated_at = now()
where c.status = 'active'
  and exists (
    select 1 from public.students s
    where s.id = c.student_id and (s.status <> 'active' or s.archived_at is not null)
  );

-- Updated absence processor: every date is a working day. The job runs at
-- 08:35 Asia/Colombo and is idempotent. Manual historical processing is allowed.
create or replace function public.generate_daily_absences(p_attendance_date date default null)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_date date := coalesce(p_attendance_date, (now() at time zone 'Asia/Colombo')::date);
  v_now_local timestamp := now() at time zone 'Asia/Colombo';
  v_absent_after time := time '08:35';
  v_inserted integer := 0;
begin

  if v_date > (now() at time zone 'Asia/Colombo')::date then
    raise exception 'Cannot generate absences for a future date';
  end if;

  if v_date = (now() at time zone 'Asia/Colombo')::date
     and v_now_local::time < v_absent_after then
    raise exception 'Absence generation is available only after 08:35 Asia/Colombo time';
  end if;

  insert into public.attendance_records (
    student_id, attendance_date, scan_time, attendance_type, status,
    sync_status, is_manual_edit, absence_generated, edit_reason
  )
  select s.id, v_date,
         ((v_date + v_absent_after) at time zone 'Asia/Colombo'),
         'entry'::public.attendance_type,
         'absent'::public.attendance_status,
         'synced'::public.sync_status,
         false, true,
         'Automatically generated at 08:35 Asia/Colombo because no entry RFID scan was recorded.'
  from public.students s
  where s.status = 'active'
    and (s.registration_date is null or s.registration_date <= v_date)
    and s.archived_at is null
    and not exists (
      select 1 from public.attendance_records ar
      where ar.student_id = s.id
        and ar.attendance_date = v_date
        and ar.attendance_type = 'entry'
    )
  on conflict (student_id, attendance_date, attendance_type) do nothing;

  get diagnostics v_inserted = row_count;
  return v_inserted;
end;
$$;

revoke all on function public.generate_daily_absences(date) from public, anon, authenticated;
grant execute on function public.generate_daily_absences(date) to service_role;

-- Require a Supabase Auth AAL2 session for authenticated writes to high-risk
-- administrative tables. The middleware also enforces mandatory TOTP setup.
-- Service-role device/cron operations have no auth.uid() and continue to work.
create or replace function public.require_kncc_admin_mfa()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
begin
  if auth.uid() is not null and coalesce(auth.jwt()->>'aal', 'aal1') <> 'aal2' then
    raise exception 'Super Admin MFA verification is required for this action.';
  end if;
  if tg_op = 'DELETE' then return old; else return new; end if;
end;
$$;

drop trigger if exists trg_require_mfa_profiles on public.profiles;
create trigger trg_require_mfa_profiles before update of role, status on public.profiles
for each row when (old.role is distinct from new.role or old.status is distinct from new.status)
execute function public.require_kncc_admin_mfa();

drop trigger if exists trg_require_mfa_students on public.students;
create trigger trg_require_mfa_students before insert or update on public.students
for each row execute function public.require_kncc_admin_mfa();

drop trigger if exists trg_require_mfa_rfid_cards on public.rfid_cards;
create trigger trg_require_mfa_rfid_cards before insert or update on public.rfid_cards
for each row execute function public.require_kncc_admin_mfa();

drop trigger if exists trg_require_mfa_school_settings on public.school_settings;
create trigger trg_require_mfa_school_settings before insert or update on public.school_settings
for each row execute function public.require_kncc_admin_mfa();

drop trigger if exists trg_require_mfa_sectional_assignments on public.sectional_head_assignments;
create trigger trg_require_mfa_sectional_assignments before insert or update or delete on public.sectional_head_assignments
for each row execute function public.require_kncc_admin_mfa();

drop trigger if exists trg_require_mfa_role_permissions on public.role_permissions;
create trigger trg_require_mfa_role_permissions before insert or update or delete on public.role_permissions
for each row execute function public.require_kncc_admin_mfa();

drop trigger if exists trg_require_mfa_attendance_edits on public.attendance_records;
create trigger trg_require_mfa_attendance_edits before update on public.attendance_records
for each row execute function public.require_kncc_admin_mfa();

-- Audit changes to sensitive admin entities. Audit rows are write-only to the
-- trigger owner and remain readable only by approved Super Admins.
create or replace function public.audit_kncc_row_change()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := auth.uid();
  v_id uuid;
  v_action text;
  v_old jsonb;
  v_new jsonb;
begin
  if tg_op <> 'INSERT' then v_old := to_jsonb(old); end if;
  if tg_op <> 'DELETE' then v_new := to_jsonb(new); end if;
  if tg_table_name = 'school_settings' then
    v_id := null; -- school_settings uses an integer singleton key, not a UUID.
  else
    v_id := coalesce((v_new->>'id')::uuid, (v_old->>'id')::uuid);
  end if;
  v_action := lower(tg_table_name) || '.' || lower(tg_op);
  -- Keep audit data useful but avoid copying student addresses, guardian
  -- telephone numbers, dates of birth, profile email/phone, or full RFID UIDs.
  if tg_table_name = 'profiles' then
    v_old := case when v_old is null then null else jsonb_build_object('role', v_old->'role', 'status', v_old->'status') end;
    v_new := case when v_new is null then null else jsonb_build_object('role', v_new->'role', 'status', v_new->'status') end;
  elsif tg_table_name = 'students' then
    v_old := case when v_old is null then null else jsonb_build_object('status', v_old->'status', 'grade_id', v_old->'grade_id', 'class_id', v_old->'class_id', 'archived_at', v_old->'archived_at') end;
    v_new := case when v_new is null then null else jsonb_build_object('status', v_new->'status', 'grade_id', v_new->'grade_id', 'class_id', v_new->'class_id', 'archived_at', v_new->'archived_at') end;
  elsif tg_table_name = 'rfid_cards' then
    v_old := case when v_old is null then null else jsonb_build_object('student_id', v_old->'student_id', 'status', v_old->'status') end;
    v_new := case when v_new is null then null else jsonb_build_object('student_id', v_new->'student_id', 'status', v_new->'status') end;
  elsif tg_table_name = 'sectional_head_assignments' then
    v_old := case when v_old is null then null else jsonb_build_object('sectional_head_id', v_old->'sectional_head_id', 'grade_id', v_old->'grade_id') end;
    v_new := case when v_new is null then null else jsonb_build_object('sectional_head_id', v_new->'sectional_head_id', 'grade_id', v_new->'grade_id') end;
  elsif tg_table_name = 'role_permissions' then
    v_old := case when v_old is null then null else jsonb_build_object('role', v_old->'role', 'permission_key', v_old->'permission_key', 'enabled', v_old->'enabled') end;
    v_new := case when v_new is null then null else jsonb_build_object('role', v_new->'role', 'permission_key', v_new->'permission_key', 'enabled', v_new->'enabled') end;
  elsif tg_table_name = 'school_settings' then
    v_old := case when v_old is null then null else jsonb_build_object('school_name', v_old->'school_name', 'school_start_time', v_old->'school_start_time', 'late_after_time', v_old->'late_after_time', 'school_end_time', v_old->'school_end_time', 'entry_exit_cutover_time', v_old->'entry_exit_cutover_time', 'duplicate_scan_window_seconds', v_old->'duplicate_scan_window_seconds') end;
    v_new := case when v_new is null then null else jsonb_build_object('school_name', v_new->'school_name', 'school_start_time', v_new->'school_start_time', 'late_after_time', v_new->'late_after_time', 'school_end_time', v_new->'school_end_time', 'entry_exit_cutover_time', v_new->'entry_exit_cutover_time', 'duplicate_scan_window_seconds', v_new->'duplicate_scan_window_seconds') end;
  elsif tg_table_name = 'attendance_devices' then
    v_old := case when v_old is null then null else jsonb_build_object('device_name', v_old->'device_name', 'status', v_old->'status', 'location', v_old->'location') end;
    v_new := case when v_new is null then null else jsonb_build_object('device_name', v_new->'device_name', 'status', v_new->'status', 'location', v_new->'location') end;
  end if;
  insert into public.audit_logs(actor_id, action, entity_type, entity_id, details)
  values (v_actor, v_action, tg_table_name, v_id,
          jsonb_build_object('before', v_old, 'after', v_new));
  if tg_op = 'DELETE' then return old; else return new; end if;
end;
$$;

-- These triggers record changes without changing the application's data model.
drop trigger if exists trg_audit_profiles on public.profiles;
create trigger trg_audit_profiles after update on public.profiles
for each row when (old.role is distinct from new.role or old.status is distinct from new.status)
execute function public.audit_kncc_row_change();

drop trigger if exists trg_audit_students on public.students;
create trigger trg_audit_students after insert or update on public.students
for each row execute function public.audit_kncc_row_change();

drop trigger if exists trg_audit_rfid_cards on public.rfid_cards;
create trigger trg_audit_rfid_cards after insert or update on public.rfid_cards
for each row execute function public.audit_kncc_row_change();

drop trigger if exists trg_audit_sectional_head_assignments on public.sectional_head_assignments;
create trigger trg_audit_sectional_head_assignments after insert or update or delete on public.sectional_head_assignments
for each row execute function public.audit_kncc_row_change();

drop trigger if exists trg_audit_role_permissions on public.role_permissions;
create trigger trg_audit_role_permissions after insert or update or delete on public.role_permissions
for each row execute function public.audit_kncc_row_change();

drop trigger if exists trg_audit_attendance_devices on public.attendance_devices;
create trigger trg_audit_attendance_devices after insert or update on public.attendance_devices
for each row execute function public.audit_kncc_row_change();

drop trigger if exists trg_audit_school_settings on public.school_settings;
create trigger trg_audit_school_settings after insert or update on public.school_settings
for each row execute function public.audit_kncc_row_change();

create or replace function public.process_rfid_scan_with_signal(
  p_rfid_uid text,
  p_device_code text,
  p_scanned_at timestamptz default now(),
  p_signal_profile jsonb default '{}'::jsonb
)
returns table (
  result text,
  scan_event_id uuid,
  attendance_id uuid,
  attendance_type public.attendance_type,
  attendance_status public.attendance_status,
  student_id uuid,
  student_name text,
  signal_action text,
  signal_verified boolean,
  message text
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid text := upper(trim(p_rfid_uid));
  v_card public.rfid_cards%rowtype;
  v_student public.students%rowtype;
  v_device public.attendance_devices%rowtype;
  v_settings public.school_settings%rowtype;
  v_today date := (p_scanned_at at time zone 'Asia/Colombo')::date;
  v_has_entry boolean;
  v_auto_absent_id uuid;
  v_type public.attendance_type;
  v_status public.attendance_status;
  v_new_id uuid;
  v_event_id uuid;
  v_fp text;
  v_signal_present boolean := false;
  v_signal_action text := 'stored';
  v_signal_verified boolean := false;
  v_message text := 'RFID data stored; signal profile is not used for verification.';
begin
  if coalesce(v_uid, '') = '' or coalesce(trim(p_device_code), '') = '' then
    raise exception 'RFID UID and device code are required';
  end if;

  perform pg_advisory_xact_lock(hashtext(v_uid));

  select * into v_device
  from public.attendance_devices
  where device_code = trim(p_device_code);

  if v_device.id is null then
    return query select 'device_unknown', null::uuid, null::uuid, null::public.attendance_type,
      null::public.attendance_status, null::uuid, null::text, 'not_provided', false, 'Unknown device.';
    return;
  end if;

  -- Keep the RC522 profile for history only. It is never used to accept/reject
  -- a card in this data-only mode.
  if jsonb_typeof(coalesce(p_signal_profile, '{}'::jsonb)) = 'object'
     and coalesce(p_signal_profile::text, '{}') <> '{}' then
    v_signal_present := true;
    if coalesce(p_signal_profile->>'uid_size','') <> ''
       or coalesce(p_signal_profile->>'sak','') <> ''
       or coalesce(p_signal_profile->>'picc_type','') <> '' then
      v_fp := md5(
        concat_ws('|',
          coalesce(p_signal_profile->>'uid_size',''),
          upper(coalesce(p_signal_profile->>'sak','')),
          upper(coalesce(p_signal_profile->>'picc_type',''))
        )
      );
    end if;
  end if;

  select * into v_card
  from public.rfid_cards
  where upper(rfid_uid) = v_uid;

  -- Unknown/inactive/unassigned cards are still recorded in scan history,
  -- but cannot create a student attendance record until assigned.
  if v_card.id is null or v_card.status <> 'active' or v_card.student_id is null then
    insert into public.attendance_scan_events (
      device_id, rfid_card_id, student_id, rfid_uid, scanned_at,
      signal_profile, signal_fingerprint, verification_status, verification_message
    ) values (
      v_device.id, v_card.id, v_card.student_id, v_uid, p_scanned_at,
      case when v_signal_present then p_signal_profile else null end,
      v_fp,
      'card_invalid',
      'Card not registered as an active student card.'
    ) returning id into v_event_id;

    update public.attendance_devices
    set last_scan_at = p_scanned_at, status = 'online', updated_at = now()
    where id = v_device.id;

    return query select 'card_invalid', v_event_id, null::uuid, null::public.attendance_type,
      null::public.attendance_status, v_card.student_id,
      (select full_name from public.students where id = v_card.student_id),
      'stored_only', false,
      'RFID scan saved. Card is not assigned to an active student.';
    return;
  end if;

  -- Serialize all scans for this student, even when multiple cards are assigned.
  perform pg_advisory_xact_lock(hashtext(v_card.student_id::text));

  select * into v_student from public.students where id = v_card.student_id;
  if v_student.id is null or v_student.status <> 'active' or v_student.archived_at is not null then
    insert into public.attendance_scan_events (
      device_id, rfid_card_id, student_id, rfid_uid, scanned_at,
      signal_profile, signal_fingerprint, verification_status, verification_message
    ) values (
      v_device.id, v_card.id, v_card.student_id, v_uid, p_scanned_at,
      case when v_signal_present then p_signal_profile else null end,
      v_fp, 'student_inactive', 'Card owner is not an active student; attendance was not recorded.'
    ) returning id into v_event_id;
    update public.attendance_devices set last_scan_at = p_scanned_at, status = 'online', updated_at = now()
    where id = v_device.id;
    return query select 'student_inactive', v_event_id, null::uuid, null::public.attendance_type,
      null::public.attendance_status, v_card.student_id, v_student.full_name,
      'stored_only', false, 'Student is inactive or archived. No attendance was recorded.';
    return;
  end if;

  -- First observed profile is stored as reference/history, but is NOT checked.
  if v_card.signal_fingerprint is null and v_fp is not null then
    update public.rfid_cards
    set signal_profile = p_signal_profile,
        signal_fingerprint = v_fp,
        first_signal_captured_at = coalesce(first_signal_captured_at, p_scanned_at),
        updated_at = now()
    where id = v_card.id;
    v_signal_action := 'stored_first';
    v_message := 'First RFID signal profile stored; signal verification is disabled.';
  end if;

  select * into v_settings from public.school_settings where id = 1;
  if v_settings.id is null then
    raise exception 'School attendance settings have not been configured by Super Admin';
  end if;

  -- If the 08:35 absence job already created an ENTRY placeholder, the
  -- first real scan must convert that row; it must NOT be treated as EXIT.
  select id into v_auto_absent_id
  from public.attendance_records
  where student_id = v_card.student_id
    and attendance_date = v_today
    and attendance_type = 'entry'
    and absence_generated = true
  for update;

  select exists (
    select 1 from public.attendance_records
    where student_id = v_card.student_id
      and attendance_date = v_today
      and attendance_type = 'entry'
  ) into v_has_entry;

  v_type := case
    when v_auto_absent_id is not null then 'entry'::public.attendance_type
    when v_has_entry then 'exit'::public.attendance_type
    else 'entry'::public.attendance_type
  end;
  v_status := case
    when v_type = 'entry' and (p_scanned_at at time zone 'Asia/Colombo')::time > time '08:30'
      then 'late'::public.attendance_status
    else 'present'::public.attendance_status
  end;

  -- Every physical scan of a known active card is saved.
  insert into public.attendance_scan_events (
    device_id, rfid_card_id, student_id, rfid_uid, scanned_at,
    signal_profile, signal_fingerprint, verification_status,
    verification_message, attendance_type, attendance_status
  ) values (
    v_device.id, v_card.id, v_card.student_id, v_uid, p_scanned_at,
    case when v_signal_present then p_signal_profile else null end,
    v_fp,
    'received',
    v_message, v_type, v_status
  ) returning id into v_event_id;

  -- Preserve the existing duplicate-scan window.
  if v_card.last_scanned_at is not null
     and p_scanned_at - v_card.last_scanned_at
       < make_interval(secs => v_settings.duplicate_scan_window_seconds) then
    update public.attendance_scan_events
    set verification_status = 'duplicate_blocked',
        verification_message = 'Raw scan saved; duplicate attendance window blocked a new attendance record.'
    where id = v_event_id;

    update public.rfid_cards
    set last_scanned_at = p_scanned_at, updated_at = now()
    where id = v_card.id;

    update public.attendance_devices
    set last_scan_at = p_scanned_at, status = 'online', updated_at = now()
    where id = v_device.id;

    return query select 'duplicate_blocked', v_event_id, null::uuid, v_type, v_status,
      v_card.student_id,
      (select full_name from public.students where id = v_card.student_id),
      v_signal_action, false,
      'Scan saved; duplicate attendance record was blocked.';
    return;
  end if;

  if v_auto_absent_id is not null then
    update public.attendance_records
    set rfid_card_id = v_card.id,
        device_id = v_device.id,
        scan_time = p_scanned_at,
        status = v_status,
        rfid_uid = v_uid,
        signal_profile = case when v_signal_present then p_signal_profile else null end,
        signal_fingerprint = v_fp,
        scan_event_id = v_event_id,
        sync_status = 'synced'::public.sync_status,
        absence_generated = false,
        edit_reason = case when v_status = 'late'
          then 'Automatically generated absence converted to LATE by a subsequent RFID entry scan.'
          else 'Automatically generated absence converted to PRESENT by a subsequent RFID entry scan.'
        end
    where id = v_auto_absent_id
    returning id into v_new_id;
  else
    insert into public.attendance_records (
      student_id, rfid_card_id, device_id, attendance_date, scan_time,
      attendance_type, status, rfid_uid, signal_profile, signal_fingerprint, scan_event_id
    ) values (
      v_card.student_id, v_card.id, v_device.id, v_today, p_scanned_at,
      v_type, v_status, v_uid,
      case when v_signal_present then p_signal_profile else null end,
      v_fp, v_event_id
    ) on conflict (student_id, attendance_date, attendance_type) do nothing
    returning id into v_new_id;
  end if;

  if v_new_id is not null then
    update public.attendance_scan_events
    set verification_message = case
      when v_auto_absent_id is not null then 'RFID entry scan converted the automatically generated ABSENT record to ' || upper(v_status::text) || '.'
      else verification_message
    end
    where id = v_event_id;
  end if;

  if v_new_id is null then
    update public.attendance_scan_events
    set verification_status = 'duplicate_blocked',
        verification_message = 'Raw scan saved; an attendance record for this type already exists.',
        attendance_record_id = null
    where id = v_event_id;
  else
    update public.attendance_scan_events
    set attendance_record_id = v_new_id
    where id = v_event_id;
  end if;

  update public.rfid_cards
  set last_scanned_at = p_scanned_at, updated_at = now()
  where id = v_card.id;

  update public.attendance_devices
  set last_scan_at = p_scanned_at, status = 'online', updated_at = now()
  where id = v_device.id;

  if v_new_id is null then
    return query select 'duplicate_blocked', v_event_id, null::uuid, v_type, v_status,
      v_card.student_id,
      (select full_name from public.students where id = v_card.student_id),
      v_signal_action, false,
      'Scan saved; an attendance record for this type already exists.';
  else
    return query select 'ok', v_event_id, v_new_id, v_type, v_status,
      v_card.student_id,
      (select full_name from public.students where id = v_card.student_id),
      v_signal_action, false,
      v_message;
  end if;
end;
$$;


revoke all on function public.process_rfid_scan_with_signal(text, text, timestamptz, jsonb) from public, anon, authenticated;
grant execute on function public.process_rfid_scan_with_signal(text, text, timestamptz, jsonb) to service_role;

commit;
