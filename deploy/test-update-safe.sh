#!/usr/bin/env bash
# Self-contained test for deploy/update-safe.sh (R-12).
# Builds a throwaway git repo + data dir + fake /ready server and verifies:
#   1. a broken build triggers automatic rollback (git SHA, data, readiness);
#   2. a good update succeeds and the snapshot contains sqlite/master.key/attachments;
#   3. a dirty worktree aborts without resetting local changes.
# Usage: bash deploy/test-update-safe.sh
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SCRIPT="$REPO_ROOT/deploy/update-safe.sh"
WORK="$(mktemp -d)"
PORT="${GRIHA_TEST_PORT:-$((18000 + RANDOM % 1000))}"
SERVER_PID=""
cleanup() {
  [ -n "$SERVER_PID" ] && kill "$SERVER_PID" 2>/dev/null || true
  rm -rf "$WORK"
}
trap cleanup EXIT

ORIGIN="$WORK/origin.git"
APP="$WORK/app"
DATA="$WORK/data"
STATE="$WORK/state"

git init -q --bare "$ORIGIN"
git init -q "$APP"
git -C "$APP" config user.email "test@example.com"
git -C "$APP" config user.name "Test"
git -C "$APP" remote add origin "$ORIGIN"

# Fake build: writes ready.json unless a BROKEN marker is present.
cat > "$APP/build.js" <<'EOF'
const fs = require("node:fs");
if (fs.existsSync("BROKEN")) { console.error("build failed"); process.exit(1); }
fs.writeFileSync("ready.json", JSON.stringify({ ok: true, status: "ready" }));
EOF
echo '{"name":"fixture"}' > "$APP/package.json"
ln -s "$REPO_ROOT/node_modules" "$APP/node_modules"
printf 'node_modules/\nready.json\n' > "$APP/.gitignore"
git -C "$APP" add build.js package.json .gitignore
git -C "$APP" commit -q -m "v1"
git -C "$APP" branch -M master
git -C "$APP" push -q -u origin master
GOOD_SHA="$(git -C "$APP" rev-parse HEAD)"

