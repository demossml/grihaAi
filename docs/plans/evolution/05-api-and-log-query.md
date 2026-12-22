# 05. API, LogQueryService и read-only SQL

Источник: [Общий план](../GRIHA-EVOLUTION-CONTOUR-PLAN-2026-12-22.md), разделы 6, 7, 10.

## 1. Цель

Дать владельцу и будущим инструментам Гриши структурированный доступ к логам и возможность выполнять безопасные read-only SQL-запросы.

## 2. Компоненты

### `LogQueryService` (`src/query/logQueryService.ts`)

- `queryLogs(filters)` — фильтры по времени, типу, severity, conversation/turn/trace/message, `q`, limit, cursor.
- `getMessageWindow(messageId, n)` — окружающие сообщения беседы.
- `getTrace(traceId)` — все события цепочки.
- `getTurnBundle(turnId)` — события и сообщения одного turn.
- `aggregate(metric, groupBy, filters)` — `count`, `avg_duration_ms`, `sum_tokens_in`, `sum_tokens_out` по allowlist измерений.
- `readSql(query)` — read-only SQL.

### Ограничения `readSql`

- только `SELECT`/`WITH`;
- один statement, без `;` в середине;
- запрещены `ATTACH`, `DETACH`, `PRAGMA`, `INSERT`, `UPDATE`, `DELETE`, `DROP`, `ALTER`, `CREATE`, `REPLACE`, `VACUUM`, `REINDEX`, `ANALYZE`, `TRIGGER`, `SAVEPOINT`, `RELEASE`, `BEGIN`, `COMMIT`, `ROLLBACK`;
- запрещены `sqlite_*`/`pragma_*` таблицы;
- allowlist таблиц: `events`, `log_messages`, `investigations`, `errors`, `analysis_reports`, `analysis_jobs`, `capabilities`, `performance_metrics`, `storage_stats`, `audit_log`;
- отдельное `readonly`-соединение, `PRAGMA query_only = ON`;
- максимум 500 строк, таймаут 5 секунд, флаг `truncated`.

## 3. HTTP API

Базовый путь: `https://<домен>/evolution/api/v1`.

- `GET /openapi.json` — OpenAPI 3.0.3.
- `GET /status` — статус, включая `storage`.
- `POST /events` — ingest (только `EVOLUTION_INGEST_TOKEN`), `507` при полном хранилище.
- `GET /logs` — фильтры + `limit` + `cursor`, возвращает `next_cursor`.
- `POST /logs/query` — structured filters JSON.
- `POST /logs/sql` — read-only SQL; только agent token; аудит; ошибки валидации `400`.
- `GET /logs/:event_id`.
- `GET /conversations/:id/messages?limit=`.
- `GET /traces/:trace_id`.
- `GET /turns/:turn_id` — turn bundle.
- `GET /errors?limit=`.
- `GET /reports?limit=`, `GET /reports/:id`.
- `GET/POST /investigations`, `GET /investigations/:id`.

## 4. Безопасность и лимиты

- `EVOLUTION_AGENT_TOKEN` — чтение, запросы логов, SQL, расследования.
- `EVOLUTION_INGEST_TOKEN` — только `POST /events`; на агентские ручки `403`.
- Rate limit: фиксированное окно 60 секунд, ключ = remote address + hash токена; по умолчанию 300 запросов/мин, настраивается `EVOLUTION_RATE_LIMIT_PER_MINUTE`; превышение — `429`.
- Все агентские запросы и отклонённые SQL пишутся в `audit_log`.
- Токены не логируются.

## 5. Проверки

- `tests/wave2.test.ts`:
  - `openapi.json` отвечает `200` и содержит `openapi: 3.0.3`;
  - FTS-поиск через `GET /logs?q=...`;
  - `POST /logs/sql` выполняет SELECT, возвращает колонки/строки;
  - лимит 500 строк и `truncated=true` на рекурсивном CTE;
  - `DELETE`, `sqlite_master`, неизвестная таблица, multi-statement и `PRAGMA` отклоняются `400`;
  - aggregate и turn bundle работают.
- после деплоя — `curl` по домену с токеном и без; проверить `401/403/200/429`.
