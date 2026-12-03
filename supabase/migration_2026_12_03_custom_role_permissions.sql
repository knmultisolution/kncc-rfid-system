-- KNCC: Custom role module permissions
-- Run after the existing KNCC schema and role-scoping migrations.
-- This migration adds feature-level access switches without weakening the
-- existing class/grade scoping or Super Admin-only write policies.

begin;

create table if not exists public.role_permissions (
  role text not null check (role in ('super_admin', 'principal', 'sectional_head', 'teacher')),
  permission_key text not null,
  enabled boolean not null default false,
  updated_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now(),
  primary key (role, permission_key)
);

create index if not exists idx_role_permissions_role_enabled
  on public.role_permissions (role, enabled);

alter table public.role_permissions enable row level security;

drop policy if exists role_permissions_read_approved on public.role_permissions;
create policy role_permissions_read_approved
  on public.role_permissions for select to authenticated
  using (
    exists (
      select 1 from public.profiles p
      where p.id = auth.uid() and p.status = 'approved' and p.role is not null
    )
  );

drop policy if exists role_permissions_manage_super_admin on public.role_permissions;
create policy role_permissions_manage_super_admin
  on public.role_permissions for all to authenticated
  using (
    exists (
      select 1 from public.profiles p
      where p.id = auth.uid() and p.role = 'super_admin' and p.status = 'approved'
    )
  )
  with check (
    exists (
      select 1 from public.profiles p
      where p.id = auth.uid() and p.role = 'super_admin' and p.status = 'approved'
    )
  );

-- Default feature access mirrors the existing navigation roles. Super Admin
-- is always treated as fully allowed by the helper below.
with permission_defaults(role, permission_key, enabled) as (
  values
    ('super_admin','dashboard.view',true),
    ('super_admin','live_attendance.view',true),
    ('super_admin','students.view',true),
    ('super_admin','students.manage',true),
    ('super_admin','academics.manage',true),
    ('super_admin','rfid_cards.manage',true),
    ('super_admin','attendance.view',true),
    ('super_admin','attendance.edit',true),
    ('super_admin','reports.view',true),
    ('super_admin','reports.export',true),
    ('super_admin','comments.view',true),
    ('super_admin','comments.add',true),
    ('super_admin','rfid_devices.manage',true),
    ('super_admin','offline_sync.manage',true),
    ('super_admin','users.manage',true),
    ('super_admin','access_requests.manage',true),
    ('super_admin','roles_permissions.manage',true),
    ('super_admin','audit_logs.view',true),
    ('super_admin','settings.manage',true),
    ('super_admin','school_calendar.manage',true),

    ('principal','dashboard.view',true),
    ('principal','live_attendance.view',true),
    ('principal','students.view',true),
    ('principal','students.manage',false),
    ('principal','academics.manage',false),
    ('principal','rfid_cards.manage',false),
    ('principal','attendance.view',true),
    ('principal','attendance.edit',false),
    ('principal','reports.view',true),
    ('principal','reports.export',true),
    ('principal','comments.view',true),
    ('principal','comments.add',true),
    ('principal','rfid_devices.manage',false),
    ('principal','offline_sync.manage',false),
    ('principal','users.manage',false),
    ('principal','access_requests.manage',false),
    ('principal','roles_permissions.manage',false),
    ('principal','audit_logs.view',false),
    ('principal','settings.manage',false),
    ('principal','school_calendar.manage',false),

    ('sectional_head','dashboard.view',true),
    ('sectional_head','live_attendance.view',true),
    ('sectional_head','students.view',true),
    ('sectional_head','students.manage',false),
    ('sectional_head','academics.manage',false),
    ('sectional_head','rfid_cards.manage',false),
    ('sectional_head','attendance.view',true),
    ('sectional_head','attendance.edit',false),
    ('sectional_head','reports.view',true),
    ('sectional_head','reports.export',true),
    ('sectional_head','comments.view',true),
    ('sectional_head','comments.add',true),
    ('sectional_head','rfid_devices.manage',false),
    ('sectional_head','offline_sync.manage',false),
    ('sectional_head','users.manage',false),
    ('sectional_head','access_requests.manage',false),
    ('sectional_head','roles_permissions.manage',false),
    ('sectional_head','audit_logs.view',false),
    ('sectional_head','settings.manage',false),
    ('sectional_head','school_calendar.manage',false),

    ('teacher','dashboard.view',true),
    ('teacher','live_attendance.view',true),
    ('teacher','students.view',true),
    ('teacher','students.manage',false),
    ('teacher','academics.manage',false),
    ('teacher','rfid_cards.manage',false),
    ('teacher','attendance.view',true),
    ('teacher','attendance.edit',false),
    ('teacher','reports.view',true),
    ('teacher','reports.export',true),
    ('teacher','comments.view',true),
    ('teacher','comments.add',true),
    ('teacher','rfid_devices.manage',false),
    ('teacher','offline_sync.manage',false),
    ('teacher','users.manage',false),
    ('teacher','access_requests.manage',false),
    ('teacher','roles_permissions.manage',false),
    ('teacher','audit_logs.view',false),
    ('teacher','settings.manage',false),
    ('teacher','school_calendar.manage',false)
)
insert into public.role_permissions (role, permission_key, enabled)
select role, permission_key, enabled from permission_defaults
on conflict (role, permission_key) do nothing;

