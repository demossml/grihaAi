# План внедрения контура исследования Гриши (Grisha Evolution)

Дата: 2026-12-22
Статус: проект/согласованные решения, код ещё не внедрён

## 1. Принятые решения

- Контур держим **отдельно** от ядра Гриши: отдельный сервис, отдельная БД, отдельный деплой.
- `grihaAi` знает только тонкий клиент событий и инструменты вызова Evolution; внутренности Evolution не импортируются.
- Доступ снаружи — через существующий **домен и HTTPS reverse proxy**, без Tailscale.
- Авторизация — **Bearer-токен в env** на обеих сторонах. Токен не хардкодится в исходники и не попадает в git/логи.
- **Векторную БД не используем.** Логи и отчёты ищем через SQLite-индексы, FTS5 и read-only SQL-инструмент.
- 100% событий Гриши захватываются постоянно лёгким коллектором. Тяжёлый LLM-контур исследования запускается только по триггеру.
- Бюджет логов — **5 ГБ**. Это кольцевой буфер: старые обычные логи удаляются, отчёты и расследования хранятся дольше.

## 2. Топология

```text
grihaAi (Core)
  │  события через EvolutionSink
  ▼
griha-evolution.service                 ← всегда работает, без LLM
  ├─ collector: приём событий
  ├─ SQLite evolution.db
  └─ HTTP API /api/v1/*
  ▲
  │ запросы к логам и управление
griha-evolution-worker                  ← запускается по триггеру
  ├─ LLM-анализ
  ├─ LogQueryService
  └─ отчёт → выход
```

- `griha-evolution.service` слушает `127.0.0.1:4100`.
- Reverse proxy публикует `https://<домен>/evolution/` → `127.0.0.1:4100`.
- `griha-evolution-worker` — transient-процесс (`systemd-run` или дочерний процесс API), живёт только на время расследования.
- Отдельная БД: `~/.grisha-ai/evolution/evolution.db`.
- Отдельные env-файлы, systemd-юнит, логи и лимиты памяти.

## 3. Разделение слоёв

### 3.1 Сбор логов — всегда включён

Нужен для 100% логирования: если писать логи только при ошибке, часть событий будет потеряна.

Коллектор:
- принимает батчи событий от Core;
- валидирует и нормализует;
- вырезает секреты до записи;
- пишет в SQLite;
- не вызывает LLM;
- имеет минимальное потребление памяти и не блокирует Core.

### 3.2 Контур исследования — по требованию

Запускается при:
1. ошибке (`ERROR`/`CRITICAL`);
2. команде владельца через Гришу;
3. фидбеке «Гриша, ты ошибся».

Worker:
- получает задачу расследования;
- выбирает нужный срез логов через `LogQueryService`;
- может сам запрашивать дополнительные данные по логам;
- строит отчёт;
- сохраняет отчёт;
- завершается.

LLM в фоне, без триггера, не вызывается.

## 4. 100% логирование

Пишем все события Гриши:

- входящие и исходящие сообщения Telegram/PWA;
- каждый turn: старт, конец, режим, выбранные инструменты, длительность;
- вызовы провайдера: модель, токены, длительность, ошибка/пустой ответ;
- вызовы инструментов: имя, аргументы после redaction, результат, ошибка, длительность, approval;
- ошибки API/сети/БД/модели/инструментов;
- `task_unfulfilled`, capability gaps, деградации;
- performance-метрики;
- делегирование, субагенты, скиллы;
- действия самого Evolution: запуск анализа, запросы к логам, создание отчёта.

### 4.1 Контракт события

```text
event_id
schema_version
timestamp
event_type
severity
source
service
channel
conversation_id
turn_id
message_id
trace_id
task_id
agent_mode
provider
model
tool_name
duration_ms
tokens_in
tokens_out
error_type
error_message
fingerprint
payload_json
truncated
redacted
```

Правила:
- у каждого события уникальный `event_id`;
- доставка идемпотентна по `event_id`;
- секреты токены/пароли/ключи вырезаются до записи;
- большие тела ограничиваются (например 32 КБ) с флагом `truncated`, чтобы один лог не съел бюджет.

### 4.2 Надёжность доставки

В Core используется `EvolutionSink`:
- отправка в Evolution — асинхронная, не блокирует ответ пользователя;
- при недоступности Evolution события пишутся в локальный bounded outbox;
- фоновая доставка повторяет отправку;
- ошибка доставки лога не должна ломать ход Гриши.

## 5. Хранилище и лимит 5 ГБ

- `better-sqlite3`, WAL.
- `sql.js` из присланного архива не использовать: он перезаписывает БД целиком на каждую запись.
- `max_db_bytes = 5 ГБ`.
- проверить: 4 ГБ soft limit, 4.8 ГБ hard limit, 200 МБ резерв.
- проверка размера каждые 5 минут.
- алерты на 80%/90%.
- при превышении: удалять самые старые обычные логи; отчёты, расследования и метаданные ошибок сохранять дольше.
- `auto_vacuum=INCREMENTAL`, периодический maintenance/VACUUM.
- если места нет даже после очистки: ingest возвращает `507`, Core держит события в outbox и шлёт алерт.

