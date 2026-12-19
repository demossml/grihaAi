#!/usr/bin/env bash
# Safe update helper for Griha API/agent on a single host.
# Usage: APP_DIR=$HOME/grihaAi ./deploy/update-safe.sh
set -euo pipefail
APP_DIR="${APP_DIR:-$HOME/grihaAi}"
DATA_DIR="${GRISH_AI_HOME:-$HOME/.grish-ai}"
STATE_DIR="${GRIHA_STATE_DIR:-$APP_DIR/.state/update}"
READY_URL="${GRIHA_READY_URL:-http://127.0.0.1:8787/ready}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
BACKUP="$STATE_DIR/backup-$STAMP"
mkdir -p "$BACKUP" "$STATE_DIR"
chmod 700 "$STATE_DIR" "$BACKUP"
git -C "$APP_DIR" rev-parse HEAD > "$BACKUP/git-revision.txt"
for f in "$DATA_DIR"/*.sqlite "$DATA_DIR"/*.json; do
  [ -f "$f" ] || continue
  if [[ "$f" == *.sqlite ]]; then
    sqlite3 "$f" ".backup '$BACKUP/$(basename "$f")'"
  else
    cp "$f" "$BACKUP/"
  fi
done
chmod -R go-rwx "$BACKUP"
cd "$APP_DIR"
git pull --ff-only
npm install --ignore-scripts
npm run build
if command -v systemctl >/dev/null 2>&1; then
  systemctl --user restart griha-api.service griha-ai.service 2>/dev/null || systemctl restart griha-api.service griha-ai.service
fi
for i in $(seq 1 30); do
  READY_BODY="$(curl -fsS --max-time 2 "$READY_URL" 2>/dev/null || true)"
  if printf '%s' "$READY_BODY" | grep -q '"ok":true' && printf '%s' "$READY_BODY" | grep -q '"status":"ready"'; then
    echo "update OK: $(cat "$BACKUP/git-revision.txt") -> $(git -C "$APP_DIR" rev-parse --short HEAD)"
    echo "backup: $BACKUP"
    exit 0
  fi
  sleep 1
done
echo "update readiness failed; backup is at $BACKUP" >&2
echo "rollback: git -C \"$APP_DIR\" checkout $(cat "$BACKUP/git-revision.txt") && npm run build && systemctl restart griha-api griha-ai" >&2
exit 1
