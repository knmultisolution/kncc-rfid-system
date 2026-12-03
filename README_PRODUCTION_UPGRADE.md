# KNCC RFID Attendance System – Production Upgrade

This code upgrade preserves the existing Next.js 14 + Supabase architecture and the existing RFID device contract. It must be deployed with an additive database migration; do not reset the live database.

## Updated business rules

- Timezone is `Asia/Colombo`.
- Entry at or before 08:30 is `present`.
- Entry after 08:30 is `late`.
- Both `present` and `late` count as attended in attendance percentages and the combined Present total.
- The fixed 08:30 cutoff marks a later entry scan as `late`; the 08:35 daily job creates an `absent` entry for every active, unarchived student without an entry scan.
- All seven days are working days. No school-calendar, holiday or weekend checks are used.
- A later valid scan converts the automatic absent placeholder into a real `present` or `late` ENTRY record. It is not interpreted as an EXIT scan.
- The scan processor and absence job are idempotent and rely on the existing unique key for one entry/exit per student/date.

## New functionality in the source

- Server-generated downloadable PDF route: `/api/reports/pdf`.
- Separate daily Present (Present + Late) and Absent PDF downloads.
- PDF report support for daily, monthly, grade, class, student history (including archived students) and raw scan activity. Raw scan exports are restricted to the selected authorized student scope.
- Reports use the authenticated Supabase session and existing RLS scope; the service-role key is not used by the PDF route.
- Sectional Head assignment can be changed by Super Admin; the database unique index keeps one grade per Sectional Head.
- Super Admin TOTP MFA setup and AAL2 checks are enforced through middleware and high-risk database triggers, including school settings updates. The 08:30 late cutoff is fixed by the database and UI.
- Student removal is changed to archival. Historical attendance, comments and scan events are retained; active RFID cards are disabled automatically for inactive students.
- School Calendar is removed from navigation and its old route redirects to Reports. The old table and data are intentionally preserved.
- Audit triggers cover profile role/status changes, student changes, RFID card changes, Sectional Head assignments, role permissions and device configuration changes. Sensitive personal fields are intentionally excluded from these audit details.

## Database migration order

Back up the database first. Apply only migrations that have not already been applied, in this order:

For a **new empty database**, use this complete order:

1. `supabase/supabase-schema-preflight.sql`.
2. `supabase/schema.sql`.
3. `supabase/supabase-security-upgrade.sql`.
4. `supabase/supabase-branding-and-access-upgrade.sql`.
5. `supabase/migration_2026_09_09_sync_queue_columns.sql`.
6. `supabase/migration_2026_09_29_role_scoping.sql`.
7. `supabase/migration_2026_10_04_rfid_signal_history.sql`.
8. `supabase/migration_2026_10_06_rfid_data_only.sql`.
9. `supabase/migration_2026_12_03_attendance_reports_calendar.sql`.
10. `supabase/migration_2026_12_03_custom_role_permissions.sql`.
11. `supabase/migration_2026_12_03_production_hardening.sql`.

For an **existing database**, do not rerun `schema.sql` or any migration already applied. Review the migration history and current schema, make a verified backup, apply only missing migrations in dependency order on a staging copy, and compare data counts before production. The three dated 2026-12-03/04 migrations are the latest feature and hardening layer; the preceding migrations are dependencies that may already be installed.

The new migration is additive apart from replacing RLS policies and functions. It does not drop `school_calendar` or delete existing student, card, attendance, comment, scan-event or audit rows. It adds student archival columns, report indexes, Super Admin capacity enforcement, AAL2 triggers and replaces the automatic absence/scan functions. The student delete policy is removed and a database trigger blocks hard deletion even through an accidental service-role API call; only archival is supported. Authenticated Super Admin insert/update remains available.

**Before running the migration on production:** take a verified backup; inspect existing Sectional Head assignments for duplicates; confirm the 12/03 migrations have run; apply on a staging copy first; compare student/attendance counts before and after.

## Vercel and Supabase configuration

Keep the existing environment variables:

- `NEXT_PUBLIC_SUPABASE_URL`
- `NEXT_PUBLIC_SUPABASE_ANON_KEY`
- `SUPABASE_SERVICE_ROLE_KEY` – server-side only; never expose in browser code
- `DEVICE_API_SECRET`
- `CRON_SECRET` – long random secret, at least 32 bytes

