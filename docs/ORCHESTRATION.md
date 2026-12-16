# Orchestration, Learning v2 & Control Plane (Griha 3.0)

Flags (all default OFF; legacy behavior 1:1 when omitted):
- `GRIHA_ORCHESTRATION=1` — durable turn projection + event log + outbox
- `GRIHA_LEARNING_PIPELINE=1` — durable learning stores + unified pipeline
- `GRIHA_PROVIDER_ADAPTER=1` — provider adapter path for callers that opt in

## Durable orchestration

Code: `apps/agent/src/runtime/orchestration/`.

Database: `~/.grish-ai/orchestration.sqlite` (`GRISH_AI_HOME` overrides base dir).

Tables:
- `events` — append-only domain events (`turn.enqueued`, `turn.started`, `turn.provider_done`, `turn.finalized`, `turn.timed_out`, `turn.cancelled`, `turn.failed`, `effect.completed`, `effect.failed`, `turn.recovered_failed`).
- `command_receipts` — idempotency boundary: the same command id never applies twice.
- `turns` — projection (`queued → running → provider_done → completed|failed|timeout|cancelled`).
- `outbox` — durable side-effect intents (`provider.prompt`, `turn.finalize`) with `pending|running|done|failed|retired`, lease deadline (`lease_until`) and attempts.
- `events` cursor — `listEventsSince(seq)` for reconnect/resync/SSE consumers.

Invariants:
- `TurnOrchestrator` is pure: commands → events/next projection/effects/receipt, no I/O.
- `EventSink` commits events, turn projection, outbox rows and command receipt in one SQLite transaction.
- `EffectWorker` runs effects after commit with exponential backoff and per-aggregate ordering; one aggregate never runs two effects concurrently. It supports `start()`/`stop()` background drain, lease heartbeat, reclaim of expired leases and dead-letter after `maxAttempts`.
- `steer_turn` appends a durable `turn.steered` event for an active turn.
- Telegram pool queue: one running turn per session, pending turns listed/reorderable/cancellable via `/queue`; queued turns persist in `turn-queue.sqlite` (`TurnQueueStore`) and are restored after restart (`restoreDurableQueue`), while interrupted running rows are discarded; progress events (`⏳`, `🛠`, `✅`, `💬` token deltas) flow through throttled `TelegramProgressReporter`.
- `runEffect(kind, aggregateId, payload, handler?, idempotencyKey?)` enqueues and awaits an effect result; `media.ocr` and `report.render` run as durable effects with inline fallback. Result payloads are stored in `outbox.result_json`.
- `enqueueEffect(kind, aggregateId, payload, idempotencyKey?)` enqueues standalone effects; cron runs through `cron.tick` effects handled by a durable worker (`GRIHA_ORCHESTRATION=1`).
- On startup/recovery `EffectWorker.recover()` retires interrupted `running` effects and fails their unfinished turns with `errorCode=interrupted` (no blind replay of provider prompts).
- Telegram pool integration: when the flag is on, `runPrompt` enqueues/starts the turn, marks the inline `provider.prompt` effect done, and finalizes/timeouts durably. Fail-safe: orchestration errors never break the reply.

## Provider adapters, manifest and quotas

- `HttpProviderAdapter` is wired into learning LLM calls when `GRIHA_PROVIDER_ADAPTER=1` (legacy path 1:1 when off).
- `runtime/model/model-manifest.json` + `manifest.ts` provide an offline capability/context manifest (`resolveContextWindow` consults it).
- `QuotaStore` (`providers.sqlite`) records per-provider/model usage and durable quota/cooldown/reset state; `report()` returns usage aggregates.
- `classifyError` in fallback-chain delegates to the shared provider error classifier (`usage_limit`/`auth`/`context_overflow`/`transient`) while preserving legacy categories.

Code: `apps/agent/src/runtime/providers/`.

