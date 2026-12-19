# F-07. SSRF через `baseUrl` провайдера

**Severity:** Medium (owner-only; выше в multi-tenant/remote)  
**Статус:** open  
**Компоненты:** `apps/api/src/app/providers/routes.ts`, `apps/api/src/app/providers/service.ts`, `packages/providers/src/openai-compatible.ts`, `apps/api/src/routes/app/providers` (UI).

## 1. Проблема
Поле `baseUrl` принимает любой `z.string().url()`:
- `http://127.0.0.1:*`, `http://localhost:*`;
- `http://169.254.169.254/latest/meta-data/` (cloud metadata);
- внутренние сервисы Docker/systemd/метаданные.

`ProviderService.test` -> `healthCheck` делает GET `${baseUrl}/models` с `Authorization: Bearer <apiKey>`;
`OpenAICompatibleAdapter.chat` делает POST `${baseUrl}/chat/completions` с ключом. Если пользователь/remote/сценарий скомпрометирован, это SSRF + возможная утечка ключа на чужой сервер; ответы внутренних сервисов могут попасть в ошибки/модель.

## 2. Причина
Нет валидации хоста/протокола и нет защиты от private/internal IP; `http` разрешён (включая отправку ключа по plaintext). `baseUrl` хранится в БД без проверки.

## 3. План исправления

### Шаг 1. Централизованная валидация URL
Добавить `packages/providers/src/url-policy.ts` (или в API service):
```ts
export interface UrlPolicy { allowHttp: boolean; allowPrivate: boolean; allowLocalhost: boolean; allowedHosts?: string[]; }
export async function validateProviderBaseUrl(raw: string, policy): Promise<string>
```
Проверки:
1. `new URL(raw)`; протокол только `https:` в production; `http:` только при `GRIHA_PROVIDER_ALLOW_HTTP=1` (dev/Ollama).
2. Запретить `userinfo` (`user:pass@`), fragment, нестандартные порты (кроме явно разрешённых для локального Ollama).
3. `hostname`:
   - deny private/loopback/link-local/multicast/metadata: `127.0.0.0/8`, `::1`, `10/8`, `172.16/12`, `192.168/16`, `169.254/16`, `fc00::/7`, `fe80::/10`, `0.0.0.0`, `*.localhost`, `*.local`, `metadata.google.internal`;
   - DNS resolve hostname (IPv4+IPv6) и проверить все адреса; защита от DNS rebinding - повторная проверка непосредственно перед fetch/подключением (или использовать `lookup` pinning).
4. Allowlist: `GRIHA_PROVIDER_HOST_ALLOWLIST` (для продакшена можно разрешить только `api.deepseek.com`, `api.openai.com` + локальный Ollama при флаге).
5. Для `kind=ollama`: разрешить localhost/private только при `GRIHA_OLLAMA_ALLOW_LOCAL=1` и только http://127.0.0.1:11434; не отправлять apiKey наружу.
6. Проверять при create/update и повторно перед каждым сетевым вызовом (hostname мог резолвиться иначе).

### Шаг 2. Применить в ProviderService/адаптере
- `ProviderService.create/update`: валидировать `baseUrl` (await / sync DNS? можно отложить DNS до test/runtime, но синтаксис/allowlist сразу).
- `ProviderService.test`: валидировать перед `healthCheck`.
- `OpenAICompatibleAdapter`: после валидации URL - fetch с `redirect: "manual"` или запрет редиректов на private (по умолчанию fetch следует редиректам!); проверить `res.url`/редиректы.
- `healthCheck`: `redirect: "manual"`; не следовать 301/302 на внутренние адреса.
- Таймауты (см. F-09).

### Шаг 3. UI/PWA
- Экран Providers: подсказка «https URL; внутренние адреса запрещены»; при 400 показывать `base_url_forbidden`.
- Для Ollama: отдельный чекбокс «локальный Ollama» (только dev/self-hosted), явно не отправлять API-ключ.

### Шаг 4. Аудит
- При отказе: `provider.base_url.denied` (host, reason) без полного URL с credentials.
- Успешное изменение baseUrl - audit с hostname.

## 4. Тестирование
- Unit `validateProviderBaseUrl`: https public ok; http -> deny; `http://127.0.0.1`, `169.254.169.254`, `10.0.0.1`, `[::1]`, `localhost`, `user:pass@host` -> deny; IDN/encoded обходы -> deny; allowlist.
- DNS: hostname резолвится в private IP -> deny; после повторной проверки - deny.
- Integration fake fetch: provider `baseUrl` внутренний -> create/update 400; test -> не вызывается fetch; редирект 302 на 127.0.0.1 -> не следует/ошибка.
- Ollama: localhost разрешён только с флагом; без флага - deny.
- Регрессия: DeepSeek/OpenAI-compatible/https работают.

## 5. Усовершенствование
- Единый egress proxy для внешних вызовов агента (allowlist домены, логирование).
- Разделить «провайдеры LLM» и «MCP/интеграции» - для последних отдельная SSRF-политика.
- Мониторинг DNS rebinding/redirect; отключить автоматические редиректы в fetch.
- Поддержка self-hosted Ollama через отдельный адрес/сеть, не через общий baseUrl.

## 6. Критерии приёмки
- [ ] В prod нельзя создать/использовать провайдер с private/http URL без явного флага.
- [ ] Редиректы и DNS-rebinding не обходят политику.
- [ ] Ошибка 400 с понятным кодом; аудит отказа.
- [ ] DeepSeek/OpenAI-compatible/Ollama-флаг работают по тестам.
