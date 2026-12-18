# 02. Модель данных и хранилище

## 1. Цель
Единая tenant-aware модель данных для PWA, Telegram, голоса, задач, провайдеров и уведомлений. Сейчас — SQLite `better-sqlite3`, позже — PostgreSQL без изменения доменных интерфейсов.

## 2. Текущее состояние
- SQLite-файлы в `~/.grish-ai` / `/data/.grish-ai`: `telegram.sqlite`, `group-memory.sqlite`, `moderation.sqlite`, `approvals.sqlite`, `handoffs.sqlite`, `widgets.sqlite`, `rules.sqlite`, `skill-proposals`.
- `apps/agent/src/runtime/storage/sqlite.ts` - `openSqlite`, `runMigrations`, WAL.
- `apps/agent/src/runtime/memory/sqlite-store.ts` - память.
- `apps/api/src/settings.ts`, `apps/api/src/mini-app/provider.ts` - существующие чтения/записи.
- `@griha/secretary-*` пока нет.

## 3. Технологии
- `better-sqlite3` (синхронный, быстрый, WAL) + `sqlite-vec` для векторов (уже есть в `apps/agent`).
- SQL-миграции в `packages/secretary-data/src/migrations/*.sql`, runner с `schema_migrations`.
- Для v2: `pg` (PostgreSQL 16), `pgvector`; те же репозитории.

## 4. Схема v1 (SQLite)
Файл `secretary.sqlite` (отдельный от существующих, чтобы не смешивать миграции; при необходимости миграция связей).

```sql
CREATE TABLE tenants (
  id TEXT PRIMARY KEY, name TEXT, created_at TEXT NOT NULL
);
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  telegram_id TEXT UNIQUE,
  display_name TEXT,
  role TEXT NOT NULL DEFAULT 'member', -- owner/admin/member/viewer
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE user_identities (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, provider TEXT NOT NULL,  -- telegram/email/google
  external_id TEXT NOT NULL, meta_json TEXT, created_at TEXT NOT NULL,
  UNIQUE(provider, external_id)
);
CREATE TABLE conversations (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, user_id TEXT NOT NULL,
  channel TEXT NOT NULL, chat_id TEXT, title TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX idx_conv_user ON conversations(tenant_id, user_id, updated_at DESC);
CREATE TABLE messages (
  id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, turn_id TEXT,
  role TEXT NOT NULL, content TEXT NOT NULL, attachments_json TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_msg_conv ON messages(conversation_id, created_at);
CREATE TABLE turns (
  id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, user_id TEXT NOT NULL,
  channel TEXT NOT NULL, status TEXT NOT NULL, idempotency_key TEXT NOT NULL,
  model_config_id TEXT, error TEXT, created_at TEXT NOT NULL,
  started_at TEXT, finished_at TEXT,
  UNIQUE(conversation_id, idempotency_key)
);
CREATE INDEX idx_turn_status ON turns(status, created_at);
CREATE TABLE turn_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  turn_id TEXT NOT NULL, seq INTEGER NOT NULL, type TEXT NOT NULL,
  payload_json TEXT NOT NULL, created_at TEXT NOT NULL,
  UNIQUE(turn_id, seq)
);
CREATE TABLE provider_configs (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, user_id TEXT NOT NULL,
  kind TEXT NOT NULL, label TEXT, base_url TEXT, models_json TEXT NOT NULL,
  api_key_encrypted TEXT, enabled INTEGER NOT NULL DEFAULT 1,
  limits_json TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE provider_usage (
  id INTEGER PRIMARY KEY AUTOINCREMENT, tenant_id TEXT NOT NULL, user_id TEXT NOT NULL,
  provider_config_id TEXT, model TEXT, turn_id TEXT,
  input_tokens INTEGER, output_tokens INTEGER, cost_usd REAL,
  created_at TEXT NOT NULL
);
CREATE TABLE tasks (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, user_id TEXT NOT NULL,
  title TEXT NOT NULL, details TEXT, status TEXT NOT NULL DEFAULT 'open',
  due_at TEXT, timezone TEXT, source TEXT, conversation_id TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE reminders (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, user_id TEXT NOT NULL,
  task_id TEXT, text TEXT NOT NULL, schedule TEXT NOT NULL, -- ISO/cron/rrule
  timezone TEXT NOT NULL, next_run_at TEXT, channel TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE notifications (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, user_id TEXT NOT NULL,
  channel TEXT NOT NULL, -- telegram/webpush
  payload_json TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0, next_attempt_at TEXT,
  delivered_at TEXT, error TEXT, created_at TEXT NOT NULL
);
CREATE TABLE voice_assets (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, user_id TEXT NOT NULL,
  conversation_id TEXT, turn_id TEXT, kind TEXT NOT NULL, -- input/output
  mime TEXT NOT NULL, path TEXT NOT NULL, duration_ms INTEGER,
  size_bytes INTEGER, expires_at TEXT, created_at TEXT NOT NULL
);
CREATE TABLE audit_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, tenant_id TEXT, user_id TEXT,
  action TEXT NOT NULL, target_type TEXT, target_id TEXT,
  meta_json TEXT, created_at TEXT NOT NULL
);
```

