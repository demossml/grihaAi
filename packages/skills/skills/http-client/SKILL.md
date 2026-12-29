---
name: http-client
description: Safely call external HTTP APIs and IPs (health checks, read/write API actions). Use when the task needs to fetch a URL, check a site, or call an external service.
tags: [system, web, http]
commands: [http]
---

# External HTTP and web tools

Use `http_request` for external HTTP APIs (GET/POST/PUT/PATCH/DELETE/HEAD, JSON/text/base64 bodies, query params and secret references), `web_search` for internet search, and `web_fetch` for reading public pages as markdown/text.

## Workflow
1. Choose the right tool: `web_search` to find pages, `web_fetch` for public pages, `http_request` for authenticated APIs/JSON and non-GET methods.
2. State the target URL and why you need it. Prefer `GET` and read-only calls first; use the smallest useful response (`maxBytes`/timeout for `http_request`, `maxChars`/`offset` for `web_fetch`).
3. For authentication use `auth: { type: "bearer" | "header", secretRef: "secret:NAME" }` for user-saved tokens. Server environment references are not available to the model: `env:` references to server variables (`GRIHA_*`, `*_KEY`, `*_SECRET`, `*_TOKEN`, `*_PASSWORD`) are rejected with `secret_not_allowed` (do not try to reference server credentials through the model). If the user pastes a token in chat, the runtime automatically stores it encrypted and replaces it with `secret:NAME`; use that reference. Never print the token or ask the user to edit env files for a chat-provided token.
4. A saved secret may be reusable or single-use (`usage_mode=single_use`). A single-use key is consumed by exactly one request. Do not make preflight requests, retries, or a second call with the same key; if the tool returns `secret_single_use_consumed` or 401/403, tell the user the one-time key was already used and ask for a new token. Never claim the key was revoked if the error says it was consumed.
5. For public APIs use `https://`. For private/loopback addresses ask the owner to add the host to the allowlist first.
6. If the response is JSON, read the structure and use only the needed fields. Do not dump huge bodies.
7. On `policy_denied` or `dns_private_forbidden`, explain the constraint and ask for an allowlist change instead of bypassing it.
8. Report tool errors with their exact code/message as facts; do not invent a cause or a successful result.

## Examples
- Public page: `web_fetch({ "url": "https://example.com/article", "extractMode": "markdown", "maxChars": 12000 })`
- Search: `web_search({ "query": "6.7 coffee api docs", "count": 5 })`
- Health check: `http_request({ "url": "https://app.67coffee.ru/health", "method": "GET" })`
- Authenticated call: `http_request({ "url": "https://app.67coffee.ru/api/...", "method": "GET", "auth": { "type": "bearer", "secretRef": "secret:API_APP_67COFFEE_RU" } })`
- User-saved token: `auth: { "type": "bearer", "secretRef": "secret:MY_API_TOKEN" }` (use the exact `secret:NAME` from the saved-secrets list; sensitive `env:` refs are rejected).
- JSON POST: `http_request({ "url": "https://api.example.com/v1/items", "method": "POST", "json": { "name": "x" } })`

## Rules
- Never use this tool to probe internal networks, metadata endpoints or unrelated hosts.
- Do not retry non-idempotent `POST` blindly; report status/error to the owner.
- Do not retry a `single_use` secret after any error; request a fresh token instead.
- Do not put tokens in URL query strings, tool arguments or logs; use `secretRef`.
- `secret:NAME` refs are per-user and host-bound when the message named a host; never guess another user's secret name or bypass the host binding.
- If the skill is disabled for the workspace, `http_request`/`web_fetch`/`web_search` return `skill_disabled`; report that instead of attempting another path.

## User-provided tokens
- The user may paste a token directly in chat. The runtime intercepts it before the model, stores it encrypted per user, and replaces it with `[секрет сохранён: secret:NAME]`. The saved secret list appears in the system context; use that `secretRef` with `http_request`.
- Messages with «одноразовый» / «на один запрос» / `single_use` mark the secret as `usage_mode=single_use`.
- Never ask the user to copy a token into env files or memory when a `secret:NAME` already exists. Never print a token value back to the user.
