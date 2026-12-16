#!/usr/bin/env bash
# Backup one client's persistent volume (all SQLite/JSON state) with a safe
# offline copy. Usage: backup-client.sh <client-id> [dest-dir]
set -euo pipefail
CLIENT="${1:?usage: backup-client.sh <client-id> [dest-dir]}"
case "$CLIENT" in
  *[^a-zA-Z0-9_-]*) echo "invalid client id: $CLIENT" >&2; exit 2 ;;
esac
SRC="/var/lib/griha/clients/$CLIENT"
DEST_BASE="${2:-/var/backups/griha}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
DEST="$DEST_BASE/$CLIENT/$STAMP"
mkdir -p "$DEST"
cp -a "$SRC/." "$DEST/"
echo "backup: $DEST"