The existing `vercel.json` schedules `/api/cron/generate-absences` at `03:05 UTC`, which is 08:35 in Sri Lanka. Vercel Cron runs daily, including weekends. Confirm that the deployment platform's cron feature is enabled and that `CRON_SECRET` is configured.

## Mandatory Super Admin MFA

1. Enable Supabase Auth TOTP MFA in the Supabase project.
2. Confirm the project Auth policy supports/enforces AAL2 for sensitive operations.
3. Deploy the app and sign in as each approved Super Admin.
4. Complete setup at `/security/mfa` with an authenticator app.
5. Test that a Super Admin at AAL1 is redirected to `/security/mfa` and that a verified AAL2 session can access administration pages.
6. Keep recovery access controlled. Do not disable MFA or create shared authenticator accounts.

The migration's high-risk write triggers reject authenticated writes unless the JWT has `aal2`. The device API and protected cron operations continue using their service-role flow; keep device and cron credentials secret and rotate them if exposed.

## PDF language note

The built-in dependency-free PDF writer currently uses standard Helvetica/WinAnsi fonts. English and common Latin characters are supported. Tamil and Sinhala glyphs are not embedded by this first implementation and may appear as question marks in generated PDFs. Student records in Supabase are not changed. Before production use with Tamil/Sinhala names, integrate a properly licensed Unicode font and an OpenType-aware PDF renderer on the server, then verify mixed Tamil/English sample reports. Do not ship a font unless you have the right to distribute it.

## Backup and recovery

The scripts in `scripts/` create encrypted and verified dumps of the PostgreSQL `public` application schema:

```bash
export SUPABASE_DB_URL='postgresql://...'
export KNCC_BACKUP_PASSPHRASE='a-long-unique-secret'
export KNCC_BACKUP_DIR='./backups'
./scripts/backup-public-data.sh
```

Requirements: `pg_dump`, `pg_restore`, Node.js and `sha256sum`. The archive uses authenticated AES-256-GCM encryption with a passphrase-derived key. Keep the passphrase in a secure password manager and never commit it.

Restore only to a separate staging or new database first:

```bash
export SUPABASE_DB_URL_TARGET='postgresql://...'
export KNCC_BACKUP_PASSPHRASE='same-backup-secret'
export KNCC_RESTORE_CONFIRM='RESTORE_TO_TARGET_DATABASE'
./scripts/restore-public-data.sh ./backups/kncc-public-....dump.enc
```

The restore script deliberately avoids `pg_restore --clean` so it does not silently drop existing objects. This public-schema dump does **not** replace Supabase-managed backups/PITR for Auth users, Storage objects or platform-managed schemas. Configure Supabase-managed backups/PITR for the project plan and separately test recovery of Auth and Storage. Keep encrypted backups outside the web application's public directory and outside Git.

## Encrypted Google Drive backups

The project includes a Google Drive off-site backup runner. It reuses the existing `pg_dump` + AES-256-GCM backup process, uploads the encrypted archive and SHA-256 sidecar to a **private** Google Drive folder, verifies the uploaded file size and Drive MD5 checksum, and applies remote retention only after a new upload succeeds. It never makes backup files public. No application database migration is required for this feature, and it does not modify student or attendance data.

The backup contains the PostgreSQL `public` application schema only. It does not replace Supabase-managed backups/PITR for Auth users, Storage objects, Realtime or platform-managed schemas. Keep Supabase-managed backups enabled separately.

### One-time Google Drive setup

