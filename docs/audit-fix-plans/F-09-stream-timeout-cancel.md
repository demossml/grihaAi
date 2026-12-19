# F-09. Нет timeout на streaming провайдера; cancel не прерывает зависший fetch

**Severity:** Medium  
**Статус:** open  
**Компоненты:** `apps/api/src/app/turns/worker.ts`, `packages/providers/src/openai-compatible.ts`, `apps/api/src/routes/app/chat.ts`, `packages/secretary-data/src/store.ts` (`claimNextTurn`, lease).

## 1. Проблема
- `OpenAICompatibleAdapter.chat` вызывает `fetch` без timeout (есть только у `healthCheck`).
- `POST /api/app/chat/turns/:turnId/cancel` только меняет статус в БД; worker проверяет статус лишь при получении очередного chunk/итерации и только тогда вызывает `controller.abort()`.
- Если провайдер принял соединение и завис (не присылает байты), cancel не прерывает запрос: turn остаётся `running`, SSE висит, `/api/app/chat/:id/queue` показывает активный turn.
- Heartbeat turn обновляется только на итерациях до/после стрима; lease (`claimNextTurn`) может истечь во время долгого стрима. В multi-worker другой worker может перехватить turn (дублирование/duplicate callbacks).
- `subagent` job также не проверяет cancel внутри `for await` и не имеет timeout.

## 2. Причина
Cancellation и timeout реализованы на уровне БД-статуса, а не через `AbortController`/таймауты сетевого запроса. `TurnWorker` создаёт `AbortController`, но никто его не абортит по внешнему сигналу; cancel-эндпоинт не знает о worker.

## 3. План исправления

### Шаг 1. Таймауты в адаптере
В `ChatRequest` добавить/использовать:
```ts
timeoutMs?: number;        // общий лимит запроса/стрима
idleTimeoutMs?: number;    // отсутствие данных
```
В `OpenAICompatibleAdapter.chat`:
- комбинировать `req.signal` с `AbortSignal.timeout`/таймером idle;
- для `fetch` использовать один `AbortController`; при `done`/ошибке очищать таймеры;
- считать idle по последнему `reader.read()`; по умолчанию `timeoutMs=120_000`, `idleTimeoutMs=30_000` (конфигурируемо через env).
- При timeout бросать `ProviderError("provider_timeout", "transient")` (retryable).
- Проверять `res.body` reader: если `read()` завис, abort контроллером.

### Шаг 2. Отмена через worker
Варианты:
- **A (в одном процессе):** `TurnWorker` держит `Map<turnId, AbortController>`; cancel-эндпоинт не имеет доступа к worker (routes создаются отдельно) -> прокинуть callback `onCancel(turnId)` в `createChatRoutes`/runtime или polling-механизм.
- **B (межпроцессный, надёжнее):** cancel-эндпоинт пишет `turn_cancel_requested`/статус; worker опрашивает статус тем же таймером/`AbortSignal` (например, `setInterval` 250ms проверяет `store.getTurn(turnId).status === "cancelled"` и вызывает `controller.abort()`), независимо от прихода chunk. Это работает и при отдельном API/worker процессе.
- **C:** оба: локальный map для мгновенного abort + периодическая проверка БД.

Рекомендуется B+C: в `executeTurn` запускать lightweight watcher (setInterval/AbortController) на время `chat()` и `subagent`; при cancel/timeout — abort, закрыть SSE, записать `turn.failed`/`cancelled` + `done` (или `turn.cancelled` + `done`), `finishTurn(cancelled)`.

### Шаг 3. Heartbeat во время стрима
- `TurnWorker` обновляет `heartbeatTurn` каждые 10–15 с во время ожидания chunk/итерации (через общий таймер), чтобы lease не истёк.
- `claimNextTurn` не должен забирать `waiting_approval`.
- `requeueStaleTurns` должен уважать `status='running' AND lease_until < now` и attempts/backoff.
- Если worker упал, lease истекает; после рестарта turn возвращается в очередь (attempts+1, max 3 -> failed).

### Шаг 4. SSE/UX
- При cancel/timeout сервер эмитит терминальное событие (`turn.failed`/`cancelled` + `done`), SSE закрывается; PWA показывает «Остановлено/Ошибка» и не крутит бесконечный спиннер.
- В PWA cancel сразу помечает UI, но ждёт `done`; через 5 с — предупреждение.

### Шаг 5. Subagent/jobs
- Тот же AbortController/timeout в `executeJob("subagent")`; cancel job проверяется во время стрима; `finishJob` после abort.
- Для `job` также heartbeat `lease_until`.

## 4. Тестирование
- Unit адаптера: фейковый `fetch` отдаёт заголовки и молчит -> timeout/idle -> `ProviderError` transient; abort по signal -> fetch reject.
- Integration worker:
  - mock adapter не отдаёт chunks; `cancelTurn` -> worker завершает turn в течение <1с, статус cancelled, событие `done`/`cancelled`.
  - provider отвечает медленно > lease; heartbeat не даёт другому claim; при kill worker — requeue после lease.
  - subagent job cancel во время стрима -> cancelled.
- SSE: после cancel поток закрывается, клиент получает терминальное событие.
- Нагрузка: 5 зависших провайдеров + cancel не держат worker вечно.

## 5. Усовершенствование
- Централизованный `CancellationRegistry` (in-memory + DB watcher) для API/worker.
- Метрики: provider first-token latency, idle timeouts, cancels, stale lease recoveries.
- Конфиг таймаутов per provider/model (`ProviderConfig.timeouts`).
- Backoff/retry transient внутри turn до первого токена (не после частичного ответа).
- Circuit breaker на провайдера при серии таймаутов.

## 6. Критерии приёмки
- [ ] Cancel прерывает сетевой запрос/стрим, turn не остаётся `running`.
- [ ] Зависший провайдер завершается по timeout с понятной ошибкой.
- [ ] Lease/heartbeat не допускает дублирующий захват при долгом стриме.
- [ ] Subagent job тоже отменяем/таймаутится.
- [ ] Есть тесты с «молчащим» fetch и cancel.
