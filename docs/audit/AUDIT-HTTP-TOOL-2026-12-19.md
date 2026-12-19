# Аудит HTTP-инструмента (`http-client` / `griha-http`)

Дата: 2026-12-19 · Версия: коммит `d52818f` + исправления по этому аудиту.

## 1. Область аудита

- `packages/http-client` - ядро запроса, политика, DNS/IP-проверка, secretRef, лимиты.
- `apps/mcp-http` - MCP stdio сервер `griha-http`, tool `http_request`.
- `apps/agent/.pi/extensions/http-client` - pi-расширение для Гриши.
- `packages/skills/skills/http-client/SKILL.md` - скилл, включённый по умолчанию.
- Регистрация `griha-http` в окружении T3-агентов.
- Тесты: unit/integration/MCP/E2E.

## 2. Итог

После исправлений: **код готов**, но для реальных вызовов к `app.67coffee.ru` с токеном нужно пробросить секрет в env MCP-сервера (см. §4).

Найдено и исправлено 7 проблем безопасности/надёжности:

| ID | Severity | Проблема | Статус | Исправление |
|---|---|---|---|---|
| H-01 | High | Cross-origin redirect пересылал `Authorization`/secret header на другой origin | fixed | При смене origin чувствительные заголовки удаляются; добавлен регрессионный тест с двумя HTTP-серверами |
| H-02 | High | `file:` secretRef читал любой абсолютный путь и мог отправить файл наружу | fixed | `GRIHA_HTTP_SECRET_ROOTS`, по умолчанию `/run/secrets`; проверяется realpath и root-prefix |
| H-03 | High | `env:` secretRef мог взять любой env (например `DEEPSEEK_API_KEY`) и отправить на внешний URL | fixed | `GRIHA_HTTP_ALLOWED_SECRET_REFS`; по умолчанию разрешены только env-имена с префиксом `GRIHA_`; чужие env запрещены |
| M-01 | Medium | Сырые заголовки `Authorization`, `Cookie`, `X-API-Key`, `Proxy-Authorization` обходили secretRef и redaction | fixed | Такие заголовки в `headers` запрещены; только через `auth.secretRef` |
| M-02 | Medium | IPv6-mapped адреса в hex-виде (`::ffff:7f00:1`) обходили private-IP проверку | fixed | Парсинг mapped IPv6, проверка IPv4-диапазонов; тест добавлен |
| M-03 | Medium | Секрет с CRLF мог попасть в HTTP-заголовок; ответные заголовки не redact-ились | fixed | Запрет CR/LF в секретах, redaction значений в response headers |
| M-04 | Low/Medium | `allowedPrivateCidrs` не применять к адресам после DNS-резолва | fixed | CIDR-проверка добавлена для resolved private address |
| O-01 | Operational | MCP-сервер зарегистрирован с `env: {}`; токены из T3-секретов не видны процессу | open | Нужно пробросить секрет в env сервера (например `GRIHA_APP_API_TOKEN`) или файл под `/run/secrets` |
| R-01 | Residual risk | Нет постоянного audit-лога HTTP-запросов; только details tool-вызова | open | Добавить `http.audit` при необходимости (host/method/status/bytes, без секретов) |
| R-02 | Residual risk | POST/PUT/PATCH/DELETE в Грише не требуют отдельного approval, только capability `tools:write` + включённый skill | open | При необходимости добавить approval для write-методов |
| R-03 | Residual risk | Нет egress proxy/VPN настройки для хостов, доступных только из внутренней сети | open | `GRIHA_HTTP_PROXY`/маршрут - отдельным шагом |

## 3. Что проверено

Позитивные проверки:

- `GET`/`POST` JSON, query-параметры, response body/headers.
- `auth: { type: "bearer", secretRef: "env:GRIHA_..." }` - секрет уходит, в ответе `[REDACTED]`, `Set-Cookie`/`Authorization` не возвращаются.
- `file:` secretRef в разрешённом root.
- `followRedirects`: same-origin редирект работает; cross-origin auth снимается; редирект на metadata/private блокируется.
- `maxBytes`, timeout, rate limit, `allowedPorts`.
- DNS-подмена: публичный host, резолвящийся в `10.0.0.1`, блокируется.
- IPv6 mapped private (`::ffff:7f00:1`) блокируется.
- MCP stdio: `initialize`, `tools/list`, `tools/call`, validation error, unknown method.
- Скилл `http-client` обнаруживается `discoverSkills()`, имеет команду `http`, включён по умолчанию (если workspace не ограничен явным списком).
- В PWA каталог скиллов показывает `http-client`.

## 4. Как дать агенту токен для `app.67coffee.ru`

MCP-сервер `griha-http` запущен T3 с `env: {}`. Секрет должен быть доступен процессу:

1. Пробросить в env MCP-сервера, например `GRIHA_APP_API_TOKEN`, либо положить файл в `/run/secrets/...`.
2. При необходимости явно разрешить ref:
```bash
GRIHA_HTTP_ALLOWED_SECRET_REFS=env:GRIHA_APP_API_TOKEN
# и/или
GRIHA_HTTP_SECRET_ROOTS=/run/secrets
```
3. Агент вызывает:
```json
{"url":"https://app.67coffee.ru/api/...","method":"GET","auth":{"type":"bearer","secretRef":"env:GRIHA_APP_API_TOKEN"}}
```
4. Если хост должен быть строго ограничен:
```bash
GRIHA_HTTP_ALLOWED_HOSTS=app.67coffee.ru
```
`app.67coffee.ru` по HTTPS разрешён и без allowlist (публичный адрес). Если API доступен только по `http://`, нужно `GRIHA_HTTP_ALLOW_HTTP=1` и/или домен в allowlist - но для токенов лучше только HTTPS.

## 5. Проверки после исправлений

- `npm run typecheck` - **40/40**
- `npm run lint` - **OK**
- `npm run build` - **24/24**
- `npm test` - **35/35 задач**
- `@griha/http-client` - **8/8**
- `@griha/mcp-http` - **3/3**
- `npm run test:e2e` - **10/10**
- MCP stdio smoke (`initialize`/`tools/list`) - **OK**

## 6. Приоритет следующих шагов

1. Пробросить реальный токен в env MCP-сервера `griha-http` и сделать smoke-запрос к `app.67coffee.ru`.
2. При необходимости ограничить `GRIHA_HTTP_ALLOWED_HOSTS=app.67coffee.ru`.
3. Добавить audit-событие `http.audit` (без секретов).
4. Добавить approval для write-методов (`POST/PUT/PATCH/DELETE`) в режиме Гриши.
5. Добавить proxy/VPN-настройку, если хост недоступен напрямую.