1. In Google Cloud Console, create/select a project and enable **Google Drive API**.
2. Configure the OAuth consent screen. You may use a test user for initial setup, but **do not leave an external OAuth app in Testing mode for unattended backups**: Google expires refresh tokens for external apps in Testing after 7 days. Move the app to Production and complete any verification Google requires before relying on the daily schedule. Re-authorize after changing publishing status.
3. Create an OAuth 2.0 **Web application** client. Add this exact authorized redirect URI: `http://localhost:53682/oauth2callback`.
4. Copy `.env.backup.example` to `.env.backup.local` and enter `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, `SUPABASE_DB_URL` and a unique `KNCC_BACKUP_PASSPHRASE` of at least 20 characters. Never commit `.env.backup.local`.
5. Run `npm run backup:google-drive:authorize`, open the displayed Google URL, and grant access to the backup Google account. The helper stores the refresh token in `.env.backup.local`. It requests the narrow `drive.file` scope and creates/uses an app-managed `KNCC Secure Backups` folder. Leave `GOOGLE_DRIVE_FOLDER_ID` blank unless you know the folder is accessible to this OAuth app.
6. Run `npm run backup:google-drive` to create, encrypt, verify and upload the first backup. Confirm the encrypted dump and `.sha256` file appear in the private `KNCC Secure Backups` folder in Google Drive.

Required local tools: Node.js 20+, `pg_dump`, `pg_restore`, `sha256sum` and Bash. The local encrypted archive remains in `KNCC_BACKUP_DIR` (default `./backups`) if the Drive upload fails, so it can be retried. The Drive uploader uses resumable uploads for large database dumps. Remote retention defaults to 30 days and always keeps at least the three newest backup sets.

### Automatic daily backup with GitHub Actions

The included `.github/workflows/google-drive-backup.yml` runs every day at **03:30 Sri Lanka time** (22:00 UTC) and can also be started manually from the repository's Actions tab. Add these GitHub repository Actions secrets:

- `SUPABASE_DB_URL` – private PostgreSQL connection string for the Supabase database.
- `KNCC_BACKUP_PASSPHRASE` – the same unique passphrase used to encrypt backups; keep it in a password manager as well.
- `GOOGLE_OAUTH_CLIENT_ID`
- `GOOGLE_OAUTH_CLIENT_SECRET`
- `GOOGLE_OAUTH_REFRESH_TOKEN`
- `GOOGLE_DRIVE_FOLDER_ID` – optional; leave unset/blank to let the script create and locate its own folder.

GitHub Actions runs on an isolated runner; it needs no Supabase service-role key. The workflow fails visibly if credentials are missing, encryption/verification fails, or Google Drive upload fails. GitHub scheduled workflows can be delayed by the platform, so monitor the Actions run history and configure repository notifications.

### Restore a Google Drive backup

Download both the matching `.dump.enc` and `.dump.enc.sha256` files from the private Drive folder to the same directory on a trusted machine. Run `sha256sum -c kncc-public-YYYYMMDDTHHMMSSZ.dump.enc.sha256` (use the exact downloaded filename) and decrypt/inspect the dump before restoring. Use the existing `scripts/restore-public-data.sh` only with an explicitly selected **staging/restore target** and the required `KNCC_RESTORE_CONFIRM=RESTORE_TO_TARGET_DATABASE` safeguard. Do not restore over production without a separately approved recovery plan and a current verified backup. The restore script intentionally does not use `pg_restore --clean`.

The Google refresh token and backup passphrase are highly sensitive. Never paste them into chat, commit them, place them in browser-visible environment variables, or share the Drive folder publicly. Revoke the Google OAuth grant and rotate credentials if the runner or secret store is compromised.

## Local development and validation

```bash
npm ci
cp .env.example .env.local
# Fill the Supabase values locally.
npm run typecheck
npm run lint
npm run build
npm run dev
```

Apply SQL migrations through Supabase SQL Editor or your reviewed migration pipeline. Never run `schema.sql` against a live populated database as a reset. Use additive migrations only.

## Release checklist

- [ ] Verified backup exists and can be decrypted/listed.
- [ ] Staging migration applied without losing counts or historical records.
- [ ] Three or fewer approved Super Admin accounts; last one cannot be disabled.
- [ ] Every Super Admin enrolled with TOTP and verified an AAL2 session.
- [ ] Sectional Head assignment is exactly one grade and database RLS blocks other grades.
- [ ] 08:30 on-time / 08:31 late / 08:35 absent tests pass.
- [ ] A later scan converts auto-ABSENT into LATE/PRESENT ENTRY, not EXIT.
- [ ] Weekend and holiday dates generate absences as normal days.
- [ ] Daily Present PDF includes both Present and Late; Absent PDF contains only Absent.
- [ ] PDF endpoint downloads files without opening browser Print.
- [ ] Student archival preserves attendance/comments/scan history and disables active card credentials.
- [ ] Existing ESP32 firmware has been tested against the scan endpoint.
- [ ] Typecheck, lint, build and automated attendance tests pass in the deployment environment.
- [ ] Supabase-managed Auth/Storage backups and recovery procedure verified.
