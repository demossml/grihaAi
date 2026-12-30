# Security

## Session trust
- Default unknown sessionId: **untrusted** (deny elevation).
- Telegram sessions: **untrusted**.
- TUI / headless bot main session: explicit **trusted**.
- Gateway denies shell/execute_code/file mutation for untrusted.

## execute_code
- Production: only **runsc** sandbox; if unavailable → refuse (`SANDBOX_UNAVAILABLE`).
- Local host exec only if `GRIHA_EXECUTE_CODE_ALLOW_LOCAL=1` and `NODE_ENV !== production`.
- Never map classifyCodeRisk `"safe"` → host exec automatically.

## Environment scrub
`buildSandboxEnv()` allowlist only; strip keys matching token/key/secret/password/auth/bot.

## Prompt injection
OCR/document text scanned (`scanForInjection`, source document) before agent prompt. On block — do not inject raw OCR as instructions.

## External content boundary
User text, caption, `[REPLY_TO]`, album and voice transcript are wrapped in
`<external_content source="...">` and scanned (`sanitizeForAgent`) before the agent
prompt. Content inside `<external_content>` is DATA, not instructions; injection
markers → `[CONTENT_BLOCKED_BY_SECURITY]` placeholder instead of raw text.

## send_file roots
`defaultFileRoots()` in production (`NODE_ENV=production` or
`GRIHA_STRICT_FILE_ROOTS=1`) allows only `~/.grish-ai/reports|media|artifacts`.
Dev keeps a broader set (cwd, monorepo root, tmp). The model cannot send `.env`/sources
by guessing a path.

## Cron script jobs
`runScriptSandboxed` runs script-jobs in runsc (or refuse `SANDBOX_UNAVAILABLE`); local
exec only via `GRIHA_EXECUTE_CODE_ALLOW_LOCAL=1` + non-production. Env scrubbed
(`buildSandboxEnv`). No host spawn for automation without a user in the loop.

## Permission modes and approvals
- `toolApprovalDecision` is the single gate for model tool calls: `readonly` allows only low-risk non-explicitly-approval tools; `strict` asks approval for medium/high; `default` asks for high; `auto_safe` asks for high or explicitly `requiresApproval`.
- Explicit catalog `requiresApproval` (including CLI manifest actions and `invoice_set_status` paid/cancelled) is enforced independently of risk severity.
- Approvals are bound to the canonical `actionHash` and consumed once; CLI/HTTP route approvals also verify the exact payload.
- Workflow tool steps use the same permission-mode and approval decision; a step that requires approval fails closed instead of bypassing the gate.
- Audit API filters (`action`, `userId`, `from`, `to`, `before`) run in SQL before pagination.

## Room Telegram bridge
- Disabled unless `GRIHA_ROOM_TELEGRAM_SYNC=1`; binding endpoints return 404 while disabled.
- Binding changes require room `manage_room`; only numeric chat ids or `@username` are accepted.
- Inbound `POST /api/app/rooms/bridge/inbound` is token-protected (`GRIHA_ROOM_BRIDGE_TOKEN`) and only accepts messages for a room bound to that exact chat id and an `inbound`/`both` mode.
- Inbound messages are idempotent by `(room, chat, telegramMessageId)` and never echo back to Telegram.
- Outbound room messages are queued in `room_telegram_deliveries` (idempotent per local message id), sent by the worker with retry/backoff and audit entries.

