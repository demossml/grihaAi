# План: универсальный инструмент внешних HTTP-запросов для агента

Дата: 2026-12-19
Статус: план (код ещё не пишется)

## 1. Проблема

Агент-инженер не смог запросить `app.67coffee.ru`, потому что в его окружении есть только инструменты задач и нет HTTP-клиента. Это не ошибка Griha и не ошибка промпта - у агента просто нет инструмента сетевого доступа.

Нужен **один универсальный инструмент `http_request`**, а не отдельный скрипт под `app.67coffee.ru`. Он должен уметь обращаться к любым внешним URL/IP, которые разрешит владелец, с безопасной политикой, секретами, лимитами и аудитом.

## 2. Принцип

Один backend-сервис + тонкие адаптеры:

```text
                ┌──────────────────────────────┐
                │ @griha/http-client           │
                │ policy + DNS + limits + audit│
                └─────────────┬────────────────┘
                              │
        ┌─────────────────────┴─────────────────────┐
        │                                           │
┌───────▼────────────┐                    ┌─────────▼──────────┐
│ MCP HTTP server     │                    │ pi extension       │
│ apps/mcp-http       │                    │ apps/agent/.pi/... │
│ для T3/Claude/Codex │                    │ для Гриши          │
└────────────────────┘                    └────────────────────┘
        │                                           │
        └──────────────┤ http_request ├────────────┘
                       │ GET/POST/...  │
                       │ secretRef     │
                       └───────────────┘
```

- `@griha/http-client` - единая логика: разбор URL, проверка IP/SSRF, DNS-пиннинг, redirect-политика, таймауты, лимиты размера, secret refs, redaction, audit.
- `apps/mcp-http` - MCP-сервер по stdio для агентов T3 Code / Claude Code / Codex / любых MCP-клиентов.
- `apps/agent/.pi/extensions/agent-http` - тот же сервис для самого Гриши в Telegram/PWA-worker, чтобы он тоже мог делать запросы, но только с capability/approval.
- Никаких `curl`/`exec` внутри агента: только типизированный вызов `http_request`.

## 3. Контракт инструмента

Имя: `http_request`

Вход:

```json
{
  "url": "https://app.67coffee.ru/api/health",
  "method": "GET",
  "headers": {
    "Accept": "application/json"
  },
  "query": {
    "date": "2026-12-19"
  },
  "json": { "key": "value" },
  "body": "raw text or base64 body",
  "bodyEncoding": "text",
  "auth": {
    "type": "bearer",
    "secretRef": "env:GRIHA_ENGINEER_TOKEN"
  },
  "timeoutMs": 15000,
  "maxBytes": 1048576,
  "followRedirects": false,
  "responseFormat": "auto"
}
```

Минимум, который нужен агенту: `url`, `method`, опционально `headers`, `json`/`body`, `auth`, `timeoutMs`, `maxBytes`.

Выход:

```json
{
  "ok": true,
  "url": "https://app.67coffee.ru/api/health",
  "status": 200,
  "statusText": "OK",
  "headers": {
    "content-type": "application/json"
  },
  "body": "{\"ok\":true}",
  "bodyEncoding": "text",
  "truncated": false,
  "bytes": 11,
  "durationMs": 123,
  "redirects": []
}
```

Ошибки всегда структурированные:

- `policy_denied` - хост/IP/метод/порт запрещён;
- `dns_failed`, `dns_private_forbidden`;
- `tls_error`, `timeout`, `response_too_large`;
- `redirect_blocked`, `invalid_url`;
- `secret_not_found`, `secret_invalid`;
- `upstream_http_error` (с кодом статуса, без утечки тела с секретами).

`responseFormat`: `auto` (json/text), `text`, `json`, `base64`. Для бинарных ответов - base64 и `mime`.

## 4. Политика доступа

Две разные роли:

### 4.1 Инженерный агент (MCP)

Ему можно доверять внешний публичный интернет, но не внутреннюю сеть по умолчанию:

| Цель | Разрешено |
|---|---|
| публичные `https://` хосты/IP | да, по умолчанию |
| публичные `http://` | нет по умолчанию; разрешать точечно (флаг/allowlist) |
| `app.67coffee.ru` | добавить в allowlist; можно `https://` |
| частные/локальные IP (10/8, 172.16/12, 192.168/16, 127/8, ::1, link-local, metadata) | нет по умолчанию; только явный `GRIHA_HTTP_ALLOWED_HOSTS`/CIDR |
| порты | 80/443; остальные - только allowlist |
| redirect | по умолчанию выключен; если включён - каждый hop перепроверяется политикой |
| методы | `GET/POST/PUT/PATCH/DELETE/HEAD` для публичных; `DELETE` требует явного разрешения |
| DNS rebinding | резолвим DNS до запроса, проверяем все A/AAAA, подключаемся к проверенному IP (пиннинг) |

