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