- `ProviderAdapter` declares `capabilities` (`streaming/tools/vision/steer/cancel/rollback/maxContextTokens`), `prompt()`, optional `cancel()`, and passive `healthCheck()`.
- `ProviderError` + `classifyProviderError()` classify `usage_limit`, `auth`, `context_overflow`, `transient`, `unknown`.
- `ProviderRegistry.select(required)` picks by capabilities, not provider names.
- `HttpProviderAdapter` implements OpenAI-compatible HTTP with 429 `resetAt` header; `PiProviderAdapter` wraps a pi session/call function; `CliHarnessAdapter` wraps an external coding-harness CLI (prompt on stdin, stdout text, passive health check).

## Learning loop v2

Code: `apps/agent/src/runtime/learning/` and `utils/learning/skill-improver.ts`.

Persistent state (when `GRIHA_LEARNING_PIPELINE=1`):
- Experience: `~/.grish-ai/learning/experiences.jsonl` (idempotent by `turnId`).
- Quality: `~/.grish-ai/learning/quality.jsonl`; real `skillId`s recorded from session usage (`use the "X" skill` prompts / skill commands).
- User model: `~/.grish-ai/learning/user-model.json` (candidate/confirmed/deprecated, contradiction deprecates old insight).
- Skill candidates: `~/.grish-ai/learning/skill-candidates.json` (deduplicated procedural evidence).
- Memory engine: `memory_engine` table in existing `memory.sqlite` (additive; legacy RAG tables untouched).
- Skill versions: `packages/skills/<skill>/.versions/vN.md` + `active.txt` + `state.json`.

Pipeline (`runLearningPipeline`): experience → skill outcomes → background review → lessons → route to memory/user-model/skill candidates → evidence gate → pending proposal. Idempotent by `turnId`; errors are isolated and emitted as `learning.error`.

Telemetry (`component=learning`): `learning.started`, `experience_recorded`, `review_started/completed`, `lesson_extracted/routed`, `proposal_created/approved/rejected`, `skill_version_created/activated`, `skill_outcome`, `regression_detected`, `rollback`, `error`. Payloads contain ids/counts/codes only.

Evaluation & regression:
- `evaluateCandidateAgainstBaseline()` rejects a candidate below baseline.
- `detectRegression()` and `maybeRollbackOnRegression()` mark unhealthy and roll back to previous version via injected rollback.
- Control-plane approve sets proposal status `approved`; `processApprovedProposals()` (run on `session_start` behind `GRIHA_LEARNING_PIPELINE`) applies it through the evaluation gate and marks `applied`/`failed`.
- `maybeRegressionRollback()` checks the active core skill after turns and rolls back on regression when evidence exists.
- `ApprovalService.consumeAction()` verifies and consumes an approval once; replay/mutation is rejected.
- Golden eval: `npm run eval -w @griha/agent` (`apps/agent/evals/`).

## Capability scopes & approval binding

- `runtime/security/capabilities.ts`: scopes (`chat:read`, `chat:send`, `docs:ingest`, `report:render`, `learning:approve`, `system:update`, `fleet:operate`, `mcp:call`, `tools:read/write/exec`); `narrowScopes`/`clampToMode` only narrow; gateway checks session scopes when set.
- `runtime/security/approval-binding.ts`: canonical `approvalActionHash(action, args, target)`; `verifyApprovalForAction` rejects pending/expired/args-mismatch.
- `ApprovalService` stores `action_hash` and exposes `verifyAction(id, expected)` / `consumeAction(id, expected)` for re-check and one-time consumption before side effects. `system_update` (run) and destructive `cleaning_retention` enforce consumed approval.
- Peer links: `runtime/security/peer-links.ts` narrows scopes and fences non-full links to their `linkOrigin`; settings/projects remain full-access only.
- Notification policy: `runtime/notifications/policy.ts` defaults to needs-input-only events (approvals/questions/errors/update).

## Safe update, trial & rollback

- `snapshot.ts` writes `pending-update.json` with `previousSha`; `restoreSnapshot()` removes SQLite files created after the snapshot.
- `trial.ts` implements `runUpdateTrial()`: health/migration gate → `active` + clear pending, or restore snapshot + rollback/restart hooks → `rolled_back`.
- `bot.ts` runs `runStartupTrial()` before opening sessions after an update restart; on failure it restores state, resets code to `previousSha` and exits so the supervisor restarts the previous version.
- `SystemUpdateService` accepts an optional `runTrial` hook and returns code `TRIAL` on failure.

