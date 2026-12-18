# 05. API / BFF (Hono) для PWA и голоса

## 1. Цель
Дать PWA и голосовому клиенту стабильный HTTP API: чат, стриминг, голос, провайдеры, задачи, уведомления. Не смешивать с owner-only `/api/mini/*` и widget API.

## 2. Текущее состояние (`apps/api`)
- `src/index.ts`: Hono app; порядок маршрутов важен: `/api/mini` монтируется до generic `/api` (иначе `requireAnyAuth` перехватывает).
- Существующие routes: `health`, `transcribe`, `admin`, `control`, `auth`, `events`, `mcp`, `panel`, `peers`, `settings`, `mini`, `widgets`.
- `src/routes/mini.ts`: owner-only API + static `/pwa`? сейчас `/mini`, `/pult`, `/`.
- `src/routes/widgets.ts`: публичный widget API.
- Ошибки: `MiniAppError`, `errorResponse`; JSON `{ok:false,error}`.
- Статика: custom `miniStaticRoutes`; для PWA нужен отдельный статический каталог `/app`.

## 3. Технологии
- Hono 4, `@hono/node-server`; Zod для тела/query; `hono/cors` не нужен (same-origin).
- SSE через `streamSSE` из `hono/streaming` или ручной `ReadableStream` с `transformStream`; для прокси Caddy — `X-Accel-Buffering: no`.
- Multipart: `c.req.parseBody()`/`formData()`; лимит размера (10–25 МБ) + проверка MIME.
- Rate limiting: in-memory token bucket + таблица (Redis позже).
- OpenAPI: `@hono/zod-openapi` опционально; начинать с Zod-схем и `docs/API` (можно без codegen).

## 4. Структура файлов
```text
apps/api/src/
  app/
    config.ts             # SecretaryConfig из env
    errors.ts             # AppError + errorResponse
    auth/pairing.ts
    auth/middleware.ts
    providers/service.ts
    chat/service.ts
    voice/service.ts
    tasks/service.ts
    notifications/service.ts
  routes/
    app/
      meta.ts
      auth.ts
      me.ts
      providers.ts
      conversations.ts
      chat.ts             # messages + SSE stream + cancel
      voice.ts
      tasks.ts
      reminders.ts
      notifications.ts
      push.ts             # Web Push subscription
  index.ts                # mount /api/app before /api generic
  public/app/             # build output PWA (или отдельный dist через Caddy)
```

## 5. Роутинг и middleware
```ts
// index.ts (порядок!)
app.route("/api/app", createAppApi({ store, providers, ... }));
app.route("/api/mini", createMiniRoutes(...));
app.route("/api/widgets", createWidgetRoutes(...));
app.route("/api", eventsRoutes(...)); // generic middleware после
```
- `createAppApi`:
  - `/meta`, `/auth/pair/claim` — без сессии;
  - остальные — `requireAppSession` + `requireCapability`.
- Все mutating-запросы: проверка `Origin` (если есть) и `Idempotency-Key` (где важно).
- Тело JSON — Zod `safeParse`; ошибка: `400 {ok:false,error:"validation_error",details:...}`.
- `requestId` (uuid) в логах/метриках; `x-request-id` опционально.

## 6. Основные endpoints и контракты

### 6.1. Chat
| Метод | Путь | Описание |
|---|---|---|
| GET | `/api/app/chat/conversations?limit=20&before=` | список диалогов пользователя |
| POST | `/api/app/chat/conversations` | `{title?}` → conversation |
| GET | `/api/app/chat/conversations/:id/messages?limit=50&before=` | история |
| POST | `/api/app/chat/conversations/:id/messages` | `{text, attachments?}` + header `Idempotency-Key` → `{turnId, conversationId}`; 202 Accepted |
| GET | `/api/app/chat/turns/:turnId/stream` | SSE события (`text/event-stream`) |
| POST | `/api/app/chat/turns/:turnId/cancel` | отмена |
| GET | `/api/app/chat/turns/:turnId` | статус/сообщение |

Пример POST:
```json
{ "text": "Напомни завтра в 10 позвонить Ивану", "clientMessageId": "uuid" }
```
Ответ 202:
```json
{ "ok": true, "turnId": "t_...", "conversationId": "c_...", "status": "queued" }
```
SSE события: см. [03-queue-events.md](./03-queue-events.md). `message.delta` — JSON `{text}`; `tool.started` — `{name, id}`; `approval.required` — `{approvalId, title, summary}`; `done` — `{status, messageId?}`.

