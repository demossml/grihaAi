# 11. Фоновые задачи, subagents и очередь исполнения

## Цель
Как в T3 Code: долгие задачи не блокируют чат; можно запускать фоновые задания, подзадачи/subagents, видеть статус, отменять и получать уведомления.

## Текущее состояние
- `apps/api/src/app/turns/worker.ts`: один poll-worker, tools (`task_create`, `reminder_create`, `memory_save`, `memory_search`).
- `apps/agent/src/runtime/delegation/*`, `runtime/orchestration/*` - уже есть идеи/наработки durable orchestration.
- `apps/agent/src/cron/deterministic-tasks.ts`, `services/reminders/*` - напоминания.

## Подпункты и решения

### 11.1. Модель фоновой задачи
- `background_jobs`: id, tenantId, userId, conversationId, type (`agent_task|reminder_dispatch|widget_refresh|digest`), status (`queued/running/waiting_approval/completed/failed/cancelled`), input_json, result_json, attempts, priority, availableAt, leaseUntil, parentJobId, createdAt.
- Отдельно от чат-turn: чат может создать job и вернуть `jobId`, а сам продолжить диалог.
- Job event-лог переиспользует `turn_events`/отдельный `job_events` (cursor/SSE).

### 11.2. Worker pool и lease
- `JobWorker`: claimNextJob (`UPDATE ... RETURNING`), heartbeat lease, retry с exponential backoff (max 3), dead-letter.
- На SQLite - один процесс/поток; при переходе на Postgres/Redis - несколько воркеров с FOR UPDATE SKIP LOCKED.
- Recovery: running с истёкшим lease -> queued.
- Graceful shutdown: дождаться текущего или вернуть в очередь.

### 11.3. Subagents / делегирование
- Tool `subagent_run`: `{task, role?, maxSteps?, budget?, tools?}`.
- Subagent получает **пересечение** capability родителя (см. 04), отдельный budget/лимит времени, свой turn/логи.
- Результат возвращается родителю как tool result + ссылка на timeline; при необходимости - approval на внешние действия.
- Максимум параллельных subagents (например 2-3), очередь остальных.
- Запрет рекурсивного делегирования глубже N (1-2).

### 11.4. Триггеры и планировщик
- Cron/интервалы/события: утренний дайджест, проверка напоминаний, periodic widget refresh.
- `scheduler_tasks` (`id, type, schedule_json, nextRunAt, enabled, lastRunAt`); scheduler enqueues job.
- Часовой пояс пользователя; DST-safe (хранить UTC + TZ).
- Idempotency по `(taskId, scheduledFor)`.

### 11.5. Уведомления
- Job завершился -> notification (PWA Web Push/Telegram), событие в чат.
- Не будить пользователя ночью (quiet hours) - отложить до утра, кроме critical.
- Дедупликация уведомлений по jobId.

### 11.6. UI
- PWA: экран «Задачи/Фоновые»: список, статус, прогресс, cancel, ссылка на результат/диалог.
- В чате: карточка «Задача запущена в фоне» с jobId и статусом.
- Telegram: краткое уведомление о завершении/ошибке.

## Файлы
- `packages/secretary-data/src/store.ts` - background_jobs, scheduler_tasks.
- `apps/api/src/app/jobs/worker.ts`, `routes/app/jobs.ts`.
- `apps/api/src/app/turns/worker.ts` - tool `subagent_run`.
- `apps/secretary/src/app.ts` - экран jobs.
- `apps/agent/src/runtime/delegation/*` - переиспользовать/адаптировать.

## Оптимизация
- Отдельный пул/лимит concurrency; не занимать чат-воркер долгими job.
- Ограничения токенов/времени на subagent; отмена через AbortController.
- Индексы `(status, available_at)`, `(tenant, user, created_at)`.
- Батчинг событий job в SSE.

## Тестирование
- Unit: lease/retry/expired recovery; idempotency scheduler.
- Integration: чат создаёт job -> worker выполняет -> notification; cancel running job.
- Subagent: capability subset, max depth, budget exceeded -> fail без утечки.
- Crash simulation: process restart -> running job возвращается/не теряется.
- E2E PWA: запуск фоновой задачи и отображение статуса.

## Критерии приёмки
- Долгая задача не блокирует чат и переживает рестарт.
- Subagents ограничены правами/бюджетом.
- Пользователь видит и может отменить фоновые задачи.