-- Internal permission predicate for use in future RLS policies and server code.
-- Super Admin cannot accidentally lock themselves out.
create or replace function public.current_user_has_permission(p_permission_key text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select case
    when exists (
      select 1 from public.profiles p
      where p.id = auth.uid() and p.status = 'approved' and p.role = 'super_admin'
    ) then true
    else exists (
      select 1
      from public.profiles p
      join public.role_permissions rp on rp.role = p.role
      where p.id = auth.uid()
        and p.status = 'approved'
        and rp.permission_key = p_permission_key
        and rp.enabled = true
    )
  end;
$$;

revoke all on function public.current_user_has_permission(text) from public;
grant execute on function public.current_user_has_permission(text) to authenticated;

grant select, insert, update, delete on public.role_permissions to authenticated;


-- Feature-level read/insert checks. Class and grade visibility continues to be
-- constrained by the existing teacher_assignments / sectional_head_assignments.
drop policy if exists students_select on public.students;
create policy students_select
  on public.students for select to authenticated
  using (
    (public.current_user_has_permission('students.view') or public.current_user_has_permission('reports.view'))
    and exists (
      select 1 from public.profiles p
      where p.id = auth.uid() and p.status = 'approved' and p.role is not null
        and (
          p.role in ('super_admin', 'principal')
          or (p.role = 'teacher' and exists (
            select 1 from public.teacher_assignments ta
            where ta.teacher_id = p.id and ta.class_id = public.students.class_id
          ))
          or (p.role = 'sectional_head' and exists (
            select 1 from public.sectional_head_assignments sha
            where sha.sectional_head_id = p.id and sha.grade_id = public.students.grade_id
          ))
        )
    )
  );

drop policy if exists attendance_records_select on public.attendance_records;
create policy attendance_records_select
  on public.attendance_records for select to authenticated
  using (
    (public.current_user_has_permission('attendance.view') or public.current_user_has_permission('reports.view'))
    and exists (
      select 1 from public.profiles p
      where p.id = auth.uid() and p.status = 'approved' and p.role is not null
        and (
          p.role in ('super_admin', 'principal')
          or exists (
            select 1 from public.students s
            where s.id = public.attendance_records.student_id
              and (
                (p.role = 'teacher' and exists (
                  select 1 from public.teacher_assignments ta
                  where ta.teacher_id = p.id and ta.class_id = s.class_id
                ))
                or (p.role = 'sectional_head' and exists (
                  select 1 from public.sectional_head_assignments sha
                  where sha.sectional_head_id = p.id and sha.grade_id = s.grade_id
                ))
              )
          )
        )
    )
  );

drop policy if exists comments_select on public.comments;
create policy comments_select
  on public.comments for select to authenticated
  using (
    public.current_user_has_permission('comments.view')
    and exists (
      select 1 from public.profiles p
      where p.id = auth.uid() and p.status = 'approved' and p.role is not null
        and (
          p.role in ('super_admin', 'principal')
          or exists (
            select 1 from public.students s
            where s.id = public.comments.student_id
              and (
                (p.role = 'teacher' and exists (
                  select 1 from public.teacher_assignments ta
                  where ta.teacher_id = p.id and ta.class_id = s.class_id
                ))
                or (p.role = 'sectional_head' and exists (
                  select 1 from public.sectional_head_assignments sha
                  where sha.sectional_head_id = p.id and sha.grade_id = s.grade_id
                ))
              )
          )
        )
    )
  );

drop policy if exists comments_insert on public.comments;
create policy comments_insert
  on public.comments for insert to authenticated
  with check (
    author_id = auth.uid()
    and public.current_user_has_permission('comments.add')
    and exists (select 1 from public.profiles p where p.id = auth.uid() and p.status = 'approved' and p.role is not null)
    and exists (
      select 1 from public.students s
      where s.id = public.comments.student_id
        and exists (
          select 1 from public.profiles p
          where p.id = auth.uid() and p.status = 'approved' and p.role is not null
            and (
              p.role in ('super_admin', 'principal')
              or (p.role = 'teacher' and exists (
                select 1 from public.teacher_assignments ta
                where ta.teacher_id = p.id and ta.class_id = s.class_id
              ))
              or (p.role = 'sectional_head' and exists (
                select 1 from public.sectional_head_assignments sha
                where sha.sectional_head_id = p.id and sha.grade_id = s.grade_id
              ))
            )
        )
    )
  );


drop policy if exists comments_delete on public.comments;
create policy comments_delete
  on public.comments for delete to authenticated
  using (
    public.current_user_has_permission('comments.view')
    and (
      author_id = auth.uid()
      or exists (
        select 1 from public.profiles p
        where p.id = auth.uid() and p.role = 'super_admin' and p.status = 'approved'
      )
    )
  );

commit;
