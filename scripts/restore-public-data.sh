#!/usr/bin/env bash
set -euo pipefail

: "${SUPABASE_DB_URL_TARGET:?Set SUPABASE_DB_URL_TARGET to the target database connection string}"
: "${KNCC_BACKUP_PASSPHRASE:?Set KNCC_BACKUP_PASSPHRASE to the backup passphrase}"
: "${KNCC_RESTORE_CONFIRM:?Set KNCC_RESTORE_CONFIRM=RESTORE_TO_TARGET_DATABASE after reviewing the target}"

if [[ "$KNCC_RESTORE_CONFIRM" != "RESTORE_TO_TARGET_DATABASE" ]]; then
  echo "Restore refused. Set KNCC_RESTORE_CONFIRM=RESTORE_TO_TARGET_DATABASE explicitly." >&2
  exit 1
fi
if [[ ${#KNCC_BACKUP_PASSPHRASE} -lt 20 ]]; then
  echo "KNCC_BACKUP_PASSPHRASE must be at least 20 characters." >&2
  exit 1
fi

BACKUP_FILE="${1:?Usage: scripts/restore-public-data.sh ./backups/kncc-public-....dump.enc}"
[[ -f "$BACKUP_FILE" ]] || { echo "Backup file not found: $BACKUP_FILE" >&2; exit 1; }
[[ -f "$BACKUP_FILE.sha256" ]] || { echo "Backup checksum file is missing: $BACKUP_FILE.sha256" >&2; exit 1; }
command -v pg_restore >/dev/null 2>&1 || { echo "pg_restore is required." >&2; exit 1; }
command -v node >/dev/null 2>&1 || { echo "Node.js is required." >&2; exit 1; }

EXPECTED="$(awk '{print $1}' "$BACKUP_FILE.sha256")"
ACTUAL="$(sha256sum "$BACKUP_FILE" | awk '{print $1}')"
[[ "$EXPECTED" == "$ACTUAL" ]] || { echo "Backup checksum mismatch. Restore refused." >&2; exit 1; }

TMP_DUMP="$(mktemp)"
trap 'rm -f "$TMP_DUMP"' EXIT
node scripts/backup-crypto.mjs decrypt "$BACKUP_FILE" "$TMP_DUMP"
pg_restore --list "$TMP_DUMP" >/dev/null

# Deliberately do not use --clean or --if-exists. Restore to a new/empty
# staging database first. Existing conflicting objects cause an error rather
# than silently deleting or overwriting school data.
pg_restore --no-owner --no-privileges --exit-on-error --single-transaction \
  --dbname "$SUPABASE_DB_URL_TARGET" "$TMP_DUMP"
echo "Restore completed. Validate application data and RLS in staging before cutover."
