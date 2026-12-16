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
