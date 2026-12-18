# 03. Durable очередь, turn events и стриминг

## 1. Цель
PWA-чат и голос должны переживать рестарты/таймауты, не терять сообщения, поддерживать стриминг токенов и отмену. Telegram и PWA используют один durable контур turn-выполнения.

## 2. Текущее состояние и переиспользование
- `apps/agent/src/runtime/orchestration/`: `queue-store.ts`, `store.ts`, `effect-worker.ts`, `event-sink.ts`, `service.ts`, `orchestrator.ts`, `types.ts`.
- Там уже есть идея events/receipts/outbox для turn-цикла; нужно переиспользовать паттерны (lease, retries, event seq) и не плодить несовместимую очередь.
- `apps/agent` работает в одном процессе с ботом; `apps/api` — отдельный процесс.

## 3. Решение
### 3.1. Два уровня
1. **Turns (для чата/голоса):** таблица `turns` + `turn_events` в `secretary.sqlite`.
   - API создаёт turn (`status=queued`) и возвращает `turnId`.
   - Worker (`apps/agent` v1 или отдельный `apps/worker`) забирает turn, выполняет агента и пишет события.
   - PWA читает события через SSE (`GET /api/app/chat/turns/:id/stream?afterSeq=N`).
2. **Outbox интеграций/уведомлений:** таблица `notifications`/`jobs` для Telegram/WebPush/календаря; retry с backoff.

### 3.2. Жизненный цикл turn
```text
queued ─► running ─► completed
   │          ├────► failed (error, retryable flag)
   │          └────► cancelled (client cancel / timeout)
   └── lease timeout → снова queued (attempts+1, max=3)
```
- `claimNext(workerId, leaseMs)`: атомарный `UPDATE ... WHERE status='queued' AND (next_attempt_at IS NULL OR next_attempt_at <= now) ORDER BY created_at LIMIT 1 RETURNING ...` (SQLite через transaction, Postgres `FOR UPDATE SKIP LOCKED`).
- Lease 30 с, heartbeat каждые 10 с; при падении worker turn возвращается в очередь.
- `attempts` max 3; фатальные ошибки (auth/bad request) не ретраятся.

### 3.3. События turn
```ts
export type TurnEventType =
  | "turn.started"
  | "message.delta"
  | "message.completed"
  | "tool.started"
  | "tool.finished"
  | "approval.required"
  | "turn.failed"
  | "done";
```
- `seq` монотонный per-turn; `payload_json`; события append-only.
- При создании `message.delta` батчить до 50–80 мс или 20–40 токенов, чтобы не писать каждую букву в SQLite.
- `message.completed` содержит финальный текст/`messageId`, `done` — финальный статус.
- `approval.required` содержит `approvalId` и краткое описание (без секретов); клиент показывает модалку.

### 3.4. SSE API
```http
GET /api/app/chat/turns/:turnId/stream
Accept: text/event-stream
Last-Event-ID: 42   (or ?afterSeq=42)
```
```
id: 43
event: message.delta
data: {"text":"Привет"}

id: 44
event: done
data: {"status":"completed"}
```
- Auth: HttpOnly cookie PWA; проверка владельца turn.
- Heartbeat `: ping\n\n` каждые 15 с; таймаут idle 90 с.
- При `turn.status` уже completed/failed — сервер отдаёт все накопленные события и `done` (или 204, если нет событий).
- Клиент при обрыве переподключается с `afterSeq`; дубликаты не страшны (клиент дедуплицирует по seq).
- Долгие ответы: сервер не держит HTTP-соединение дольше 5 минут; клиент переподключается.

## 4. Где код
```text
packages/secretary-data/src/repos/turn-repo.ts        # таблицы turns/turn_events
apps/api/src/app/turn-service.ts                     # createTurn, getTurn, streamTurn
apps/api/src/routes/app/chat.ts                      # HTTP/SSE handlers
apps/agent/src/services/app-turns/worker.ts          # poll loop + heartbeat + executeTurn
apps/agent/src/services/app-turns/executor.ts        # вызов Agent Kernel для turn
apps/agent/src/services/app-turns/stream-writer.ts   # appendEvent/delta batching
```
- v1 worker запускается в `apps/agent` процессе бота (`startAppTurnWorker`), включается `GRIHA_SECRETARY_PWA=1`.
- v2: тот же `worker.ts` запускается в отдельном `apps/worker`, без изменения контракта API.

## 5. Идемпотентность и порядок
- `POST /api/app/chat/conversations/:id/messages` требует `Idempotency-Key` (или генерирует и возвращает его); повтор возвращает существующий `turnId`.
- Один conversation выполняет turns последовательно (`turn` имеет `conversation_id`; worker проверяет отсутствие другого running turn в conversation). Параллельные сообщения в один чат ставятся в очередь.
- Отмена: `POST /api/app/chat/turns/:id/cancel` → `status=cancelled`, worker видит флаг между чанками (AbortController/signal), пишет `done`.

## 6. Ошибки и retry
- Классификация: `auth` (не ретраить), `transient`/`rate_limit` (retry с backoff 1s/3s/9s), `context_overflow` (суммаризация и повтор), `tool_error` (сообщить агенту, не падать).
- Ошибка turn: `turn.failed` + `done`, `error` сохраняется в turn; в PWA показывается понятное сообщение и кнопка «Повторить» (создаёт новый turn).
- Orphan cleanup: turn `running` с истёкшим lease > 2×lease → `failed`/`queued`.

## 7. Оптимизация
- Poll интервал worker 200–500 мс (или `EventEmitter` для in-process v1); не busy-loop.
- Один SQLite writer: worker пишет события, API читает; WAL позволяет читать без блокировки.
- Индексы: `turns(status, next_attempt_at, created_at)`, `turn_events(turn_id, seq)`.
- Батчинг `message.delta`: писать в БД раз в 50–80 мс, но отправлять SSE по мере чтения; для in-process можно через `EventEmitter`.
- Лимит размера `payload_json` (например, 64 КБ); большие tool-результаты хранить в файлах/артефактах и ссылаться.
- SSE: compression (gzip) отключать для event-stream; заголовки `Cache-Control: no-cache`, `X-Accel-Buffering: no`.

## 8. Тестирование
- Unit: `turn-repo` — claimNext, lease expiry, idempotency, event seq.
- Integration (`apps/api`): POST message → turn queued; fake worker выполняет → SSE отдаёт события в порядке; повторный POST не дублирует.
- Recovery: убить worker посреди turn → через lease turn снова в очереди; события не теряются.
- Concurrency: два worker не берут один turn; два сообщения в один conversation выполняются последовательно.
- Cancel: отмена turn → status cancelled, `done` приходит, токен-дельты прекращаются.
- E2E PWA: отправить сообщение, получить стрим, переподключиться после обрыва.

## 9. Критерии приёмки
- [ ] Сообщение не теряется при падении/рестарте API или worker.
- [ ] PWA получает токены в реальном времени, умеет переподключиться и отменить turn.
- [ ] Telegram и PWA используют один механизм выполнения turn.
- [ ] Повторный запрос с тем же Idempotency-Key возвращает тот же turn.
- [ ] Нагрузочный тест: 20 одновременных чатов, p95 первого события < 500 мс (без учёта модели).

## 10. Риски
- SQLite contention при многих turn: v1 — 1 tenant/небольшая нагрузка; v2 — Postgres/Redis.
- Память/БД при очень длинных ответах — лимит на turn, суммаризация.
- SSE в Safari/PWA: проверять переподключение и буферизацию прокси (Caddy `flush_interval -1` при необходимости).
