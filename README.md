# KNCC RFID Attendance System

> **Latest upgrade guide:** See [`README_PRODUCTION_UPGRADE.md`](README_PRODUCTION_UPGRADE.md) for the fixed 08:30 / 08:35 attendance rules, all-days attendance, separate downloadable PDFs, Sectional Head scope, Super Admin MFA, student archival and safe migration order. Do not reset a populated production database.


RFID-based student attendance management for **KN/Kilinochchi Central College**, built with Next.js 14 (App Router), TypeScript, Tailwind CSS, and Supabase (PostgreSQL, Auth, Realtime, Row Level Security).

No demo/mock data is included anywhere. Every table starts empty and the UI shows clean empty states until real data is added.

---

## 1. Features at a glance

- Email/password auth with a **Pending Approval** flow: the first person to register becomes Super Admin automatically; everyone after that is approved by an existing Super Admin, who assigns one role (Super Admin, Principal, Sectional Head, Teacher). Max 3 Super Admins, enforced in the database.
- Role-scoped dashboard, sidebar, and Row Level Security — Teachers/Sectional Heads only ever see their assigned classes/grades.
- Student roster, RFID card lifecycle (register / replace / disable / reassign), grades/divisions/classes, and class/grade staff assignments.
- Realtime **Live Attendance** feed and device status via Supabase Realtime.
- Attendance engine (`process_rfid_scan` SQL function) that turns a raw RFID tap into an Entry or Exit record, applies the "late after" rule, and blocks duplicate scans within a configurable window.
- Secure API routes for ESP32 devices: heartbeat, live scan submission, offline batch sync, card registration scan, and status update — authenticated with a shared device secret, never exposed to the browser.
- Reports (daily / monthly / grade-wise / class-wise / student summary) with direct downloadable PDF files (separate Present + Late and Absent reports).
- Audit log, comments, and school settings (attendance rule configuration).

---

## 2. Prerequisites