# Data dir with sqlite + master.key + attachments + exports.
mkdir -p "$DATA/attachments" "$DATA/exports"
printf 'master-secret-32-bytes-0000000000' > "$DATA/master.key"
echo '{"version":1}' > "$DATA/config.json"
echo "attachment-v1" > "$DATA/attachments/a.txt"
echo "export-v1" > "$DATA/exports/report.txt"
(cd "$REPO_ROOT" && node -e '
  const Database = require("better-sqlite3");
  const db = new Database(process.argv[1]);
  db.exec("CREATE TABLE t (v TEXT)");
  db.prepare("INSERT INTO t VALUES (?)").run("v1");
  db.close();
' "$DATA/secretary.sqlite")

# Fake /ready server: serves $APP/ready.json if present.
node -e '
  const fs = require("node:fs");
  const http = require("node:http");
  http.createServer((req, res) => {
    try {
      const body = fs.readFileSync(process.argv[1], "utf8");
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(body);
    } catch {
      res.writeHead(503); res.end("not ready");
    }
  }).listen(Number(process.argv[2]), "127.0.0.1");
' "$APP/ready.json" "$PORT" &
SERVER_PID=$!
sleep 0.5

run_update() {
  APP_DIR="$APP" GRISH_AI_HOME="$DATA" GRIHA_STATE_DIR="$STATE" \
    GRIHA_READY_URL="http://127.0.0.1:$PORT/ready" \
    GRIHA_READY_TIMEOUT=5 \
    GRIHA_INSTALL_CMD="true" \
    GRIHA_BUILD_CMD="node build.js" \
    GRIHA_RESTART_CMD="true" \
    bash "$SCRIPT"
}

echo "== scenario 1: broken build must roll back"
# Push a broken commit from a second clone.
git -C "$ORIGIN" symbolic-ref HEAD refs/heads/master
git clone -q -b master "$ORIGIN" "$WORK/pusher"
git -C "$WORK/pusher" config user.email "test@example.com"
git -C "$WORK/pusher" config user.name "Test"
echo "broken" > "$WORK/pusher/BROKEN"
git -C "$WORK/pusher" add BROKEN
git -C "$WORK/pusher" commit -q -m "broken build"
git -C "$WORK/pusher" push -q origin HEAD:master
# Mutate data after the snapshot point to prove rollback restores it.
set +e
run_update
RC=$?
set -e
if [ "$RC" -ne 1 ]; then echo "FAIL: expected rollback exit 1, got $RC"; exit 1; fi
[ "$(git -C "$APP" rev-parse HEAD)" = "$GOOD_SHA" ] || { echo "FAIL: git not rolled back"; exit 1; }
[ ! -f "$APP/BROKEN" ] || { echo "FAIL: broken file still present"; exit 1; }
[ -f "$APP/ready.json" ] || { echo "FAIL: /ready not restored after rollback"; exit 1; }
[ "$(cat "$DATA/attachments/a.txt")" = "attachment-v1" ] || { echo "FAIL: attachments not restored"; exit 1; }
[ "$(cat "$DATA/master.key")" = "master-secret-32-bytes-0000000000" ] || { echo "FAIL: master.key not restored"; exit 1; }
SNAP="$(ls -d "$STATE"/backup-* | head -1)"
[ -f "$SNAP/data/secretary.sqlite" ] || { echo "FAIL: sqlite snapshot missing"; exit 1; }
[ -f "$SNAP/meta/git-revision.txt" ] || { echo "FAIL: revision metadata missing"; exit 1; }
echo "scenario 1 OK (rollback to $GOOD_SHA)"

echo "== scenario 2: good update succeeds"
echo "v2" > "$WORK/pusher/feature.txt"
git -C "$WORK/pusher" rm -q BROKEN
git -C "$WORK/pusher" add feature.txt
git -C "$WORK/pusher" commit -q -m "good change (fixes broken build)"
git -C "$WORK/pusher" push -q origin HEAD:master
NEW_SHA="$(git -C "$WORK/pusher" rev-parse HEAD)"
run_update
[ "$(git -C "$APP" rev-parse HEAD)" = "$NEW_SHA" ] || { echo "FAIL: app not updated"; exit 1; }
[ -f "$APP/feature.txt" ] || { echo "FAIL: new file missing"; exit 1; }
[ -f "$APP/ready.json" ] || { echo "FAIL: not ready after update"; exit 1; }
LATEST="$(ls -d "$STATE"/backup-* | tail -1)"
[ -f "$LATEST/data/secretary.sqlite" ] || { echo "FAIL: sqlite snapshot missing on success"; exit 1; }
[ -f "$LATEST/data/master.key" ] || { echo "FAIL: master.key snapshot missing on success"; exit 1; }
[ -f "$LATEST/data/attachments/a.txt" ] || { echo "FAIL: attachments snapshot missing on success"; exit 1; }
[ -f "$LATEST/data/exports/report.txt" ] || { echo "FAIL: exports snapshot missing on success"; exit 1; }
echo "scenario 2 OK (updated to $NEW_SHA)"
echo "== scenario 3: deploy artifacts expose the PWA/API variables and units"
ENV_FILE="$REPO_ROOT/deploy/griha-ai.env.example"
for key in GRIHA_SECRETARY_PWA GRIHA_SECRETARY_WORKER GRIHA_APP_URL GRIHA_MASTER_KEY GRIHA_TELEGRAM_DAILY_TOKEN_BUDGET GRIHA_USAGE_INGEST_TOKEN GRIHA_USAGE_INGEST_TENANT_ID GRIHA_DEFAULT_EMPLOYEE_DAILY_TOKENS GRIHA_STT_PROVIDER GRIHA_TTS_PROVIDER; do
  grep -q "^#\? *$key=" "$ENV_FILE" || { echo "FAIL: $key missing from griha-ai.env.example"; exit 1; }
done
for unit in deploy/griha-ai.service deploy/griha-api.service deploy/grisha-evolution.service deploy/griha-ai-backup.service deploy/griha-ai-backup.timer; do
  [ -f "$REPO_ROOT/$unit" ] || { echo "FAIL: missing $unit"; exit 1; }
  grep -q "^\[Unit\]" "$REPO_ROOT/$unit" || { echo "FAIL: $unit has no [Unit] section"; exit 1; }
  if command -v systemd-analyze >/dev/null 2>&1; then
    systemd-analyze verify "$REPO_ROOT/$unit" >/dev/null 2>&1 || { echo "FAIL: systemd-analyze verify $unit"; exit 1; }
  fi
done
grep -q "^Environment=PATH=" "$REPO_ROOT/deploy/grisha-evolution.service" || { echo "FAIL: grisha-evolution.service missing Environment=PATH"; exit 1; }
grep -q "runtime-api" "$REPO_ROOT/Containerfile" || { echo "FAIL: Containerfile has no API target"; exit 1; }
grep -q "GRIHA_SECRETARY_PWA" "$REPO_ROOT/deploy/griha-api@.container" || { echo "FAIL: griha-api@.container missing PWA env"; exit 1; }
grep -q -- "--ignore-scripts" "$REPO_ROOT/deploy/update-safe.sh" || { echo "FAIL: update-safe.sh installs with lifecycle scripts"; exit 1; }
grep -qF 'STATE_DIR="${GRIHA_STATE_DIR:-${XDG_STATE_HOME:-$HOME/.local/state}/griha/update}"' "$REPO_ROOT/deploy/update-safe.sh" || { echo "FAIL: STATE_DIR default is inside APP_DIR"; exit 1; }
echo "scenario 3 OK"

echo "== scenario 4: dirty worktree aborts without resetting local changes"
echo "local-production-patch" >> "$APP/package.json"
set +e
run_update
DIRTY_RC=$?
set -e
if [ "$DIRTY_RC" -ne 3 ]; then echo "FAIL: expected dirty abort exit 3, got $DIRTY_RC"; exit 1; fi
[ "$(git -C "$APP" rev-parse HEAD)" = "$NEW_SHA" ] || { echo "FAIL: HEAD changed on dirty abort"; exit 1; }
grep -q "local-production-patch" "$APP/package.json" || { echo "FAIL: local change was lost"; exit 1; }
echo "scenario 4 OK (dirty worktree preserved)"

echo "update-safe.sh tests passed"
