# 02. Steering, очередь и отмена хода

## Цель
Как в T3 Code: пользователь может отправлять follow-up сообщения во время работы агента, ставить задачи в очередь, отменять/перебивать ход и видеть позицию очереди.

## Текущее состояние
- `turns` в `packages/secretary-data/src/store.ts`: статусы `queued/running/completed/failed/cancelled`, idempotency key.
- `apps/api/src/routes/app/chat.ts`: создание turn, cancel.
- `apps/api/src/app/turns/worker.ts`: claimNextTurn, последовательное выполнение.
- В Telegram уже есть `cancel` и очередь сообщений (из Griha 3.0 внедрения).

## Подпункты и решения

### 2.1. Модель очереди
- `turns` + поля: `status`, `priority` (default 100), `available_at`, `lease_until`, `worker_id`, `attempts`, `parent_turn_id?`, `steer_mode`.
- Индексы: `(conversation_id, status, created_at)`.
- Один активный turn на conversation (SQLite partial unique index `WHERE status IN ('queued','running')`, либо проверка в транзакции).
- Очередь в API: `GET /api/app/chat/conversations/:id/queue`.

### 2.2. Режимы отправки
- `normal` - если активный turn есть, сообщение ставится в очередь.
- `steer` - сообщение добавляется в контекст текущего turn как `user_steer` и учитывается на следующем шаге tool-loop/перед финализацией.
- `interrupt` - отменяет текущий turn и сразу запускает новое сообщение.
- В PWA: кнопка «Отправить сейчас» / «В очередь»; в Telegram - reply/команда.

### 2.3. Контракт API
```ts
POST /api/app/chat/conversations/:id/messages
{
  text: string;
  mode?: "normal" | "steer" | "interrupt";
  idempotencyKey?: string;
}
→ { turn: Turn; queued: boolean; position?: number; activeTurnId?: string }
```
- `POST /api/app/chat/turns/:turnId/steer` `{text}` (для активного turn).
- `POST /api/app/chat/turns/:turnId/cancel`.
- `POST /api/app/chat/queue/:turnId/priority` (опционально).

### 2.4. Worker и steering
- Worker проверяет `store.takeSteering(turnId)` перед каждым вызовом модели и после tool-call.
- Steering-сообщения сохраняются как `messages` с role `user` и `meta.kind="steer"`, чтобы история была консистентна.
- При `interrupt`: текущий turn `cancelled`, новый turn создаётся в той же транзакции.
- AbortSignal: worker прерывает fetch к провайдеру при cancel (нужно прокинуть AbortController в adapter.chat).

### 2.5. Отмена и таймауты
- `cancel` идемпотентен: если turn уже terminal - 200.
- Таймаут turn (например 5 мин) -> `failed` + событие `error`/`done`.
- При рестарте worker: `requeueStaleTurns(now)` возвращает `running` с истёкшим lease в `queued` с `attempts+1` (max 3).
- Idempotency: повторный POST с тем же `Idempotency-Key` возвращает существующий turn.

### 2.6. UI
- PWA: плашка «Агент работает» + список очереди, кнопки «Перебить», «Отменить», индикатор позиции.
- Telegram: если пришло сообщение во время генерации, бот может отправить «поставлено в очередь» (существующий queue controller).

## Файлы
- `packages/secretary-core/src/index.ts` - `Turn`, `TurnMode`.
- `packages/secretary-data/src/store.ts` - queue/steer методы.
- `apps/api/src/app/turns/worker.ts` - steering check, AbortController.
- `apps/api/src/routes/app/chat.ts` - mode/steer endpoints.
- `apps/secretary/src/app.ts` - UI очереди.

## Оптимизация
- Claim next turn одним `UPDATE ... RETURNING` (SQLite 3.35+) или транзакцией.
- Не опрашивать очередь чаще 250 мс/LISTEN; на SQLite - polling с backoff.
- Steering хранить отдельно от больших сообщений, чтобы не перечитывать всё.

## Тестирование
- Unit: два POST -> второй queued; `mode=steer` не создаёт новый turn; `mode=interrupt` отменяет первый.
- Worker: steer перед вторым шагом tool-loop попадает в messages; cancel прерывает adapter (mock с задержкой).
- Idempotency: повторный POST не дублирует.
- Recovery: `running` с истёкшим lease возвращается в очередь; после 3 попыток - failed.
- E2E: отправить два сообщения, увидеть очередь и ответы по порядку; interrupt.

## Критерии приёмки
- Можно отправить follow-up во время работы без потери сообщения.
- Cancel/interrupt не оставляют вечный `running`.
- Очередь видна в PWA и Telegram.