- Node.js 18.18+ (20 LTS recommended)
- A free [Supabase](https://supabase.com) project
- (Optional, for hardware) ESP32 boards with an RFID reader, RTC module, and MicroSD card

---

## 3. Supabase setup

1. **Create a Supabase project** at [supabase.com/dashboard](https://supabase.com/dashboard).
2. **For a brand-new, empty Supabase project only:** run `supabase/schema.sql`, then apply the existing security, branding, sync, role-scoping and RFID migrations in the order listed in `README_PRODUCTION_UPGRADE.md`.
3. **For an existing school database:** do not rerun `schema.sql` and do not reset/recreate the database. Back it up, identify which migrations have already been applied, and apply only the missing reviewed migrations in order. The latest upgrade is additive and is supplied as `supabase/migration_2026_12_03_production_hardening.sql`.
4. **Enable Realtime** and confirm `attendance_records` and `attendance_devices` are enabled under *Database → Replication*.
5. **Copy your API keys.** Go to *Project Settings → API* and copy:
   - Project URL → `NEXT_PUBLIC_SUPABASE_URL`
   - `anon` `public` key → `NEXT_PUBLIC_SUPABASE_ANON_KEY`
   - `service_role` key → `SUPABASE_SERVICE_ROLE_KEY` (keep this secret — server-only)
6. **Generate separate strong secrets** for `DEVICE_API_SECRET` and `CRON_SECRET` (for example, `openssl rand -hex 32`). Keep both server-side; flash only the device secret into the ESP32 firmware where required.
7. Under *Authentication → URL Configuration*, set the production site URL and allowed redirect URLs. Enable TOTP MFA for Super Admin accounts.

**Never use the fresh-install schema instructions against a populated production database.** Follow the backup, staging, migration and release checklist in `README_PRODUCTION_UPGRADE.md`.

---

## 4. Local setup

```bash
# 1. Configure environment variables
cp .env.example .env.local
# then fill in the five values from step 3 above

# 2. Install dependencies
npm install

# 3. Run the dev server
npm run dev
```

Visit `http://localhost:3000`, register the first account — it becomes Super Admin automatically — then sign in.

Add your three attendance devices (`RFID-01` — Main Gate, `RFID-02` — Primary Block, `RFID-03` — Rear Entrance) from **RFID Devices** so the ESP32 endpoints below have somewhere to report to.

---

## 5. Deploying to Vercel

1. Push this repository to GitHub/GitLab/Bitbucket.
2. In Vercel, "Add New Project" → import the repo.
3. Add the same four environment variables from `.env.example` in the Vercel project settings (Production **and** Preview).
4. Deploy. Update your Supabase Auth "Site URL" / redirect URLs to your Vercel domain.

---

## 6. ESP32 device API reference

All device endpoints live under `/api/device/*`, are excluded from the browser auth middleware, and require a JSON body containing `device_id` (the device's `device_code`, e.g. `"RFID-01"`) and `device_secret` (your `DEVICE_API_SECRET`). They use the Supabase **service role** key server-side only — it never reaches the browser or the ESP32 firmware.

| Endpoint | Purpose |
|---|---|
| `POST /api/device/heartbeat` | Periodic "I'm alive" ping. Marks the device online, records firmware/IP, stores a `device_heartbeats` row. |
| `POST /api/device/scan` | Submit a single live scan while online. Runs the attendance engine and returns the resulting entry/exit + present/late status, or `duplicate_blocked` / `card_invalid`. |
| `POST /api/device/sync` | Submit an array of scans buffered on the SD card while offline. Each is queued in `attendance_sync_queue`, then processed with the same duplicate-safe engine. |
| `POST /api/device/register-card` | "Enrollment mode" tap: registers a brand-new RFID UID as `unregistered` (no student, no attendance record) so a Super Admin can assign it from **RFID Cards**. |
| `POST /api/device/status` | Explicit online/offline announcement (e.g. on boot or graceful shutdown), independent of the heartbeat cycle. |

Example scan submission (current fast API):

```bash
curl -X POST https://your-domain.com/api/device/scan \
  -H "Content-Type: application/json" \
  -H "X-Device-Code: RFID-01" \
  -H "X-Device-Secret: YOUR_DEVICE_API_SECRET" \
  -d '{
    "rfid_uid": "A1B2C3D4",
    "scanned_at": "2026-10-04T07:42:10+05:30",
    "rfid_signal": {
      "uid_size": 4,
      "sak": "08",
      "picc_type": "MIFARE_1K",
      "reader_version": "92",
      "antenna_gain": 255,
      "read_ms": 8,
      "signal_source": "RC522_PROFILE"
    }
  }'
```

### Current fast RFID firmware flow

1. RC522 reads the UID and optional diagnostic card/read profile.
2. ESP32 gives immediate local feedback.
3. The ESP32 sends UID + diagnostic profile to `/api/device/scan`.
4. The server validates the registered active UID/card and saves every raw scan.
5. The first diagnostic profile may be stored for history; later profile differences do not reject an otherwise active registered card.
6. RC522 signal profile is diagnostic history only, not a cryptographic identity factor or reliable per-card RSSI measurement.
7. Every physical scan is retained in `attendance_scan_events`, including invalid and duplicate attempts.
8. Logical daily Entry/Exit attendance remains protected by the duplicate window and one-entry/one-exit rules.

The included `firmware/KNCC_RFID_SIGNAL_FAST` project keeps pending scans in RAM while Wi-Fi/server connectivity is temporarily unavailable and retries them. RAM is not persistent across a power loss.

---

## 7. Project structure

```
src/
  app/
    (auth)/            login, register, forgot-password, reset-password
    pending-approval/
    (dashboard)/        all authenticated pages (dashboard, students, rfid-cards, ...)
    api/device/         ESP32-facing API routes
  components/
    ui/                 shared UI primitives (Modal, EmptyState, Badge, StatCard, ...)
    layout/              Sidebar, Topbar, DashboardShell
  lib/
    supabase/            browser client, server client, service-role client, middleware helper
    auth.ts              server-side profile/role guards
    audit.ts              audit log helper
    device-auth.ts        shared-secret verification for device API routes
  middleware.ts           route protection + role-based section gating
  types/index.ts           shared TypeScript types + role/nav config
supabase/
  schema.sql               full database schema, RLS policies, and attendance engine (no seed data)
```

---

## 8. Notes on empty states & no seed data

Every list/table page (Students, RFID Cards, Attendance, Reports, Devices, etc.) checks for zero rows and renders a dedicated "no data yet" empty state with guidance — dashboard totals show `0` rather than placeholder numbers. Nothing in this repository inserts sample students, cards, users, or attendance records; the three named devices (RFID-01/02/03) must be added manually from the **RFID Devices** page, not via the schema script.
# kncc-rfid


## Quick RFID assignment

The Students page now lets a Super Admin add an RFID UID while creating or editing a student. Use **Connect RFID Reader** in the student form to connect the ESP32 + RC522 over Web Serial at 115200 baud; after scanning a card, the UID is filled automatically. Manual UID entry is also supported. Close any Serial Monitor using the same COM port before connecting the reader in the browser. Web Serial requires a supported Chromium-based browser and a secure origin (HTTPS or localhost).

The student form no longer shows gender, date of birth, guardian name/phone, or address. Existing database columns are left intact so existing records are not destructively changed.


## Staff Class / Grade Scoping (2026-09-29)

Run `supabase/migration_2026_09_29_role_scoping.sql` after the existing schema/security scripts. It enforces one class per Teacher and one grade per Sectional Head. Teachers can read only students/attendance/comments in their assigned class. Sectional Heads can read only students/attendance/comments across the classes in their assigned grade. Principal and Super Admin access remains broad, and assignment changes remain Super Admin-only.

The Students form now uses one Class selector only; Grade and Division are derived automatically from the selected class.


## 9. RFID Signal Profile, Every-Scan History & Faster Management (2026-10-04)

Run `supabase/migration_2026_10_04_rfid_signal_history.sql` **after** the existing schema/security migrations. It adds:

- `rfid_cards.signal_profile` + `signal_fingerprint` and verification timestamps/count.
- `attendance_scan_events`: one permanent row for every physical scan, including valid, duplicate, invalid, and signal-mismatch attempts.
- `attendance_records.rfid_uid`, `signal_profile`, `signal_fingerprint`, and `scan_event_id`: signal/scan details are also available directly on each logical attendance row created by the RFID engine.
- Signal verification: the first valid attendance scan enrols a stable RC522 card/read profile; later scans verify it together with the UID. The first scan still creates attendance (subject to the existing daily entry/exit rules), and every subsequent physical scan is retained in scan history even if the logical attendance record is duplicate-blocked.
- The migration also adds missing heartbeat diagnostic columns used by the existing API.

### Signal fields sent by ESP32

Use a JSON object such as:

```json
{
  "rfid_signal": {
    "uid_size": 4,
    "sak": "08",
    "picc_type": "MIFARE_1K",
    "reader_version": "0x92",
    "antenna_gain": "Max",
    "read_ms": 8
  }
}
```

The system verifies the stable card/read attributes (`uid_size`, `sak`, `picc_type`). The classic RC522 does **not** expose a reliable true RSSI value, so this is intentionally stored as a verification profile rather than a radio-strength measurement.

### Import / Export

Students and RFID Cards pages now support working CSV Import, CSV Export, and templates. Student import accepts `student_code`, `index_number`, `full_name`, `class` or `class_id`, `rfid_uid`, and `status`. RFID card import accepts `rfid_uid`, `student_code` or `index_number`, and `status`.

### PDF reports

Reports are now print-optimized for A4 with the school logo, report title, filter period, summary counts, and clean table layout. Use **Download / Save PDF** and choose the browser PDF destination when prompted. The Scan Activity report also exports the currently filtered rows to CSV.


## Google Drive backups

See **Encrypted Google Drive backups** in `README_PRODUCTION_UPGRADE.md` for one-time OAuth setup, `npm run backup:google-drive` and the daily GitHub Actions workflow. No database migration is needed for Drive upload.
