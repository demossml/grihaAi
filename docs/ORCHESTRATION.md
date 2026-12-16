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
- `outbox` — durable side-effect intents (`provider.prompt`, `turn.finalize`) with `pending|running|done|failed|retired`.

Invariants:
- `TurnOrchestrator` is pure: commands → events/next projection/effects/receipt, no I/O.
- `EventSink` commits events, turn projection, outbox rows and command receipt in one SQLite transaction.
- `EffectWorker` runs effects after commit with exponential backoff and per-aggregate ordering; one aggregate never runs two effects concurrently.
- On startup/recovery `EffectWorker.recover()` retires interrupted `running` effects and fails their unfinished turns with `errorCode=interrupted` (no blind replay of provider prompts).
- Telegram pool integration: when the flag is on, `runPrompt` enqueues/starts the turn, marks the inline `provider.prompt` effect done, and finalizes/timeouts durably. Fail-safe: orchestration errors never break the reply.

## Provider adapters

Code: `apps/agent/src/runtime/providers/`.

- `ProviderAdapter` declares `capabilities` (`streaming/tools/vision/steer/cancel/rollback/maxContextTokens`), `prompt()`, optional `cancel()`, and passive `healthCheck()`.
- `ProviderError` + `classifyProviderError()` classify `usage_limit`, `auth`, `context_overflow`, `transient`, `unknown`.
- `ProviderRegistry.select(required)` picks by capabilities, not provider names.
- `HttpProviderAdapter` implements OpenAI-compatible HTTP with 429 `resetAt` header; `PiProviderAdapter` wraps a pi session/call function.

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
- Golden eval: `npm run eval -w @griha/agent` (`apps/agent/evals/`).

## Capability scopes & approval binding

- `runtime/security/capabilities.ts`: scopes (`chat:read`, `chat:send`, `docs:ingest`, `report:render`, `learning:approve`, `system:update`, `fleet:operate`, `mcp:call`, `tools:read/write/exec`); `narrowScopes`/`clampToMode` only narrow; gateway checks session scopes when set.
- `runtime/security/approval-binding.ts`: canonical `approvalActionHash(action, args, target)`; `verifyApprovalForAction` rejects pending/expired/args-mismatch.
- `ApprovalService` stores `action_hash` and exposes `verifyAction(id, expected)` for re-check before side effects.

## Safe update & snapshots

Code: `apps/agent/src/services/update/snapshot.ts`.

Before restart on `/update` (CLI and `system_update` tool inject `defaultUpdateSnapshot`):
- Snapshot every `*.sqlite` via `VACUUM INTO` after WAL checkpoint + copy `config.json`/`users.json`/`chat-setup.json`.
- Manifest in `<configDir>/backups/pre-update-<sha>-<ts>/manifest.json`; `pending-update.json` marker.
- `restoreSnapshot()` copies files back and removes stale `-wal`/`-shm`.
- `SystemUpdateService` returns `SNAPSHOT` and does not restart if snapshot fails.

## Control plane API

- Existing key-protected `/admin/*` + new `/api/*`:
  - `GET /api/status`, `/api/turns`, `/api/approvals`, `/api/backups`
  - `GET /api/learning/proposals`
  - `POST /api/learning/proposals/:id/approve|reject`
- File-backed default provider reads `~/.grish-ai/skill-proposals` and `backups`; agent-process provider can be injected for turns/approvals. All routes require the admin API key.

## Deployment / fleet

- `Containerfile` — Node 22 image, `GRISH_AI_HOME=/data`.
- `deploy/griha@.container` — Podman Quadlet template; one volume per instance.
- `deploy/provision-client.sh`, `deploy/backup-client.sh`, `deploy/griha-ai.env.example`.
- Full Griha Fleet Manager (`n2.md`) remains a separate repository; this repo ships the per-instance contract and Quadlet template.
