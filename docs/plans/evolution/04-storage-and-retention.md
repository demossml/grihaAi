# 04. Хранилище, индексы, FTS5 и лимит 5 ГБ

Источник: [Общий план](../GRIHA-EVOLUTION-CONTOUR-PLAN-2026-12-22.md), разделы 5 и 13.

## 1. Цель

Обеспечить постоянный приём событий в SQLite с ограничением дискового бюджета 5 ГБ, быстрым поиском по логам и безопасной деградацией при переполнении.

## 2. Решения

- `better-sqlite3`, WAL.
- Лимит по умолчанию: `max_db_bytes = 5 ГБ`.
- `soft_db_bytes = 0.8 * max_bytes` (4 ГБ для 5 ГБ).
- `hard_db_bytes = max_bytes - reserve_bytes` (4.8 ГБ для 5 ГБ).
- `reserve_bytes = 200 МБ`.
- Проверка размера каждые 300 секунд; maintenance раз в час.
- Размер считается по `evolution.db`, `-wal` и `-shm`.
- `auto_vacuum = INCREMENTAL`; после pruning выполняется `PRAGMA incremental_vacuum`.
- При превышении soft/hard удаляются самые старые обычные `events`; `errors`, `analysis_reports`, `capabilities`, `performance_metrics`, `audit_log` и события расследований сохраняются.
- Если после очистки БД всё ещё на/за usable limit — API ingest возвращает `507`, Core держит события в outbox.
- FTS5-таблица `events_fts` по `error_message` и `message_text`, синхронизируется при записи события и очищается при pruning.

## 3. Схема

Добавлены/расширены:

- `events.error_message` — для FTS и structured-фильтров.
- `events_fts` — `FTS5(event_id UNINDEXED, error_message, message_text, tokenize='unicode61')`.
- `storage_stats` — одна строка `id=1`: `db_bytes`, `max_bytes`, `soft_bytes`, `hard_bytes`, `events_count`, `oldest_event_at`, `last_prune_at`, `pruned_events`, `alert`, `full`.
- Индексы: `severity`, `provider`, `tool_name`, `module`, а также `log_messages(turn_id)`, `log_messages(timestamp)`.

## 4. Компоненты

### `StorageManager` (`src/storage/storageManager.ts`)

- `totalBytes()` — сумма основного файла и WAL/SHM.
- `maintain()` — проверка размера, pruning до soft/usable limit, обновление `storage_stats`, алерты 80%/90%.
- `canAccept()` — если БД полна, пытается выполнить maintenance; возвращает `false`, если места всё ещё нет.
- `applyAgeRetention()` — удаление событий старше `ordinary_events_retention_days` батчами.
- `getStatus()` — статус для `/api/v1/status` и `GET /api/v1/status`.

### `EventRepository`

- `save()` пишет `error_message` и обновляет `events_fts`.
- `list()` использует FTS5 для `q` (с fallback на LIKE), поддерживает `cursor`.
- `deleteOlderThan()` удаляет события и соответствующие строки FTS.

## 5. Алерты и статус

`storage.alert` в логах и `storage.alert` в `/api/v1/status`:

- `storage_80_percent` — 80% max.
- `storage_90_percent` — 90% max.
- `storage_hard_limit` — размер на/за usable limit или `full=true`.

## 6. Проверки

- юнит/интеграционные тесты `tests/wave2.test.ts`:
  - превышение soft limit вызывает pruning;
  - `storage_stats` обновляется;
  - при полном хранилище ingest возвращает `507`;
  - FTS находит сообщение по русскому слову и ошибку по `error_message`.
- после деплоя проверять `storage` в `/api/v1/status` и `journalctl` на `storage.alert`.

## 7. Что не входит

- бесконечное хранение логов;
- внешний архив старых логов (можно добавить позже как отдельный экспорт).
