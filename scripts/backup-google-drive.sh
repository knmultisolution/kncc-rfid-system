#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

# Load local-only backup credentials when present. GitHub Actions can supply
# the same variables through encrypted repository secrets instead.
if [[ -f .env.backup.local ]]; then
  set -a
  # This file must contain only trusted KEY=value entries created by the setup helper.
  # shellcheck disable=SC1091
  source ./.env.backup.local
  set +a
fi

: "${GOOGLE_OAUTH_CLIENT_ID:?Set GOOGLE_OAUTH_CLIENT_ID in .env.backup.local}"
: "${GOOGLE_OAUTH_CLIENT_SECRET:?Set GOOGLE_OAUTH_CLIENT_SECRET in .env.backup.local}"
: "${GOOGLE_OAUTH_REFRESH_TOKEN:?Run npm run backup:google-drive:authorize first}"

BACKUP_OUTPUT="$(bash scripts/backup-public-data.sh)"
printf '%s\n' "$BACKUP_OUTPUT"
BACKUP_FILE="$(printf '%s\n' "$BACKUP_OUTPUT" | sed -n 's/^Verified encrypted application-schema backup: //p' | tail -n 1)"
if [[ -z "$BACKUP_FILE" || ! -s "$BACKUP_FILE" || ! -s "$BACKUP_FILE.sha256" ]]; then
  echo 'Local encrypted backup or checksum was not created; refusing to upload.' >&2
  exit 1
fi

node scripts/google-drive-upload.mjs "$BACKUP_FILE" "$BACKUP_FILE.sha256"
echo 'Verified Google Drive backup is complete.'