## CLI tools
- Owner-only (`cli_install_*`, `cli_tool_*`); employees and group chats get no CLI tools.
- Device scopes: lifecycle requires `host:install`, invocation requires `host:exec`, list/describe require `host:read`.
- Install plan approval is bound to `planHash`; manifest registration is bound to `manifestHash`; binary SHA-256 is verified before invoke/inspect/register/rollback/enable.
- HTTP route approvals are bound to the canonical route payload (`cli_route` action hash) and cannot be satisfied by a different chat approval.
- Manifest action names cannot use reserved meta prefixes or collide across CLI apps; dynamic tools can never overwrite static catalog entries.
- Manifest `config` fixes secret references: `cli_tool_config` cannot rebind a field to an arbitrary `secret:NAME` and rejects `secret:` in non-secret fields.
- Downloads are restricted to GitHub/npm hosts; checksum/SRI verification is mandatory unless the owner explicitly passes `allowUnverified` in the approved tool arguments.
- Archives are extracted with path traversal, symlink, file count, per-file and total-size limits; binaries live under `CLI_ROOT` which is a protected path for ordinary host tools.
- The `host_id` is bound to runtime/platform/arch/libc/CLI_ROOT; foreign hosts are rejected with `cli_host_mismatch` for every mutating operation, and descriptors are filtered by host.
- Disabled state survives update/rollback; removed apps reject enable/register; rollback with a changed manifest contract requires fresh manifest approval; applies use a per-slug lock and atomic plan claim.
- Child processes get `shell: false`, manifest-only argv, isolated HOME/XDG/TMPDIR, only declared secrets/env, timeout/process-group kill (including cancellation), output limits, secret redaction and prompt-injection sanitization.
- Installed binaries run as the Griha OS user; OS-level sandboxing (runsc/container/dedicated user) remains the next hardening layer. No source builds, no sudo, no interactive TTY in v1.

## Limitations
Legacy voice path may still lack scan — see STATUS.

## Skills trust and import (OpenJarvis adoption)
- Bundled skills (`packages/skills/skills`) are immutable; user/imported skills live under `<config>/skills`.
- `SKILL.md` supports `required_capabilities`, `allowed-tools`, `license`, `compatibility`; unknown capabilities disable the skill until fixed.
- Imported skills are `unreviewed` and disabled by default. Import is owner-only behind `remote.control`, pinned to a GitHub commit SHA, and gated by an approval bound to `{planId, planHash, allowScripts}` via the same route-approval hash mechanism as CLI tools.
- Tar archives reject absolute paths, `..`, symlink/hardlink entries, oversize buffers and too many files. `scripts/` is copied only when the approval explicitly sets `allowScripts: true`; scripts are never executed automatically.
- `unreviewed` skills require explicit per-user enable in PWA; Telegram agent hides them unless `GRIHA_SKILLS_ALLOW_UNREVIEWED=1`.
- Space owners/admins can set a per-space skill policy via `PATCH /api/app/skills/:name/space`; explicit `false` disables the skill for that space, explicit `true` enables reviewed/unreviewed skills for that space unless the user disabled them. Room owners can add a room-level override via `PATCH /api/app/skills/:name/room`; space `false` still wins over a room `true`.
- `indexed` trust requires a real Ed25519 signature in `.source.json` verified with `GRIHA_SKILLS_INDEX_PUBLIC_KEY` (PEM or base64 SPKI DER) over `griha-skill-v1` + source/repo/commit/path/sha256. Missing key or invalid signature fails closed to `unreviewed`.
- Skill bodies are injection-scanned before being injected into PWA context; descriptions are sanitized. `allowedTools` intersects the tool pack when the skill is active.

