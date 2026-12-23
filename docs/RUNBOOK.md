# Runbook — Griha 3.0 operations

## Health checks

- `GET /health` — API liveness.
- `GET /api/status` (admin/scoped token) — environment, pending update, backends.
- `GET /api/usage` — provider usage aggregates.
- `GET /api/turns` — durable orchestration turns.
- `GET /api/peers` — linked environments (tokens redacted).
- Owner panel: `GET /panel` (static UI, token kept in memory).

## Common incidents

### Turn stuck / queue growing
1. Check `orchestration.sqlite` `turns` and `outbox` for `running` rows.
2. Restart bot; `EffectWorker.recover()` retires interrupted effects and fails unfinished turns with `interrupted`.
3. Pending Telegram messages are restored from `turn-queue.sqlite` on startup (`restoreDurableQueue`); running rows are discarded.
4. In chat: `/queue` to inspect pending, `/queue move <from> <to>`, `/queue cancel <n>`, `/cancel` to abort active.

### Dead-letter effects
- Inspect `outbox` where `status='failed'` (`last_error`), fix handler/provider, re-enqueue with the same effect id/idempotency key after clearing or via a new key.
- `EffectWorker` retries with exponential backoff (`baseBackoffMs`, `maxBackoffMs`, `maxAttempts`).

### Update failed
- `pending-update.json` + `update-state.json` describe state.
- On next startup `runStartupTrial()` verifies SQLite databases, restores the pre-update snapshot on failure, resets git to `previousSha`, exits so the supervisor starts the old version.
- Manual restore: `restoreSnapshot(backupDir, configDir)` from `apps/agent/src/services/update/snapshot.ts`.

### Provider usage limit / quota
- `QuotaStore` (`providers.sqlite`) stores remaining/limit/reset/cooldown.
- Fallback only on `usage_limit` and `transient`; `auth` and `context_overflow` do not retry.

### Security / approvals
- Approvals are one-use via `ApprovalService.consumeAction(actionHash)`; replay/mutation rejected.
- Peer links carry `X-Griha-Mode-Limit`; receiving API clamps session scopes.
- Revoke tokens: `POST /api/auth/revoke/:id` / `revoke-all`; revoke peers: `DELETE /api/peers/:id`.

## Release

1. Run SLO gates in `docs/SLO.md`.
2. Canary one client; watch dead letters, queue lag, provider errors.
3. Promote; keep pre-update snapshots per retention policy.

## Update / backup / restore (R-12)

### Update with automatic rollback

```bash
APP_DIR=$HOME/grihaAi ./deploy/update-safe.sh
```

- Snapshots the full data dir (`GRISH_AI_HOME`) into `$GRIHA_STATE_DIR/backup-<stamp>/data`:
  SQLite via `VACUUM INTO` / `sqlite3 .backup`, `master.key`, `config.json`, `attachments/`, `voice/`, `exports/`, `reports/`.
- Records the previous git SHA, runs `git pull --ff-only` → `npm ci` → `npm run build` → restart → waits for
  `/ready` with `{"ok":true,"status":"ready"}`.
- On ANY failure it rolls back automatically: `git reset --hard <previousSha>`, restores the data snapshot,
  rebuilds, restarts and waits for `/ready` again (exit 1 on successful rollback, exit 2 if rollback failed).
- Test on a copy/CI: `bash deploy/test-update-safe.sh` (creates a throwaway repo + fake `/ready` server).

### Backup (agent script, systemd timer)

```bash
npx tsx apps/agent/scripts/backup.ts   # via deploy/griha-ai-backup.timer
```

Writes `$GRISH_AI_HOME/backups/<stamp>/` with consistent SQLite snapshots (`VACUUM INTO`) + `master.key` +
`config.json` + `attachments/ voice/ exports/ reports/` + `manifest.json` (sha256 per file, integrity results).
Rotation keeps `BACKUP_KEEP` (default 7) newest backups.

### Backup / restore one client volume (containers)

```bash
./deploy/backup-client.sh <client-id> [dest-dir]
```

Creates `backup.tar.gz` (chmod 600) with SQLite snapshots (integrity-checked), `master.key`, dirs and
`manifest.sha256`; keeps `GRIHA_BACKUP_KEEP` (default 14) archives.

Restore:

```bash
systemctl --user stop griha-api@<client> griha@<client>
rm -rf /var/lib/griha/clients/<client>/*
tar -xzf <dest>/<stamp>/backup.tar.gz -C /var/lib/griha/clients/<client>
(cd /var/lib/griha/clients/<client> && sha256sum -c manifest.sha256)
systemctl --user start griha-api@<client> griha@<client>
curl -fsS http://127.0.0.1:8787/ready
```

`/ready` gate for the API: `{"ok":true,"status":"ready"}`. Память работает в одном SQLite (`secretary.sqlite`) через FTS5/LIKE; vector index и `checks.vectorIndex` удалены.
