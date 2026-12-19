# PostgreSQL + pgvector: план миграции (R-43)

**Статус на 2026-12-19:** `BLOCKED` для фактической миграции — в sandbox нет PostgreSQL-сервера/кредов, а решение о SaaS-этапе принимает владелец (DECISIONS §3/§7: «сейчас SQLite + sqlite-vec; PostgreSQL + pgvector на SaaS-этапе»).
**Что уже сделано в коде:**
- R-42: интерфейсы репозиториев `packages/secretary-data/src/repositories.ts` (`Repositories`, `createSqliteRepositories`, `RepositoryOverrides`) — API читает usage через `repositories.usage.summary` и принимает overrides (`apps/api/src/app/index.ts`), т.е. вторая реализация подключается без изменения роутов.
- `scripts/pg-migration.ts` — детерминированный экспорт SQLite → NDJSON + `manifest.json` (счётчики строк и sha256 по таблицам) и проверка идентичности `verify`:

  ```bash
  npx tsx scripts/pg-migration.ts export --db /data/secretary.sqlite --out /data/pg-export
  npx tsx scripts/pg-migration.ts verify --db /data/secretary.sqlite --dir /data/pg-export
  # export: 39 tables, 12 rows → /data/pg-export
  # verify OK: 39 tables identical to export
  ```

## Что должен сделать владелец (инженер)

1. Поднять PostgreSQL 16+ с расширениями `pgvector`, `pg_trgm` (и `citext` опционально) на staging; выдать `GRIHA_PG_URL` (роль с правом DDL на отдельной схеме `griha`).
2. Подтвердить переезд (SaaS-этап) и драйвер: `GRIHA_STORAGE_DRIVER=sqlite|postgres` (default `sqlite`, откат — вернуть `sqlite`).

## Целевая схема (эскиз)

| SQLite (`secretary.sqlite`) | PostgreSQL |
|---|---|
| `TEXT` id (префиксные shortId) | `TEXT PRIMARY KEY` (без изменений — id генерирует приложение) |
| `INTEGER` (0/1 булевы: `enabled`, `addressed_to_ai`, …) | `BOOLEAN` |
| ISO-строки `created_at/updated_at/expires_at` | `TIMESTAMPTZ` (парсить ISO) |
| `*_json` (JSON-строки) | `JSONB` |
| `provider_usage` | таблица + индексы `(tenant_id, user_id, created_at)`, `(conversation_id, created_at)`, `(turn_id)`; `billing_user_id` |
| `memory_embeddings.vector_blob` + `memory_vec` (sqlite-vec) | `memory_embeddings.embedding vector(384)` + `CREATE INDEX ... USING hnsw (embedding vector_cosine_ops)`; поиск `1 - (embedding <=> $1)` |
| `turn_events(turn_id, seq)` UNIQUE | `seq BIGINT` + `UNIQUE(turn_id, seq)`; `INSERT ... RETURNING seq` (уже совместимо) |
| `budget_reservations`, `resource_grants`, `provider_cooldowns`, `tool_effects`, `tts_usage` | 1:1, additive |
| `schema_meta` | перенести как есть (маркеры миграций) |

Пример DDL-фрагмента:

```sql
CREATE TABLE memory_embeddings (
  memory_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  model TEXT NOT NULL,
  dim INTEGER NOT NULL,
  embedding vector(384) NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX memory_embeddings_hnsw ON memory_embeddings USING hnsw (embedding vector_cosine_ops);
CREATE INDEX memory_embeddings_user ON memory_embeddings (tenant_id, user_id, model);
```

## Шаги миграции (после R-42 + доступов)

1. `pg-migration.ts export` на копии прод-дампа (не на живом файле) → NDJSON + manifest.
2. Применить DDL (`packages/secretary-data-pg/sql/schema.sql`, создать в R-43-реализации) в схеме `griha`.
3. Загрузка NDJSON → PG (`COPY` или пакетные INSERT), порядок таблиц: tenants → users → conversations → conversation_members → messages → turns → turn_events → …

   (`ORDER` по FK; таблицы без FK-ограничений в SQLite — проверить consistency-запросом).
4. Тест идентичности: сравнить count + sha256 через `pg-migration.ts verify`-аналог (`SELECT ... ORDER BY …` стабильный JSON) с manifest; расхождения — блокер.
5. Контрактные тесты R-42 (`repositories.test.ts` → набор для PG-адаптера) + `vector-поиск` (cosine) на тестовой выборке.
6. Включить `GRIHA_STORAGE_DRIVER=postgres` на staging, smoke `/ready` (`database.ok`), `/metrics`, turns/usage/SSE; откат — `sqlite` + старый файл не тронут (экспорт read-only).

## RLS и квоты (R-45)

- RLS-политики по `tenant_id` (после появления PG): `ALTER TABLE ... ENABLE ROW LEVEL SECURITY`, `CREATE POLICY tenant_isolation USING (tenant_id = current_setting('griha.tenant_id'))`; приложение выставляет `SET LOCAL griha.tenant_id = $1` в начале транзакции. До этого — текущие app-фильтры (`tenant_id = ?` везде) + тесты изоляции.
- Квоты tenant (R-45) не зависят от драйвера и реализуются в приложении (env `GRIHA_TENANT_MAX_USERS` и т.п.).

## Риски/откат

- Двойная поддержка SQLite/PG до стабилизации; `GRIHA_STORAGE_DRIVER` переключает реализацию; откат — вернуть `sqlite` (данные в исходном файле не менялись — экспорт read-only).
- Бэкенд `sqlite-vec` и `pgvector` дают разные ранжирования на границе — допуск по `minScore`, тест cosine.