Ограничение: 100% логирование означает 100% захват событий, но не бесконечное хранение. В пределах 5 ГБ старые логи удаляются.

### 5.1 Основные таблицы

```text
log_events          — события, индексы, payload_json
log_messages        — сообщения для scope "последние N сообщений"
investigations      — запущенные расследования
analysis_jobs       — очередь и состояние worker
reports             — ANALYSIS.md, PROMPT.md, summary, token usage
errors              — группы ошибок, fingerprint, occurrences
capabilities        — capability gaps
performance_metrics — метрики
storage_stats       — размер БД, лимиты, pruning
audit_log           — кто что запросил и запустил
```

Индексы:
- `timestamp`, `event_type`, `severity`, `conversation_id`, `turn_id`, `trace_id`, `task_id`, `fingerprint`, `module`, `tool_name`, `provider`.

FTS5:
- опциональный полнотекстовый индекс по `error_message` и тексту сообщений;
- используется для поиска без векторной БД.

## 6. Работа с логами

Внутренний `LogQueryService`:

```text
query_logs(filters)          — фильтры по времени, типу, severity, conversation, trace, turn, тексту
get_message_window(id, n)    — последние/окружающие N сообщений
get_trace(trace_id)          — вся цепочка turn
get_turn_bundle(turn_id)     — сообщение + ответ + tool calls + provider + ошибка
aggregate(metric, group_by)  — статистика
read_sql(select_query)       — read-only SQL для глубоких запросов
```

Ограничения `read_sql`:
- только `SELECT`/`WITH`;
- отдельное read-only соединение, `PRAGMA query_only=ON`;
- allowlist таблиц/вью;
- лимит 500 строк;
- таймаут 5 секунд;
- запрещены `ATTACH`, `PRAGMA`, `INSERT`, `UPDATE`, `DELETE`, `DROP`.

## 7. API

Базовый URL: `https://<домен>/evolution/api/v1`.

### 7.1 События

```text
POST /events
```

Принимает батч событий от Core. Ответ `202`.

### 7.2 Чтение логов

```text
GET  /logs?from=&to=&type=&severity=&conversation_id=&trace_id=&q=&limit=&cursor=
POST /logs/query
GET  /logs/:event_id
GET  /conversations/:id/messages?limit=50
GET  /traces/:trace_id
GET  /errors?status=open&limit=50
GET  /status
GET  /health
```

### 7.3 Расследования

```text
POST /investigations
GET  /investigations/:id
POST /investigations/:id/cancel
GET  /investigations?limit=
```

Пример запроса:

```json
{
  "trigger": "manual",
  "question": "Исследуй последние 10 сообщений: Гриша ответил неправильно",
  "scope": {
    "kind": "last_messages",
    "count": 10,
    "conversation_id": "tg:123456"
  },
  "context": {
    "turn_id": "turn_abc",
    "message_ids": ["msg_1", "msg_2"],
    "correction": "Гриша, ты ошибся: продажи не за тот день"
  },
  "budget": {
    "max_tokens": 8000,
    "timeout_seconds": 120
  }
}
```

Поддерживаемые `scope`:
- `last_window` — `from`/`to`, например последние 24 часа;
- `last_messages` — последние N сообщений беседы;
- `turn` — конкретный turn;
- `trace` — весь trace;
- `error` — группа ошибок по fingerprint;
- `all` — общий срез за период.

### 7.4 Отчёты

```text
GET /reports?limit=&cursor=
GET /reports/:report_id
```

## 8. Триггеры

### 8.1 Ошибка

Core фиксирует `ERROR`/`CRITICAL` → `EvolutionSink` отправляет событие → Evolution создаёт расследование → запускается worker.

Защиты:
- дедупликация по `fingerprint`;
- cooldown (например 60 минут);
- не запускать на ожидаемые validation errors;
- конфиг `auto_investigate: true/false`;
- максимум 1–2 расследования одновременно.

### 8.2 Команда владельца через Гришу

Команды распознаются как вызов `evolution_start_investigation`:

- «Подними контур исследования» → последние 24 часа + текущая беседа;
- «Подними контур и исследуй последний день» → `last_window: 24h`;
- «Исследуй последние 10 сообщений» → `last_messages: 10` текущей беседы;
- «Проверь ошибки за час» → `last_window: 1h`, `kind: errors`.

### 8.3 Фидбек «Гриша, ты ошибся»

Core распознаёт корректировку:
- берёт `turn_id`, `conversation_id`, последние сообщения, tool calls, ответ модели, провайдера, commit;
- отправляет в Evolution `trigger: user_feedback`;
- Evolution запускает worker;
- работник разбирает именно этот случай;
- отчёт возвращается владельцу.

## 9. Инструменты Гриши

Только для владельца:

```text
evolution_start_investigation(question, scope, context)
evolution_get_investigation(id)
evolution_get_report(id)
evolution_list_errors(status, limit)
evolution_logs_query(filters)
evolution_logs_sql(select_query)   — только owner, read-only
```

