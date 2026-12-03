#!/usr/bin/env bash
set -euo pipefail

: "${SUPABASE_DB_URL:?Set SUPABASE_DB_URL to a private Supabase database connection string}"
: "${KNCC_BACKUP_PASSPHRASE:?Set KNCC_BACKUP_PASSPHRASE to a long unique backup passphrase}"

if [[ ${#KNCC_BACKUP_PASSPHRASE} -lt 20 ]]; then
  echo "KNCC_BACKUP_PASSPHRASE must be at least 20 characters." >&2
  exit 1
fi

BACKUP_DIR="${KNCC_BACKUP_DIR:-./backups}"
RETENTION_DAYS="${KNCC_BACKUP_RETENTION_DAYS:-30}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
BACKUP_FILE="$BACKUP_DIR/kncc-public-${STAMP}.dump.enc"
mkdir -p "$BACKUP_DIR"
TMP_DUMP="$(mktemp)"
TMP_VERIFY="$(mktemp)"
trap 'rm -f "$TMP_DUMP" "$TMP_VERIFY"' EXIT

command -v pg_dump >/dev/null 2>&1 || { echo "pg_dump is required." >&2; exit 1; }
command -v pg_restore >/dev/null 2>&1 || { echo "pg_restore is required." >&2; exit 1; }
command -v node >/dev/null 2>&1 || { echo "Node.js is required." >&2; exit 1; }

# Only the KNCC application schema is exported here. Supabase Auth, Storage,
# Realtime and platform-managed schemas require Supabase-managed backups/PITR.
pg_dump --format=custom --no-owner --no-privileges --schema=public "$SUPABASE_DB_URL" --file "$TMP_DUMP"
node scripts/backup-crypto.mjs encrypt "$TMP_DUMP" "$BACKUP_FILE"

# Verify both file integrity and authenticated decryption before retaining it.
(cd "$BACKUP_DIR" && sha256sum "$(basename "$BACKUP_FILE")" > "$(basename "$BACKUP_FILE").sha256")
node scripts/backup-crypto.mjs decrypt "$BACKUP_FILE" "$TMP_VERIFY"
pg_restore --list "$TMP_VERIFY" >/dev/null

find "$BACKUP_DIR" -type f \
  \( -name 'kncc-public-*.dump.enc' -o -name 'kncc-public-*.dump.enc.sha256' \) \
  -mtime "+${RETENTION_DAYS}" -delete

echo "Verified encrypted application-schema backup: $BACKUP_FILE"