### 4.1. Совместимость с существующими данными
- `users.telegram_id` связывается с `config.ownerUserId` / `GRIHA_MINI_OWNER_IDS`; для self-hosted создаётся tenant `default` и owner при первом старте.
- Существующие `group-memory.sqlite`, `widgets.sqlite`, `telegram.sqlite` не переименовываются; при необходимости добавить `tenant_id` колонку отдельными миграциями позже.
- Conversation для Telegram-чата может ссылаться на `chat_id`; личный PWA-диалог — `chat_id=null`.
- В `turns`/`messages` не хранить API-ключи/сырые системные промпты с секретами.

## 5. Репозитории (`packages/secretary-data`)
```ts
export interface UserRepo { upsertTelegramUser(input: {telegramId: string; displayName?: string; tenantId?: string}): User; get(id: string): User | null; getByTelegramId(telegramId: string): User | null; }
export interface ConversationRepo { create(input: ...): Conversation; get(id: string): Conversation | null; listByUser(userId: string, limit?: number): Conversation[]; touch(id: string): void; }
export interface MessageRepo { append(input: ...): Message; listByConversation(conversationId: string, opts?: {limit?: number; before?: string}): Message[]; }
export interface TurnRepo { createWithIdempotency(...): {turn: Turn; created: boolean}; claimNext(workerId: string, leaseMs: number): Turn | null; markRunning/completed/failed; appendEvent(turnId, type, payload): TurnEvent; listEvents(turnId, afterSeq?: number): TurnEvent[]; }
export interface ProviderConfigRepo { list(userId: string): ProviderConfig[]; create(...): ProviderConfig; update(...): ProviderConfig; delete(...): boolean; }
export interface TaskRepo / ReminderRepo / NotificationRepo / VoiceAssetRepo / AuditRepo { ... }
```
- Все методы принимают `tenantId`/`userId` и проверяют принадлежность на уровне запроса (`WHERE tenant_id=? AND user_id=?`).
- `createWithIdempotency`: `INSERT ... ON CONFLICT(conversation_id, idempotency_key) DO NOTHING`, затем `SELECT` существующего → повторный POST не создаёт второй turn.

## 6. Миграции и транзакции
- `runSecretaryMigrations(db)` идемпотентно, `BEGIN IMMEDIATE`.
- Индексы под частые запросы: сообщения по `(conversation_id, created_at)`, turns по `status`, события по `(turn_id, seq)`, напоминания по `(status, next_run_at)`, уведомления по `(status, next_attempt_at)`.
- Retention: `voice_assets` чистятся по `expires_at`; `audit_events` - по политике (например, 180 дней).

## 7. Оптимизация
- WAL + `synchronous=NORMAL` (допустимо для чата), `busy_timeout=5000`, один writer-процесс на tenant (очередь сериализует turns).
- Prepared statements кэшировать в конструкторе репозитория.
- Не читать всю историю: `listByConversation(limit=30)` + summary; пагинация `before`.
- JSON-поля (`payload_json`, `models_json`) компактные; большие аудио/файлы — вне БД (файловая система/S3).
- Для Postgres: `jsonb`, партиционирование `messages`/`turn_events` по времени при росте.

## 8. Тестирование
- `packages/secretary-data/src/__tests__/migrations.test.ts`: пустая БД → все таблицы, повторный запуск безопасен.
- Репозитории на `:memory:`: CRUD, изоляция tenant/user, idempotency turn, конкурентный `claimNext` (два вызова не берут один turn).
- Интеграция `apps/api`: POST сообщение дважды с одним Idempotency-Key → один turn.
- Миграция существующего `/data`: открыть старый `telegram.sqlite`/`group-memory.sqlite` рядом и убедиться, что новые таблицы не конфликтуют.

## 9. Критерии приёмки
- [ ] Все таблицы созданы миграциями; повторный старт не падает.
- [ ] CRUD-репозитории покрыты тестами; tenant/user isolation проверена.
- [ ] Повторный POST с тем же idempotency key не создаёт дубликат.
- [ ] SQLite-файл не хранит секреты в открытом виде.
- [ ] Схема готова к Postgres-реализации без изменения вызывающего кода.

## 10. Риски
- Общий SQLite между `api` и `agent`: писать в turns только через репозиторий/короткие транзакции; `SQLITE_BUSY` обрабатывать retry.
- Рост истории: нужна суммаризация и retention с самого начала.
- Смешивание legacy `config.json` и новых таблиц: единый слой чтения, без прямых запросов к таблицам из routes.
