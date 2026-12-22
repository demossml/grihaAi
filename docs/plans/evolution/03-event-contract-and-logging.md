# 03. Контракт событий и 100% логирование

Источник: [Общий план](../GRIHA-EVOLUTION-CONTOUR-PLAN-2026-12-22.md), разделы 3–4.

## 1. Цель

Гарантировать, что каждое значимое действие Гриши фиксируется в Evolution в структурированном виде, при этом:

- логирование не блокирует и не ломает ответы пользователю;
- секреты не попадают в БД и отчёты;
- события можно точно искать по времени, chat/turn/trace, типу, ошибке, инструменту и тексту;
- при недоступности Evolution события не теряются.

## 2. Контракт события v1

### 2.1 Обязательные поля

| Поле | Тип | Описание |
|---|---|---|
| `event_id` | string | уникальный ID, например `evt_...` |
| `schema_version` | string | `1` |
| `timestamp` | ISO string | время возникновения |
| `event_type` | string | тип события из каталога |
| `severity` | string | `DEBUG/INFO/NOTICE/WARNING/ERROR/CRITICAL/FATAL` |
| `source` | string | `griha-core` / `telegram-bot` / `grisha-api` / `evolution` |
| `service` | string | `api` / `agent` / `evolution` |

### 2.2 Контекстные поля

```text
channel                 tg | pwa | system
conversation_id         идентификатор переписки
turn_id                 идентификатор хода
message_id              идентификатор сообщения
trace_id                цепочка выполнения
task_id                 задача/делегирование
agent_mode              chat | finance | documents | ...
provider, model
tool_name
duration_ms
tokens_in, tokens_out
error_type, error_message, fingerprint
payload_json            произвольный JSON, после redaction
truncated               bool
redacted                bool
```

### 2.3 Каталог типов событий

Минимум для первой версии:

```text
message_received
message_sent
turn_started
turn_finished
turn_empty_response
turn_cancelled
tool_call_started
tool_call_finished
tool_call_failed
provider_request
provider_response
provider_error
provider_retry
approval_requested
approval_resolved
delegation_started
delegation_finished
task_unfulfilled
capability_gap
performance_metric
token_usage
error
system_started
system_stopped
config_changed
investigation_started
investigation_finished
```

Допускается расширение, но неизвестный `event_type` должен приниматься как `custom_*` с warning, а не ронять приём.

### 2.4 Ограничения размера

- максимальный размер одного события — 64 КБ;
- текст сообщения/стек/ответ модели обрезается до 32 КБ с `truncated: true`;
- полные большие тела не отправляются; вместо них — hash и превью;
- если payload слишком большой, событие всё равно фиксируется, но с флагом.

## 3. Что именно логируем

### 3.1 Сообщения

- входящее сообщение пользователя: текст после redaction, channel, conversation_id, message_id;
- исходящий ответ Гриши: текст, message_id, duration;
- сообщения в PWA и Telegram должны давать одинаковый набор полей.

### 3.2 Ходы (turns)

- `turn_started`: conversation_id, turn_id, mode, selectedTools, provider/model;
- `turn_finished`: status, duration, tokens, final_text_length, error;
- `turn_empty_response`: reason (`empty_model_response`, `tool_loop_exhausted`), provider, model, mode;
- `turn_cancelled`: причина/инициатор.

### 3.3 Провайдер

- запрос: provider, model, temperature/thinking, размер контекста (без секретов);
- ответ: finish_reason, tokens_in/out, длительность, пустой/непустой;
- ошибка/retry: тип, код, длительность, был ли повтор.

### 3.4 Инструменты

- `tool_call_started`: имя, tool_call_id, аргументы после redaction;
- `tool_call_finished`: результат (превью или ошибка), длительность;
- `tool_call_failed`: error_type, error_message;
- `approval_requested/resolved`: имя инструмента, решение, actor.

### 3.5 Делегирование и субагенты

- создание задачи;
- старт/завершение worker;
- бюджет/таймаут;
- ошибка.

### 3.6 Ошибки

- все `ERROR/CRITICAL` из API, Telegram, tool executor, provider;
- `task_unfulfilled` с reason_category;
- capability gaps;
- системные ошибки сервисов.

### 3.7 Действия Evolution

- старт/конец расследования;
- запросы к логам (кратко: фильтр, сколько строк);
- создание отчёта;
- ошибки worker/LLM.

## 4. Единая точка логирования в Core

Нельзя разбрасывать `fetch` по коду. Вводится один модуль `EvolutionSink`.

