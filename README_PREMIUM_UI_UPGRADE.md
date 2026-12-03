> **Superseded by the current attendance/security implementation:** this earlier UI-upgrade note describes the prior calendar behavior. Follow `README_PRODUCTION_UPGRADE.md` for the authoritative latest business rules and deployment steps.

# KNCC Premium UI Upgrade

## Included
- Premium navy and gold visual system with refined cards, controls, navigation and subtle page transitions.
- Light / Dark / System appearance selector in the top bar. System is the default. Preference is stored in the current browser using localStorage.
- Reduced-motion support for users who request reduced animation.
- Custom role-level module permissions in **Roles & Permissions**. The Super Admin can configure Principal, Sectional Head and Teacher access and save changes to Supabase.
- Sidebar and middleware route access follow the saved module permissions.
- Reports export controls and comment creation follow their respective permissions.
- Supabase RLS checks are retained for class/grade scope and Super Admin-only protected writes; the new migration adds permission checks to student, attendance and comment read/insert policies.
- Vercel Cron and device API routes remain outside page-session middleware. This avoids redirecting scheduled cron requests to the login page.

## Apply the database migration
Run this file in Supabase SQL Editor after the existing schema and attendance/calendar migrations:

`supabase/migration_2026_12_03_custom_role_permissions.sql`

The migration creates `public.role_permissions`, seeds current defaults for all roles, adds `public.current_user_has_permission(text)`, and updates the relevant RLS read/insert policies. It preserves teacher class and sectional-head grade scope. Super Admin always keeps full access.

## Local verification

```bash
npm ci
npm run typecheck
npm run build
npm run dev
```

## Theme behavior
- Default: System.
- Choices: System, Light, Dark.
- Preference is saved in the browser (localStorage); it is not synchronized between different browsers/devices.
- Page animation is subtle and respects `prefers-reduced-motion`.

## Permission behavior
- The Super Admin permission column is always enabled and cannot be changed.
- Protected management/write permissions remain Super Admin-only because existing database policies intentionally restrict them.
- Other module access can be independently enabled/disabled for the staff roles.
- Existing database row-level security continues to restrict student and attendance data to the assigned class/grade.
- Run the migration before using the custom permission editor. Until then, the application falls back to the existing role map.

## Preserved application areas
The upgrade keeps the existing attendance pages, 8:30 AM setting, reports, absent generation and school calendar, RFID scan/device APIs, device status and sync functionality, authentication, and the existing database migrations.
