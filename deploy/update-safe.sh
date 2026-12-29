#!/usr/bin/env bash
# Safe update helper for Griha API/PWA/agent on a single host (R-12).
#
# Usage: APP_DIR=$HOME/grihaAi ./deploy/update-safe.sh
#
# What it does:
#   1. snapshots the full data dir (SQLite via VACUUM INTO / sqlite3 .backup,
#      master.key, json config, attachments/, voice/, exports/, reports/) into
#      $STATE_DIR/backup-<stamp>/data and records the previous git SHA;
#   2. pulls, runs `npm ci`, builds, restarts services;
#   3. waits for /ready with {"ok":true,"status":"ready"};
#   4. on ANY failure (pull/install/build/restart/readiness) it automatically
#      rolls back: git reset --hard <previousSha>, restores the data snapshot,
#      rebuilds, restarts and waits for /ready again.
#
# Everything is overridable via env (used by tests and non-systemd hosts):
#   APP_DIR, GRISH_AI_HOME, GRIHA_STATE_DIR, GRIHA_READY_URL, GRIHA_SERVICES,
#   GRIHA_INSTALL_CMD, GRIHA_BUILD_CMD, GRIHA_RESTART_CMD, GRIHA_READY_TIMEOUT.
#
# Refuses to run when the worktree has uncommitted changes, so a failed pull
# cannot `git reset --hard` away local production patches.
set -euo pipefail

APP_DIR="${APP_DIR:-$HOME/grihaAi}"
DATA_DIR="${GRISH_AI_HOME:-$HOME/.grish-ai}"
STATE_DIR="${GRIHA_STATE_DIR:-${XDG_STATE_HOME:-$HOME/.local/state}/griha/update}"
READY_URL="${GRIHA_READY_URL:-http://127.0.0.1:8787/ready}"
SERVICES="${GRIHA_SERVICES:-griha-api.service griha-ai.service grisha-evolution.service}"
INSTALL_CMD="${GRIHA_INSTALL_CMD:-npm ci --ignore-scripts --no-audit --no-fund}"
BUILD_CMD="${GRIHA_BUILD_CMD:-npm run build}"
RESTART_CMD="${GRIHA_RESTART_CMD:-}"
READY_TIMEOUT="${GRIHA_READY_TIMEOUT:-30}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)-$$"
BACKUP="$STATE_DIR/backup-$STAMP"
DATA_BACKUP="$BACKUP/data"
META_BACKUP="$BACKUP/meta"

PREV_SHA="$(git -C "$APP_DIR" rev-parse HEAD)"
PREV_REF="$(git -C "$APP_DIR" rev-parse --abbrev-ref HEAD)"

if [ -n "$(git -C "$APP_DIR" status --porcelain --untracked-files=no 2>/dev/null)" ]; then
  echo "update aborted: uncommitted changes to tracked files in $APP_DIR; commit or stash them first" >&2
  git -C "$APP_DIR" status --short --untracked-files=no >&2 || true
  exit 3
fi

mkdir -p "$DATA_BACKUP" "$META_BACKUP" "$STATE_DIR"
chmod 700 "$STATE_DIR" "$BACKUP"
printf '%s\n' "$PREV_SHA" > "$META_BACKUP/git-revision.txt"
printf '%s\n' "$PREV_REF" > "$META_BACKUP/git-ref.txt"