```text
EvolutionSink
  emit(event): void             — неблокирующая постановка в очередь
  emitBatch(events): void
  flush(): Promise<void>
  stats(): { queued, sent, dropped, outbox }
```

### 4.1 Места вызова

- `apps/api/src/app/turns/worker.ts` — turn, provider, tools, errors;
- `apps/agent/.pi/extensions/telegram-bot/TelegramSessionPool.ts` — сообщения, turns, tool calls;
- обёртка провайдера — запросы/ответы/ошибки;
- tool executor — старт/конец/ошибка/approval;
- делегирование — задачи/субагенты;
- `apps/api`/`agent` error boundary — фатальные ошибки.

### 4.2 Инварианты

- `emit` никогда не бросает и не ждёт сеть;
- не логировать секреты;
- не терять событие при любом исключении в обработчике;
- `turn_id`/`trace_id` пробрасываются через весь путь;
- `EVOLUTION_ENABLED=false` → no-op без записи.

## 5. Локальный outbox

Если Evolution недоступен, события не должны пропадать.

### 5.1 Схема outbox (в Core)

```text
evolution_outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id TEXT UNIQUE NOT NULL,
  payload TEXT NOT NULL,
  created_at TEXT NOT NULL,
  attempts INTEGER DEFAULT 0,
  last_error TEXT,
  next_attempt_at TEXT
)
```

### 5.2 Отправитель

- раз в 1–2 секунды забирает пачку до 50 событий;
- отправляет `POST /api/v1/events` с `EVOLUTION_INGEST_TOKEN`;
- таймаут 300–500 мс;
- при `2xx` удаляет записи;
- при ошибке увеличивает `attempts`, ставит `next_attempt_at` с backoff;
- если outbox > 50 МБ или > 100k записей — алерт, старые обычные события отбрасываются по политике, ошибки остаются;
- Core не блокируется на отправке.

### 5.3 Идемпотентность

- Evolution хранит `event_id` с уникальным индексом;
- повторная доставка не создаёт дубль, а возвращает `already_exists` в статистике;
- порядок событий по времени не гарантируется глобально; для trace/turn используется timestamp + sequence, если нужно.

## 6. Redaction

На стороне Core, до отправки:

- regex/список ключей как в `SecretFilter` из архива;
- маскировать: `api_key`, `token`, `password`, `secret`, `authorization`, `Bearer ...`, `sk-...`, `ghp_...`, `github_pat_...`;
- в `payload_json` заменять чувствительные ключи на `<REDACTED>`;
- не логировать сырые HTTP-заголовки;
- на стороне Evolution — повторная проверка (defense in depth).

## 7. Производительность

- batching до 50 событий;
- асинхронная очередь;
- не писать на диск Core синхронно, кроме быстрого INSERT в outbox;
- Evolution принимает батч и делает одну транзакцию на пачку;
- лимит размера тела запроса — 5 МБ;
- при нагрузке важнее сохранить факт события, чем полный текст: работает `truncated`/summary.

## 8. Как это связано с 5 ГБ

- 100% событий захватываются;
- payload ограничен;
- `log_events` и `log_messages` попадают под pruning при 5 ГБ;
- отчёты, расследования и метаданные ошибок не удаляются вместе с обычными логами (см. документ 04).

## 9. Порядок реализации

1. Зафиксировать JSON Schema `Event v1` в `grisha-evolution` и в Core.
2. Реализовать `EvolutionSink` + outbox в Core.
3. Реализовать приём и валидацию `POST /api/v1/events`.
4. Подключить сообщения и turns в Telegram.
5. Подключить turns/provider/tools/errors в PWA.
6. Подключить approvals/delegation/skills.
7. Добавить redaction на обоих концах.
8. Добавить тестовый сценарий, который считает все события.

## 10. Критерии готовности

- Один тестовый диалог с сообщением, tool call, провайдером и ошибкой даёт полный набор событий в `log_events`/`log_messages`.
- `EvolutionSink` не увеличивает время ответа пользователю более чем на согласованный бюджет (проверить в тесте).
- При остановленном Evolution события остаются в outbox и доставляются после старта.
- Повторная отправка одного `event_id` не создаёт дубль.
- В логах нет токенов и паролей.
- События `turn_empty_response`, `tool_call_failed`, `task_unfulfilled` присутствуют и имеют контекст.
- `turn_id`, `conversation_id`, `trace_id` позволяют собрать полный кейс по одному запросу.
