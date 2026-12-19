#!/usr/bin/env bash
# Backup one client's persistent volume (R-12): full state, consistent SQLite
# snapshots (VACUUM INTO, works while the agent is running under WAL),
# master.key/config, attachments/voice/exports/reports, integrity checks,
# tar + chmod 700, rotation and a restore hint.
#
# Usage: backup-client.sh <client-id> [dest-dir]
# Env:   GRIHA_BACKUP_KEEP (default 14), GRIHA_CLIENTS_DIR (/var/lib/griha/clients)
set -euo pipefail
CLIENT="${1:?usage: backup-client.sh <client-id> [dest-dir]}"
case "$CLIENT" in
  *[^a-zA-Z0-9_-]*) echo "invalid client id: $CLIENT" >&2; exit 2 ;;
esac
SRC="${GRIHA_CLIENTS_DIR:-/var/lib/griha/clients}/$CLIENT"
[ -d "$SRC" ] || { echo "client data dir not found: $SRC" >&2; exit 2; }
DEST_BASE="${2:-/var/backups/griha}"
KEEP="${GRIHA_BACKUP_KEEP:-14}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)-$$"
CLIENT_DEST="$DEST_BASE/$CLIENT"
DEST="$CLIENT_DEST/$STAMP"
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT

mkdir -p "$DEST" "$CLIENT_DEST"
chmod 700 "$CLIENT_DEST" "$DEST"

snapshot_sqlite() {
  local src="$1" dest="$2"
  if command -v sqlite3 >/dev/null 2>&1 && sqlite3 "$src" ".backup '$dest.tmp'" 2>/dev/null; then
    mv "$dest.tmp" "$dest"; return 0
  fi
  if node -e '
      const Database = require("better-sqlite3");
      const db = new Database(process.argv[1]);
      db.pragma("busy_timeout = 5000");
      db.prepare("VACUUM INTO ?").run(process.argv[2]);
      db.close();
    ' "$src" "$dest.tmp" 2>/dev/null; then
    mv "$dest.tmp" "$dest"; return 0
  fi
  rm -f "$dest.tmp"; return 1
}

check_sqlite() {
  local file="$1"
  if command -v sqlite3 >/dev/null 2>&1; then
    [ "$(sqlite3 "$file" 'PRAGMA quick_check' 2>/dev/null)" = "ok" ] && return 0
    return 1
  fi
  node -e '
    const Database = require("better-sqlite3");
    const db = new Database(process.argv[1], { readonly: true });
    const row = db.prepare("PRAGMA quick_check").get();
    db.close();
    process.exit(String(Object.values(row)[0]) === "ok" ? 0 : 1);
  ' "$file" >/dev/null 2>&1
}

# Consistent snapshots of every SQLite database, integrity-checked.
shopt -s nullglob
for f in "$SRC"/*.sqlite; do
  base="$(basename "$f")"
  snapshot_sqlite "$f" "$STAGE/$base" || { echo "sqlite snapshot failed: $f" >&2; exit 1; }
  check_sqlite "$STAGE/$base" || { echo "sqlite integrity check failed: $base" >&2; exit 1; }
done
shopt -u nullglob

# Secrets and config.
for f in "$SRC"/master.key "$SRC"/*.json; do
  [ -f "$f" ] || continue
  cp -a "$f" "$STAGE/"
done

# User data directories.
for d in attachments voice exports reports; do
  if [ -d "$SRC/$d" ]; then
    mkdir -p "$STAGE/$d"
    cp -a "$SRC/$d/." "$STAGE/$d/"
  fi
done

# Manifest with sha256 checksums for restore verification.
( cd "$STAGE" && find . -type f ! -name manifest.sha256 -print0 | sort -z | xargs -0 sha256sum > manifest.sha256 2>/dev/null || true )

tar -czf "$DEST/backup.tar.gz" -C "$STAGE" .
chmod 600 "$DEST/backup.tar.gz"
( cd "$DEST" && sha256sum backup.tar.gz > backup.tar.gz.sha256 )

# Rotation: keep the N newest archives.
mapfile -t ALL < <(ls -1d "$CLIENT_DEST"/*/ 2>/dev/null | sort)
COUNT="${#ALL[@]}"
if [ "$COUNT" -gt "$KEEP" ]; then
  for old in "${ALL[@]:0:$((COUNT - KEEP))}"; do
    rm -rf "$old"
  done
fi

echo "backup: $DEST/backup.tar.gz"
echo "restore: stop the instance, rm -rf <data>/*, tar -xzf $DEST/backup.tar.gz -C <data>, verify manifest.sha256, start and check /ready"