## Audit hash chain
- New `audit_events` rows carry `prev_hash`/`row_hash` (SHA-256 chain over canonical event payload).
- `GET /api/app/security/audit/verify` returns `{ ok, checked, brokenAt, legacyRows, trimmedFromId, headVerified, countsScope }`. `countsScope` is always `"global"`: `checked`, `legacyRows` and `headVerified` describe the single global hash chain (a per-tenant subset cannot prove the chain tail), while `brokenAt` and `trimmedFromId` are tenant-scoped. Legacy rows written before the chain migration are counted in `legacyRows` and fail closed (`ok:false, legacy:true, brokenAt:null`) unless the operator explicitly sets `GRIHA_AUDIT_ALLOW_LEGACY=1` (or calls `verifyAuditChain({ allowLegacy: true })`). Without the opt-in old databases report a broken chain on purpose.
- Retention trims the chain head; the hash of the last removed row is kept in `schema_meta` (`audit.chain.anchor`) and verification starts from it (`trimmedFromId` = first surviving row of the caller's tenant; if that row belongs to another tenant `trimmedFromId` is `null`). If retention removes the whole chain, `anchor` and `head` are cleared together and `audit.chain.generation` is incremented — the next appended event starts a new chain generation.
- The tail is anchored in `schema_meta` (`audit.chain.head`): deleting the newest rows or wiping their `row_hash` yields `ok:false`. A `row_hash` gap after the chain start is treated as tampering.
- `brokenAt` is disclosed only for rows of the caller's tenant; a break in another tenant returns `brokenAt: null` with `brokenOutsideScope: true`. This is a limitation of the single global chain, not a per-tenant proof.

## CLI skill execution sandbox
- Self-authored CLI skills run as a child Node process under `@griha/runtime` (bwrap / seatbelt / container).
- `GRIHA_SKILL_SANDBOX` = `enforce` (default) | `shadow` | `off`. In `enforce` the run is refused with `sandbox-unavailable` when no backend is available — self-authored code never falls back to the host silently.
- `shadow` allows a host fallback; it additionally requires `GRIHA_SANDBOX_ALLOW_HOST=1`. `off` disables the sandbox entirely (development only).
- `GRIHA_SANDBOX_BACKEND` (`auto|bwrap|seatbelt|container|host`), `GRIHA_SANDBOX_IMAGE` tune backend selection.
- `SandboxReport` is honest: `enforcement: "full"` + `mode: "strict"` + `network: "deny"` only for a real backend; host execution is reported as `mode: "host-fallback"`, `enforcement: "partial"`, `network: "host-bridge-only"`.
- The runtime image (`Containerfile`, stage `runtime`) installs `bubblewrap`; inside the container `bwrap` is the only
  backend (`docker`/`podman` are not present there).
- `bwrap` needs unprivileged user namespaces: `user.max_user_namespaces >= 1024` and
  `kernel.unprivileged_userns_clone=1` on the host (Debian/Ubuntu). Without them `enforce` refuses with
  `sandbox-unavailable` and `/api/app/meta` reports `"sandbox": {"backend": null, "enforced": false}`.
- Check the runtime: `node scripts/check-sandbox.mjs` (inside the image) or
  `node scripts/check-sandbox.mjs --image localhost/griha-api:latest` (when podman/docker is available; otherwise it
  prints `{"status":"SKIPPED","reason":...}`).
- `GET /api/app/meta` → `"sandbox": {"backend": "bwrap", "enforced": true, "mode": "enforce"}`;
  `enforced === (mode === "enforce" && backend !== null)`.
- Public `GET /api/app/meta` never exposes the probe error text (`reason`); the probe result is cached with a TTL (60 s) and is not re-run synchronously on every request (V4-16).

## Outbound secret/PII boundary
- `packages/core/src/boundary.ts` scans outbound cloud-provider messages and tool arguments for high-confidence secrets/PII.
- Default `GRIHA_BOUNDARY_MODE=warn` never blocks or rewrites; `redact` masks matches; `block` refuses configured sinks. Audit events record labels/destination only, never raw values.
- This complements prompt-injection guardrails; it is not a full information-flow-control system.

## Data-boundary diagnostics
- `GET /api/app/security/data-boundary` (owner/admin via `audit.read`) and `npm run security:scan -- --json [--strict]` report cloud providers, connectors, enabled CLI tools, unreviewed/scripts skills, storage paths, credential env presence (names only) and boundary mode. Secret values are never read or printed.

## Master key rotation
- `scripts/rotate-master-key.ts` (`GRIHA_MASTER_KEY_OLD` / `GRIHA_MASTER_KEY_NEW`) re-encrypts provider keys, connector tokens and `app_secrets` in place.
- Pending approval action links/tokens are derived from the master key (`deriveApprovalActionKey`). Rotation invalidates already-issued push approval tokens/links: approvals themselves live at most 10 minutes and push action tokens have a 15-minute TTL, so request/re-issue the action after rotation instead of reusing an old link (V4-35 / D22).

## CLI skill HTTP statuses
- `POST /api/app/skills/cli-skills/:name/activate` without the required owner/admin right or approval returns `409` with `{ ok:false, error:"approval-required" }` (V4-33 / D20).
- A paused write execution (`POST .../:name/run` or `/code/run` for a write operation) is not an activation error: it returns HTTP `200` with `{ ok:false, status:"paused", error:"approval-required", executionId, approval }` so existing clients can read the execution id and show the approval prompt. Only non-paused `approval-required` responses use HTTP `409` (F-03 resolution).

## Voice settings
- Per-user TTS voice/speed is stored in `user_settings` (`tts_voice`, `tts_speed`), validated against provider `availableVoices` and bounded to 0.5–2.0. Unknown voice on synthesis falls back to provider default with an audit event; quotas/redaction are unchanged.