Code: `apps/agent/src/services/update/snapshot.ts`.

Before restart on `/update` (CLI and `system_update` tool inject `defaultUpdateSnapshot`):
- Snapshot every `*.sqlite` via `VACUUM INTO` after WAL checkpoint + copy `config.json`/`users.json`/`chat-setup.json`.
- Manifest in `<configDir>/backups/pre-update-<sha>-<ts>/manifest.json`; `pending-update.json` marker.
- `restoreSnapshot()` copies files back and removes stale `-wal`/`-shm`.
- `SystemUpdateService` returns `SNAPSHOT` and does not restart if snapshot fails.

## Control plane API, pairing and MCP

- Environment identity: `environment.json` with atomic initialization (`loadEnvironment`/`initializeEnvironment`), stable across restarts.
- Auth: file-backed pairing codes + scoped bearer tokens (`auth-store.ts`), 30-day TTL, revoke/revoke-all, no token hashes in read models.
- Scope checks per route: `read`, `learning:approve`, `supervised`, `full`; admin API key bypasses.
- Endpoints:
  - `POST /api/auth/pairing-code` (admin/full), `POST /api/auth/pairing/claim` (public, one-time code), `GET /api/auth/sessions`, `POST /api/auth/revoke/:id`, `POST /api/auth/revoke-all`
  - `GET /api/environment`, `GET /api/events?since=N` (JSON or SSE with `Accept: text/event-stream`)
  - `GET /api/status|turns|approvals|backups|learning/proposals`, `POST /api/learning/proposals/:id/approve|reject`
  - `POST /mcp` JSON-RPC (`initialize`, `tools/list`, `tools/call` for status/turns/proposals/approve-proposal) with scope enforcement.
  - OAuth metadata: `/.well-known/oauth-protected-resource`, `/.well-known/oauth-authorization-server`; `POST /api/auth/oauth/authorize` starts PKCE S256, `POST /api/auth/oauth/token` exchanges `authorization_code` + `code_verifier` or a pairing code.
  - Owner panel: `GET /panel` (static UI; token kept in memory, calls scoped `/api` endpoints).
- Linked environments: `PeerLinkStore` / `PeerRelay` (`peer-links.ts`), API `/api/peers` (create/list/revoke) and `/api/peers/:id/events|mcp` relay; every forwarded call carries `X-Griha-Mode-Limit` which narrows session scopes on the receiver.
- Coding-workspace backend: `CodeWorkspaceService` (confined file listing/read, git status/diff, git worktree list/create/remove) with path-traversal and binary guards.
- Operations: `docs/SLO.md`, `docs/RUNBOOK.md`, SLO evaluator (`runtime/observability/slo.ts`) and `npm run load-test -w @griha/agent`.
- Telegram: `/cancel` closes the active session turn; `/usage` reports provider usage; `/queue [list|move <from> <to>|cancel <n>]` manages per-session queued turns; progress messages are throttled/edited and deleted on final reply; `/update` uses the pre-update snapshot + startup trial/rollback.
- Default control provider reads real `orchestration.sqlite`, `approvals.sqlite`, proposals and backups (read-only).

- Existing key-protected `/admin/*` + new `/api/*`:
  - `GET /api/status`, `/api/turns`, `/api/approvals`, `/api/backups`
  - `GET /api/learning/proposals`
  - `POST /api/learning/proposals/:id/approve|reject`
- File-backed default provider reads real durable state; agent-process provider can be injected for turns/approvals. All routes require the admin API key or a scoped bearer token.

## Deployment / fleet

- `Containerfile` — Node 22 image, `GRISH_AI_HOME=/data`.
- `deploy/griha@.container` — Podman Quadlet template; one volume per instance.
- `deploy/provision-client.sh`, `deploy/backup-client.sh`, `deploy/griha-ai.env.example`.
- Full Griha Fleet Manager (`n2.md`) remains a separate repository; this repo ships the per-instance contract and Quadlet template.
