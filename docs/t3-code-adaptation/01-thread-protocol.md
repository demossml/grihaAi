# 01. Thread/turn event protocol и resumable stream

## Цель
Привести поток событий хода к протоколу уровня T3 Code: клиент видит не только финальный текст, но и весь жизненный цикл хода, может переподключиться без потери событий и продолжить с курсора.

## Текущее состояние
- `packages/secretary-data/src/store.ts`: таблицы `turns`, `turn_events`; методы `appendEvent`, `listEvents(turnId, afterSeq)`, `getTurn`.
- `apps/api/src/routes/app/chat.ts`: SSE `/api/app/chat/turns/:turnId/stream?afterSeq=`.
- `apps/api/src/app/turns/worker.ts`: пишет `turn.started`, `message.delta`, `tool.started/finished`, `message.completed`, `done`.
- `apps/secretary/src/app.ts`: `EventSource`, `message.delta`, `done`, reload сообщений.

## Подпункты и решения

### 1.1. Канонический event envelope
- В `@griha/secretary-core` добавить `TurnEventType` и `TurnEvent`.
- Все события имеют: `id`, `turnId`, `conversationId`, `seq`, `type`, `payload`, `createdAt`.
- `seq` монотонен в рамках turn (UNIQUE `(turn_id, seq)`), выдаётся транзакционно в `store.appendEvent`.
- Добавить `version: 1` для будущей эволюции.

### 1.2. Типология событий
- `turn.started` - модель/роль/режим.
- `thinking.delta` - reasoning/статус (если провайдер отдаёт; не обязательно раскрывать chain-of-thought, можно только этапы).
- `message.delta` - текст.
- `tool.started` / `tool.finished` / `tool.failed` - `toolCallId`, `name`, `argumentsSummary`, `resultSummary`, `durationMs`.
- `approval.required` / `approval.resolved` - `approvalId`, `toolName`, `summary`, `status`.
- `queue.updated` - позиция/состав очереди.
- `turn.failed`, `done`.
- В payload не писать API-ключи, полные системные промпты и сырые PII.

### 1.3. Snapshot + delta
- Кнопка/повторное открытие: `GET /api/app/chat/conversations/:id` возвращает `messages` + `activeTurn` + `lastSeq` (snapshot).
- SSE с `afterSeq=lastSeq` догоняет пропущенное.
- Для больших таблиц/файлов в событиях - только ссылки/идентификаторы (`assetId`, `widgetId`), не содержимое.

### 1.4. Resumable SSE
- `GET /api/app/chat/turns/:turnId/stream`:
  - `afterSeq` из query или `Last-Event-ID`;
  - если turn уже завершён, отдать все события `> afterSeq` и закрыть поток;
  - `retry: 2000` в начале SSE.
- Прокси: Caddy `flush_interval -1` для SSE; таймаут > 5 мин; heartbeat 15 с.
- Клиент: `EventSource` с `onerror`; при обрыве - переподключение с `afterSeq`, не дублировать дельты (reducer по `seq`).

### 1.5. Хранение и retention
- `turn_events` индексы: `(turn_id, seq)`, `(conversation_id, created_at)`.
- Retention: события старше N дней (30) сворачиваются в финальные сообщения; компакция job в worker.
- Для Postgres: `BIGSERIAL seq` или advisory lock; в SQLite - транзакция `SELECT MAX(seq)+1`.

### 1.6. Worker изменения
- Перед `finishTurn` добавлять `done`; при ошибке `turn.failed` + `done` (или единый терминальный).
- `TurnWorker` периодически обновляет `activity` (lastEventAt) для watchdog.
- При отмене: `cancel` endpoint пишет `turn.cancelled`, worker прекращает эмиссию.

### 1.7. API/клиент
- `GET /api/app/chat/turns/:turnId` - `{turn, lastSeq, terminal}` (для polling fallback).
- `POST /api/app/chat/turns/:turnId/cancel` (уже есть).
- В PWA: reducer `applyTurnEvent(state, event)` в отдельном `src/lib/turn-events.ts`; дубликаты по `seq` игнорируются.

## Файлы
- `packages/secretary-core/src/events.ts` - типы событий.
- `packages/secretary-data/src/store.ts` - `appendEvent` с seq, `listEvents`, `getTurnSummary`.
- `apps/api/src/routes/app/chat.ts` - resumable SSE.
- `apps/api/src/app/turns/worker.ts` - эмиссия событий.
- `apps/secretary/src/lib/turn-events.ts` - reducer.

## Оптимизация
- Батчинг `message.delta` 30-50 мс на сервере или на клиенте (не спамить DOM каждым токеном).
- Не читать всю таблицу: cursor `LIMIT 500`.
- `PRAGMA WAL` + busy_timeout; подготовленные statements.
- SSE response с `TransformStream`/ReadableStream без лишнего копирования.

## Тестирование
- Unit: seq монотонен при параллельной записи; повтор `appendEvent` id не создаёт дубль.
- Integration: POST turn -> worker tick -> SSE с `afterSeq=0` содержит все события; `afterSeq=lastSeq` возвращает только новые.
- Reconnect: обрыв после N событий -> reconnect с `Last-Event-ID` -> нет дублей.
- Cancelled turn -> событие terminal, поток закрыт.
- E2E PWA: стрим, переоткрытие чата, отображение tool-шагов.

## Критерии приёмки
- SSE можно переподключить в любой момент и получить пропущенные события.
- Все типы событий документированы и покрыты тестами.
- Клиент не теряет и не дублирует текст.