snapshot_sqlite() {
  local src="$1" dest="$2"
  mkdir -p "$(dirname "$dest")"
  if command -v sqlite3 >/dev/null 2>&1 && sqlite3 "$src" ".backup '$dest.tmp'" 2>/dev/null; then
    mv "$dest.tmp" "$dest"
    return 0
  fi
  if (cd "$APP_DIR" && node -e '
      const Database = require("better-sqlite3");
      const db = new Database(process.argv[1]);
      db.pragma("busy_timeout = 5000");
      db.prepare("VACUUM INTO ?").run(process.argv[2]);
      db.close();
    ' "$src" "$dest.tmp" 2>/dev/null); then
    mv "$dest.tmp" "$dest"
    return 0
  fi
  rm -f "$dest.tmp"
  # Last resort: plain copy (may be inconsistent under WAL, but better than nothing).
  cp -a "$src" "$dest"
}

snapshot_data() {
  [ -d "$DATA_DIR" ] || return 0
  local f base
  for f in "$DATA_DIR"/*.sqlite; do
    [ -f "$f" ] || continue
    snapshot_sqlite "$f" "$DATA_BACKUP/$(basename "$f")"
  done
  for f in "$DATA_DIR"/master.key "$DATA_DIR"/*.json; do
    [ -f "$f" ] || continue
    cp -a "$f" "$DATA_BACKUP/"
  done
  for d in attachments voice exports reports; do
    if [ -d "$DATA_DIR/$d" ]; then
      mkdir -p "$DATA_BACKUP/$d"
      cp -a "$DATA_DIR/$d/." "$DATA_BACKUP/$d/"
    fi
  done
  chmod -R go-rwx "$BACKUP" 2>/dev/null || true
}

restore_data() {
  [ -d "$DATA_BACKUP" ] || return 0
  mkdir -p "$DATA_DIR"
  local f d
  for f in "$DATA_BACKUP"/*.sqlite "$DATA_BACKUP"/master.key "$DATA_BACKUP"/*.json; do
    [ -f "$f" ] || continue
    cp -a "$f" "$DATA_DIR/$(basename "$f")"
  done
  for d in attachments voice exports reports; do
    if [ -d "$DATA_BACKUP/$d" ]; then
      rm -rf "$DATA_DIR/$d"
      mkdir -p "$DATA_DIR/$d"
      cp -a "$DATA_BACKUP/$d/." "$DATA_DIR/$d/"
    fi
  done
}

restart_services() {
  if [ -n "$RESTART_CMD" ]; then
    bash -c "$RESTART_CMD"
    return $?
  fi
  if command -v systemctl >/dev/null 2>&1; then
    # shellcheck disable=SC2086
    systemctl --user restart $SERVICES 2>/dev/null || systemctl restart $SERVICES
    return 0
  fi
  echo "no systemctl/RESTART_CMD available; skipping restart" >&2
  return 0
}

wait_ready() {
  local i body
  for i in $(seq 1 "$READY_TIMEOUT"); do
    body="$(curl -fsS --max-time 2 "$READY_URL" 2>/dev/null || true)"
    if printf '%s' "$body" | grep -q '"ok":true' && printf '%s' "$body" | grep -q '"status":"ready"'; then
      return 0
    fi
    sleep 1
  done
  return 1
}

rollback() {
  local reason="$1"
  echo "update failed ($reason); rolling back to $PREV_SHA" >&2
  set +e
  restore_data
  git -C "$APP_DIR" reset --hard "$PREV_SHA" >/dev/null 2>&1 || git -C "$APP_DIR" checkout -q "$PREV_SHA"
  (cd "$APP_DIR" && bash -c "$BUILD_CMD") >/dev/null 2>&1
  restart_services
  if wait_ready; then
    echo "rollback OK: back on $PREV_SHA, /ready healthy. Backup kept at $BACKUP" >&2
    exit 1
  fi
  echo "ROLLBACK FAILED: manual intervention required. Backup: $BACKUP, target SHA: $PREV_SHA" >&2
  exit 2
}

snapshot_data
echo "snapshot: $BACKUP (previous $PREV_SHA)"

cd "$APP_DIR"
if ! git pull --ff-only >/dev/null 2>&1; then
  rollback "git pull"
fi
if ! bash -c "$INSTALL_CMD" >/dev/null 2>&1; then
  rollback "install"
fi
if ! bash -c "$BUILD_CMD" >/dev/null 2>&1; then
  rollback "build"
fi
if ! restart_services; then
  rollback "restart"
fi
if ! wait_ready; then
  rollback "readiness"
fi

echo "update OK: $PREV_SHA -> $(git -C "$APP_DIR" rev-parse --short HEAD)"
echo "backup: $BACKUP"
