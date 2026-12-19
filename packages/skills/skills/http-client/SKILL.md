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
3. For authentication use `auth: { type: "bearer" | "header", secretRef: "env:NAME" }`; never ask the user to paste a token into chat and never print a token.
4. For public APIs use `https://`. For private/loopback addresses ask the owner to add the host to the allowlist first.
5. If the response is JSON, read the structure and use only the needed fields. Do not dump huge bodies.
6. On `policy_denied` or `dns_private_forbidden`, explain the constraint and ask for an allowlist change instead of bypassing it.

## Examples
- Health check: `http_request({ "url": "https://app.67coffee.ru/api/health", "method": "GET" })`
- Authenticated call: `http_request({ "url": "https://app.67coffee.ru/api/...", "method": "GET", "auth": { "type": "bearer", "secretRef": "env:GRIHA_APP_API_TOKEN" } })`
- JSON POST: `http_request({ "url": "https://api.example.com/v1/items", "method": "POST", "json": { "name": "x" } })`

## Rules
- Never use this tool to probe internal networks, metadata endpoints or unrelated hosts.
- Do not retry non-idempotent `POST` blindly; report status/error to the owner.
- Do not put tokens in URL query strings, tool arguments or logs; use `secretRef`.
- If the skill is disabled for the workspace, `http_request` returns `skill_disabled`; report that instead of attempting another path.
