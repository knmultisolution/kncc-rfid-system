# Attendance and Reports – Current Rules

The authoritative attendance/report behavior is documented in `README_PRODUCTION_UPGRADE.md`.

Current rules:
- Asia/Colombo timezone.
- Entry at or before 08:30 is PRESENT; after 08:30 is LATE.
- LATE counts as attended in combined Present totals.
- No entry scan by 08:35 creates ABSENT.
- Every calendar date, including weekends and public holidays, is treated as a working day.
- The School Calendar is not used for attendance. Its old table and data are retained for safety.
- The first valid scan after an automatically generated ABSENT entry converts that entry to LATE/PRESENT and is not treated as EXIT.
- Reports generate direct downloadable PDFs; daily Present (Present + Late) and Absent downloads are separate. Browser Print is not the report export mechanism.

See `supabase/migration_2026_12_03_production_hardening.sql` for the additive database changes.