Конфигурация:

```bash
GRIHA_HTTP_ALLOWED_HOSTS=app.67coffee.ru,api.github.com
GRIHA_HTTP_ALLOWED_CIDRS=203.0.113.0/24
GRIHA_HTTP_ALLOW_HTTP=0
GRIHA_HTTP_ALLOW_PRIVATE=0
GRIHA_HTTP_MAX_TIMEOUT_MS=30000
GRIHA_HTTP_MAX_RESPONSE_BYTES=2097152
GRIHA_HTTP_MAX_REDIRECTS=3
GRIHA_HTTP_RATE_LIMIT_PER_MIN=30
GRIHA_HTTP_PROXY=
```

- Публичные хосты разрешены без allowlist (это универсальный инструмент «сходить на внешний IP/сайт»), но private/loopback/metadata всегда запрещены, если явно не разрешены.
- `app.67coffee.ru` можно не хардкодить, но внести в `GRIHA_HTTP_ALLOWED_HOSTS` как понятную запись.
- Если нужен доступ к внутреннему API на местном IP - владелец добавляет IP/CIDR в allowlist; агент не может расширить его сам.

### 4.2 Гриша (Telegram/PWA)

Для сотрудников и общего чата `http_request` - отдельная capability `http`:

- owner/admin: доступ к публичным URL;
- employee: только если инструмент разрешён в поручении (`allowedTools`) и/или capability override;
- private IP/метаданные - запрещены;
- запись в методы POST/PUT/PATCH/DELETE - через approval (как остальные write-действия);
- каждое действие в audit.

## 5. Секреты и redaction

- В аргументы агента **никогда** не передаются токены: только `secretRef`, например `env:GRIHA_ENGINEER_TOKEN` или `file:/run/secrets/...`.
- Сервис подставляет секрет в заголовок `Authorization`/указанный header на стороне процесса, не возвращает его в ответе и не пишет в лог.
- Вывод: заголовки `set-cookie`, `authorization`, `proxy-authorization`, значения query-параметров с `token/key/password` маскируются.
- Ошибки upstream не включают тело ответа целиком; только статус и безопасный фрагмент.
- Логи/аудит: метод, host, path без query, статус, длительность, размер, policy decision; без тела и секретов.

## 6. Лимиты и защита от abuse

- `timeoutMs` (default 15 с, max 30 с), idle timeout на чтение;
- `maxBytes` (default 1 МБ, max 2 МБ), защита от gzip-бомб;
- максимум redirects 3, только `same-origin` по умолчанию; при разрешении - перепроверка каждого URL;
- только `http/https`, запрет `file:`, `gopher:`, `ftp:`, `data:`;
- запрет `Host`/`Content-Length` override из аргументов; `Host` меняется только через allowlist-политику;
- rate limit per agent/tool + отдельный лимит на private/allowlisted hosts;
- ограничение конкурентных запросов на один процесс;
- TLS проверяется всегда; `rejectUnauthorized=false` запрещён;
- опциональный egress proxy/VPN (`GRIHA_HTTP_PROXY`, `NO_PROXY`) для хостов, доступных только из корпоративной сети.

## 7. Реализация

### 7.1 `packages/http-client`

`HttpRequestService`:

```ts
request(input: HttpRequestInput): Promise<HttpRequestResult>
```

- `parseAndValidateUrl` - только http/https, без credentials в URL, нормализация;
- `resolveAndCheckHost` - DNS lookup + CIDR-проверка, возврат pinned address;
- `checkPolicy` - метод, порт, scheme, allowlist, private;
- `secretResolver` - `env:`/`file:` (без возврата в лог);
- `execute` - fetch/undici с `lookup`-хуком на pinned IP, manual redirect, timeout, size limit;
- `redact` - ответы/логи;
- `audit` - событие `http.request` / `http.denied` / `http.failed`.

Зависимости: Node `fetch`/`undici` (уже в экосистеме) или отдельный `undici` для DNS pinning; `ipaddr.js`/свои диапазоны IPv4/IPv6 (лучше проверить существующие зависимости).

### 7.2 MCP server `apps/mcp-http`

