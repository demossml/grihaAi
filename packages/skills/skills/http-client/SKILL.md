---
name: http-client
description: Safely call external HTTP APIs and IPs (health checks, read/write API actions). Use when the task needs to fetch a URL, check a site, or call an external service.
tags: [system, web, http]
commands: [http]
---

# External HTTP

Use the `http_request` tool for external HTTP requests. It supports GET/POST/PUT/PATCH/DELETE/HEAD, JSON/text/base64 bodies, query params and secret references.

## Workflow
1. State the target URL and why you need it.
2. Prefer `GET` and read-only calls first. Use the smallest useful response (`maxBytes`/timeout).
3. For authentication use `auth: { type: "bearer" | "header", secretRef: "secret:NAME" }` for user-saved tokens, or `env:NAME` / `file:/path` for server-configured secrets. If the user pastes a token in chat, the runtime automatically stores it encrypted and replaces it with `secret:NAME`; use that reference. Never print the token or ask the user to edit env files for a chat-provided token.
4. For public APIs use `https://`. For private/loopback addresses ask the owner to add the host to the allowlist first.
5. If the response is JSON, read the structure and use only the needed fields. Do not dump huge bodies.
6. On `policy_denied` or `dns_private_forbidden`, explain the constraint and ask for an allowlist change instead of bypassing it.

## Examples
- Health check: `http_request({ "url": "https://app.67coffee.ru/api/health", "method": "GET" })`
- Authenticated call: `http_request({ "url": "https://app.67coffee.ru/api/...", "method": "GET", "auth": { "type": "bearer", "secretRef": "secret:API_APP_67COFFEE_RU" } })`
- Env fallback: `auth: { "type": "bearer", "secretRef": "env:GRIHA_APP_API_TOKEN" }`
- JSON POST: `http_request({ "url": "https://api.example.com/v1/items", "method": "POST", "json": { "name": "x" } })`

## Rules
- Never use this tool to probe internal networks, metadata endpoints or unrelated hosts.
- Do not retry non-idempotent `POST` blindly; report status/error to the owner.
- Do not put tokens in URL query strings, tool arguments or logs; use `secretRef`.
- `secret:NAME` refs are per-user and host-bound when the message named a host; never guess another user's secret name or bypass the host binding.
- If the skill is disabled for the workspace, `http_request` returns `skill_disabled`; report that instead of attempting another path.

## User-provided tokens
- The user may paste a token directly in chat. The runtime intercepts it before the model, stores it encrypted per user, and replaces it with `[секрет сохранён: secret:NAME]`. The saved secret list appears in the system context; use that `secretRef` with `http_request`.
- Never ask the user to copy a token into env files or memory when a `secret:NAME` already exists. Never print a token value back to the user.