Правила:
- обычный пользователь не может запускать расследование;
- каждый вызов пишется в `audit_log`;
- инструменты не изменяют код Core и не пишут в `main`.

## 10. Безопасность

- `EVOLUTION_AGENT_TOKEN` — чтение + запуск расследований;
- `EVOLUTION_INGEST_TOKEN` — только приём событий от Core;
- токены только в env/systemd EnvironmentFile;
- HTTPS через существующий домен;
- Evolution слушает только `127.0.0.1`;
- rate limit на API;
- secret redaction до записи;
- read-only SQL;
- аудит всех административных и агентских действий.

## 11. Этапы внедрения

### Этап 0. Подготовка

- создать отдельный сервис `griha-evolution`;
- завести маршрут `https://<домен>/evolution/` → `127.0.0.1:4100`;
- выпустить `EVOLUTION_AGENT_TOKEN` и `EVOLUTION_INGEST_TOKEN`;
- положить токены в env, не в git;
- сделать бэкап существующих БД Core;
- зафиксировать контракты `Event v1` и `Investigation v1`.

### Этап 1. Логи и 5 ГБ

- `better-sqlite3` + WAL;
- `log_events`, `log_messages`, индексы;
- `EvolutionSink` в Core;
- инструментирование `TurnWorker`, Telegram, провайдера, tool calls, approvals, делегирования;
- локальный outbox и повторная доставка;
- quota manager 5 ГБ + pruning + алерты;
- проверка, что при падении Evolution Core продолжает отвечать.

### Этап 2. API и работа с логами

- HTTP API `/api/v1/*`;
- Bearer-auth, scopes, rate limit, audit;
- endpoints logs/errors/conversations/traces;
- structured filter API;
- read-only SQL с ограничениями;
- OpenAPI `/api/v1/openapi.json`.

### Этап 3. Контур исследования

- `investigations` + очередь;
- on-demand worker;
- реальный LLM-провайдер вместо `StubLLMProvider`;
- evidence pack по scope;
- agentic loop: модель вызывает `LogQueryService`;
- отчёт: факты, гипотезы, причина, рекомендации, тесты, риски;
- лимит токенов, таймаут, max concurrency;
- worker завершается после отчёта.

### Этап 4. Триггеры Гриши

- инструменты `evolution_*` в PWA/Telegram;
- парсер команд;
- автоматический запуск по ошибке с cooldown;
- сценарий «Гриша, ты ошибся»;
- доставка отчёта обратно в чат/владельцу.

### Этап 5. Приёмка и стабилизация

- интеграционные и нагрузочные тесты;
- проверка 5-ГБ лимита;
- проверка безопасности;
- мониторинг и алерты;
- включение `auto_investigate` на ограниченный период.

## 12. Критерии приёмки

1. 100% логов: тестовый диалог с сообщениями, tool calls, ошибкой и пустым ответом — все события в БД.
2. 5 ГБ: после наполнения БД старые логи удаляются, новые события продолжают приниматься.
3. Доступ: `curl` по домену с токеном получает статус, логи, ошибки, отчёты; без токена — `401`.
4. Команда: «подними контур и исследуй последние 10 сообщений» создаёт investigation и возвращает отчёт.
5. Ошибка: после `ERROR` автоматически создаётся investigation, worker запускается и завершается.
6. Фидбек: «Гриша, ты ошибся…» создаёт investigation с привязкой к turn/conversation/последним сообщениям.
7. Логи: модель фильтрует и извлекает данные через `LogQueryService`.
8. Изоляция: остановка Evolution не ломает ответы Гриши; события не теряются, уходят в outbox.
9. Безопасность: токены не в git/логах; секреты замаскированы; SQL только read-only.
10. Стоимость: расследование не превышает token budget и не запускает LLM в фоне без триггера.

## 13. Решение по векторной БД

**Векторную БД не используем.**

Причины:
- исследования инцидентов — это структурированные запросы (время, trace, conversation, turn, error fingerprint, tool, provider), а не семантический поиск;
- точные связи важнее «похожих по смыслу» записей;
- эмбеддинги требуют токенов, места и постоянного обновления при потоке 100% логов;
- 5-ГБ бюджет логов не должен тратиться на индекс;
- дополнительный сервис увеличивает операционную сложность и риски безопасности.

Вместо этого:
- SQLite + индексы;
- FTS5 для текстового поиска;
- fingerprint для группировки ошибок;
- `LogQueryService` и read-only SQL для модели.

Когда можно вернуться к вопросу:
- только при подтверждённой потребности в семантическом поиске по большим текстам/отчётам;
- и лучше индексировать не сырые логи, а отдельные summary/отчёты;
- как отдельный необязательный слой, не меняя основную схему логов.

## 14. Что явно не входит в эту версию

- векторная БД и эмбеддинги;
- автоматическое изменение кода Гриши;
- запись в `main`, merge и автодеплой;
- бесконечное хранение логов;
- Tailscale как обязательный транспорт.
