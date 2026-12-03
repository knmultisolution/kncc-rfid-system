-- KNCC attendance/report optimisation migration (2026-12-03)
-- Run after schema.sql, supabase-security-upgrade.sql,
-- migration_2026_10_04_rfid_signal_history.sql and
-- migration_2026_10_06_rfid_data_only.sql.
-- Adds an admin-maintained school calendar, automated daily absences,
-- the 08:30 Asia/Colombo late cutoff, and a safe late-scan conversion path.

begin;

alter table public.attendance_records
  add column if not exists absence_generated boolean not null default false;

create table if not exists public.school_calendar (
  id uuid primary key default gen_random_uuid(),
  calendar_date date not null unique,
  is_school_day boolean not null default false,
  title text not null,
  notes text,
  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_school_calendar_date on public.school_calendar(calendar_date);
alter table public.school_calendar enable row level security;

drop policy if exists school_calendar_select on public.school_calendar;
create policy school_calendar_select on public.school_calendar
  for select to authenticated
  using (exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.status = 'approved' and p.role is not null
  ));

drop policy if exists school_calendar_admin_write on public.school_calendar;
create policy school_calendar_admin_write on public.school_calendar
  for all to authenticated
  using (exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.status = 'approved' and p.role = 'super_admin'
  ))
  with check (exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.status = 'approved' and p.role = 'super_admin'
  ));

grant select, insert, update, delete on public.school_calendar to authenticated;

-- Set the requested school late cutoff to 08:30 Sri Lanka time.
insert into public.school_settings (id, late_after_time) values (1, '08:30')
on conflict (id) do nothing;

-- Upgrade the original default once, but preserve any cutoff a Super Admin
-- has already customized after the first rollout.
update public.school_settings
set late_after_time = '08:30', updated_at = now()
where id = 1 and late_after_time = '07:45';

-- Generate one absent ENTRY placeholder per active student on a school day.
-- By default Monday-Friday are school days; school_calendar can mark holidays
-- and can explicitly add special Saturday/Sunday working days.
create or replace function public.generate_daily_absences(p_attendance_date date default null)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_date date := coalesce(p_attendance_date, (now() at time zone 'Asia/Colombo')::date);
  v_cutoff time;
  v_is_school_day boolean;
  v_inserted integer := 0;
begin
  select late_after_time into v_cutoff from public.school_settings where id = 1;
  if v_cutoff is null then
    v_cutoff := time '08:30';
  end if;

  if v_date > (now() at time zone 'Asia/Colombo')::date then
    raise exception 'Cannot generate absences for a future date';
  end if;

  if v_date = (now() at time zone 'Asia/Colombo')::date
     and (now() at time zone 'Asia/Colombo')::time < v_cutoff then
    raise exception 'Absence generation is available only after the late cutoff (%)', v_cutoff;
  end if;

  select is_school_day into v_is_school_day
  from public.school_calendar where calendar_date = v_date;
  if not found then
    v_is_school_day := extract(isodow from v_date) between 1 and 5;
  end if;

  if not v_is_school_day then
    return 0;
  end if;

  insert into public.attendance_records (
    student_id, attendance_date, scan_time, attendance_type, status,
    sync_status, is_manual_edit, absence_generated, edit_reason
  )
  select s.id, v_date,
         ((v_date + v_cutoff) at time zone 'Asia/Colombo'),
         'entry'::public.attendance_type,
         'absent'::public.attendance_status,
         'synced'::public.sync_status,
         false, true,
         'Automatically generated after the 08:30 Asia/Colombo cutoff; no entry scan was recorded.'
  from public.students s
  where s.status = 'active'
    and s.registration_date <= v_date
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

-- Audit Super Admin edits to attendance records. The existing RLS policy on
-- attendance_records already restricts UPDATE to approved Super Admins.
create or replace function public.audit_attendance_record_manual_update()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.is_manual_edit = true and (
    old.student_id is distinct from new.student_id or
    old.attendance_date is distinct from new.attendance_date or
    old.scan_time is distinct from new.scan_time or
    old.attendance_type is distinct from new.attendance_type or
    old.status is distinct from new.status or
    old.edit_reason is distinct from new.edit_reason
  ) then
    insert into public.audit_logs(actor_id, action, entity_type, entity_id, details)
    values (
      auth.uid(), 'attendance.manual_edit', 'attendance_record', new.id,
      jsonb_build_object('before', to_jsonb(old), 'after', to_jsonb(new), 'reason', new.edit_reason)
    );
  end if;
  return new;
end;
$$;

drop trigger if exists trg_audit_attendance_manual_update on public.attendance_records;
create trigger trg_audit_attendance_manual_update
after update on public.attendance_records
for each row execute function public.audit_attendance_record_manual_update();

commit;

-- KNCC RFID data-only scan processing update
-- Run after the existing RFID signal-history migration.
-- This keeps UID + signal diagnostics for history, but NEVER blocks a
-- registered active card because of signal mismatch.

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

  -- If the attendance scheduler already created an automatic absent placeholder,
  -- the first late RFID scan must convert that row to Late ENTRY, not EXIT.
  select id into v_auto_absent_id
  from public.attendance_records
  where student_id = v_card.student_id
    and attendance_date = v_today
    and attendance_type = 'entry'
    and status = 'absent'
    and absence_generated = true
  for update;

  if v_auto_absent_id is not null then
    v_has_entry := false;
    v_type := 'entry'::public.attendance_type;
  else
    select exists (
      select 1 from public.attendance_records
      where student_id = v_card.student_id
        and attendance_date = v_today
        and attendance_type = 'entry'
    ) into v_has_entry;
    v_type := case when v_has_entry then 'exit'::public.attendance_type else 'entry'::public.attendance_type end;
  end if;

  v_status := case
    when v_type = 'entry' and (p_scanned_at at time zone 'Asia/Colombo')::time > v_settings.late_after_time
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
    'verified',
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
        absence_generated = false,
        edit_reason = null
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