- пакет `@griha/mcp-http`;
- протокол MCP stdio, tool `http_request`;
- stdout только JSON-RPC, логи в stderr;
- env-конфиг + `GRIHA_HTTP_CONFIG` (JSON) для allowlist/секретов;
- health/`tools/list` возвращает схему и политику (hosts/limits, без секретов).

Подключение к T3 Code:

- через `t3_mcp_server_update` добавить сервер `griha-http` с командой `node apps/mcp-http/dist/server.js` (или `npm exec --prefix ...`), env из allowlist;
- после этого у агента-инженера появляется `http_request`;
- для внешних агентов (Claude Code/Codex) тот же stdio-сервер подключается как обычный MCP server.

### 7.3 pi extension `apps/agent/.pi/extensions/agent-http`

- регистрирует `http_request` в pi runtime;
- проверяет capability/assignment allowlist/approval;
- использует тот же `@griha/http-client`;
- тесты: policy, allowlist, approval, audit, private IP deny, secret redaction.

## 8. Этапы

| Этап | Что | Acceptance |
|---|---|---|
| 0 | Контракт + схема + политика + пример конфигурации | Этот документ + JSON schema |
| 1 | `packages/http-client` + unit tests | 100% negative policy tests: private IP, DNS rebinding, redirect, limits, redaction |
| 2 | `apps/mcp-http` + `tools/list`/`tools/call` тесты | mock HTTP server: GET/POST/JSON/auth secretRef; `app.67coffee.ru` stub; MCP stdio E2E |
| 3 | Подключение MCP к T3 Code/инженерному агенту | агент делает `http_request` к тестовому URL и к `app.67coffee.ru` |
| 4 | pi extension для Гриши + capability/approval/audit | employee без разрешения получает `permission_denied`; owner проходит; audit видно |
| 5 | Allowlist `app.67coffee.ru` + реальный smoke | GET health/API с токеном из secretRef; без утечки токена в лог |

## 9. Тесты

Обязательные:

1. `GET https://example.com` (mock) - 200, headers/body.
2. `GET http://app.67coffee.ru` - deny по умолчанию; 200 при `GRIHA_HTTP_ALLOW_HTTP=1` или host allowlist.
3. `GET http://127.0.0.1`, `http://169.254.169.254`, `http://[::1]` - `policy_denied`.
4. DNS: публичное имя, резолвящееся в `10.0.0.1` - `dns_private_forbidden`; двойной lookup/DNS rebinding - pinned address проверен.
5. Redirect 302 на private IP - `redirect_blocked`.
6. `maxBytes` / timeout / gzip-бомба - корректная ошибка.
7. `auth.secretRef` - заголовок уходит, в ответе/логе/audit секрета нет.
8. `POST` с JSON и `PATCH` с телом.
9. `http_request` через MCP stdio: `tools/list`, `tools/call`, ошибка policy.
10. `pi` extension: employee/assignment/approval/audit.

## 10. Риски и открытые решения

- **SSRF**: инструмент намеренно умеет ходить во внешний интернет, но не должен давать доступ к метаданным/внутренней сети. Решение: private/loopback/metadata blocked by default; allowlist только владельцем.
- **Секреты**: передавать токены агенту нельзя. Решение: только `secretRef`; для `app.67coffee.ru` владелец кладёт `GRIHA_ENGINEER_TOKEN` в env, агент указывает имя переменной.
- **Egress**: если `app.67coffee.ru` доступен только через VPN/прокси, нужен `GRIHA_HTTP_PROXY`/сетевой маршрут сервера; это решение инженера.
- **Права для Гриши**: выдавать ли `http` сотрудникам? По умолчанию - только owner/admin/явное поручение; для employee - approval на write.
- **Rate limits/абуз**: нужен ли отдельный лимит на внешние запросы на пользователя? Рекомендую 30/мин на агента и 5/мин на private/allowlisted hosts.

## 11. Что нужно от владельца

1. Подтвердить: **доступ к публичным `https`-хостам и IP разрешён по умолчанию; private/loopback/metadata - только по allowlist**.
2. Указать имена секретов для `app.67coffee.ru` (например `GRIHA_APP_API_TOKEN`) и способ хранения: env или файл `/run/secrets/...`.
3. Подтвердить, нужен ли `http://` для `app.67coffee.ru` или только `https://`.
4. Уточнить, нужен ли egress через корпоративный proxy/VPN.

После подтверждения реализуем этапы 1-4 и подключим `griha-http` к агенту-инженеру.