### 6.2. Voice
| Метод | Путь | Описание |
|---|---|---|
| POST | `/api/app/voice/transcribe` | multipart `audio` (webm/ogg/mp3/wav), `conversationId?`, `language?` → `{ok, text, assetId, durationMs?}` |
| POST | `/api/app/voice/tts` | `{text, voice?, format?}` → audio stream/mp3 (или JSON с assetId) |
| POST | `/api/app/voice/turns` | (опционально) audio → STT + создать turn |
| GET | `/api/app/voice/assets/:id` | скачать/стримить аудио (auth owner) |
| POST | `/api/app/voice/realtime/session` | v2: ephemeral token/WebRTC offer (за фича-флагом) |

- Лимит аудио 25 МБ, 120 с; проверять MIME/магию; очищать temp/asset по TTL.
- STT через `@griha/stt`; ошибки 422 с понятным кодом.

### 6.3. Providers
См. [01-provider-gateway.md](./01-provider-gateway.md). Все ответы без ключей; `test` — реальный вызов с таймаутом 10 с.

### 6.4. Tasks/Reminders
| Метод | Путь | Описание |
|---|---|---|
| GET/POST | `/api/app/tasks` | CRUD задач; `?status=open` |
| PATCH/DELETE | `/api/app/tasks/:id` | обновление/закрытие |
| GET/POST | `/api/app/reminders` | CRUD; `schedule` + `timezone` |
| POST | `/api/app/reminders/:id/snooze` | `{minutes}` |

### 6.5. Push notifications
| Метод | Путь | Описание |
|---|---|---|
| GET | `/api/app/push/vapid-public-key` | публичный ключ |
| POST | `/api/app/push/subscriptions` | `{endpoint, keys:{p256dh,auth}}` |
| DELETE | `/api/app/push/subscriptions/:id` | удалить |

## 7. Обработка ошибок и безопасность
- Единый формат `{ok:false,error,message,details?}`; не отдавать stack trace и секреты.
- Status codes: 400 validation, 401 auth, 403 capability/tenant, 404 not found (не раскрывать чужие id), 409 idempotency/conflict, 413 payload, 422 audio/STT, 429 rate limit, 502 provider/upstream.
- Проверка принадлежности: `conversation.user_id === session.user.id && conversation.tenant_id === session.tenantId`; иначе 404 (не 403, чтобы не светить id).
- Лимиты тела: JSON 1 МБ, multipart 25 МБ; таймауты fetch к провайдеру 60 с (стрим — idle 60 с), STT/TTS 90 с.
- CORS: не нужен; Caddy same-origin.

## 8. Оптимизация
- SSE: `Cache-Control: no-cache`, `Connection: keep-alive`, `X-Accel-Buffering: no`; heartbeat 15 с.
- Не блокировать event loop: тяжёлые STT/TTS/LLM — вне HTTP-обработчика (очередь/worker).
- `GET` списков: keyset pagination (`before`/`limit`), индексы; не отдавать полные сообщения для списка conversations.
- Gzip/Brotli для JSON/статики, кроме `text/event-stream`.
- Кэш `/api/app/meta`, VAPID key, провайдер-список с коротким TTL (или ETag).
- Rate limit по userId/IP на тяжёлые endpoint'ы (`send-message`, `transcribe`, `tts`, `providers/test`).

## 9. Тестирование
- Unit: Zod-схемы, error mapping, rate limiter.
- Integration (`apps/api/src/app.test.ts` + `src/app-api.test.ts`): temp `GRISH_AI_HOME`; pairing → session; create conversation; POST message → 202 + turn; SSE читает события; cancel; providers CRUD без утечки ключей; tasks CRUD; auth walls (401/403/404).
- Contract: SSE формат (event/id/data), reconnection с `afterSeq`.
- Security: лимиты размера, MIME, path traversal для voice assets, IDOR (чужой turn → 404), CSRF Origin.
- Load: 50 одновременных SSE-клиентов, 20 POST/сек; проверить memory/FD.

## 10. Критерии приёмки
- [ ] `/api/app/*` работает за `GRIHA_SECRETARY_PWA=1`, не ломая `/api/mini/*` и `/api/widgets/*`.
- [ ] Текстовый чат и SSE-стриминг проходят end-to-end; отмена работает.
- [ ] Голосовые upload/transcribe/tts работают с лимитами и auth.
- [ ] Все ответы с секретами отфильтрованы; чужие ресурсы → 404.
- [ ] Тесты integration/security зелёные.

## 11. Риски
- Caddy по умолчанию буферизует ответы: для SSE явно отключить буферизацию (`flush_interval -1`).
- Прокси/VPN к провайдерам задерживает/рвёт стрим: heartbeat + retry/понятная ошибка.
- Гонки idempotency: UNIQUE-индекс + возврат существующего turn.
