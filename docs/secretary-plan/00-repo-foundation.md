# 00. Фундамент репозитория и общие контракты

## 1. Цель
Подготовить структуру пакетов, фича-флаги, миграции и общие типы так, чтобы все последующие этапы (провайдеры, очередь, PWA, голос, секретарь) собирались без переделок.

## 2. Текущее состояние
- Monorepo: npm workspaces + Turborepo; `apps/*`, `packages/*`.
- Есть `@griha/config`, `@griha/shared-types`, `@griha/widgets`, `@griha/stt`, `@griha/observability`, `@griha/render-*`, `@griha/skills`, `@griha/report-data`.
- `apps/api` - Hono, `better-sqlite3`, routes `/api/mini/*`, `/api/widgets/*`.
- `apps/agent` - Telegram bot + agent runtime; `apps/agent/src/runtime/orchestration` уже содержит durable events/outbox/effect worker.
- `apps/mini-app` - vanilla TS SPA + shadcn-style CSS.

## 3. Целевая структура и ответственность

### 3.1. Новые пакеты
1. **`packages/secretary-core` (`@griha/secretary-core`)**
   - Доменные типы: `Tenant`, `User`, `Conversation`, `Message`, `Turn`, `TurnEvent`, `ProviderConfig`, `Task`, `Reminder`, `VoiceAsset`, `Notification`.
   - Общие Zod-схемы (HTTP) + TypeScript-типы; не зависит от Hono/pi/React.
   - Константы ролей/статусов/событий; функции валидации.
2. **`packages/secretary-data` (`@griha/secretary-data`)**
   - Интерфейсы репозиториев (`ConversationRepo`, `TurnRepo`, `ProviderConfigRepo`, `TaskRepo`, `NotificationRepo`, `UserRepo`, `VoiceAssetRepo`).
   - Реализация `SqliteSecretaryStore` на `better-sqlite3`; миграции `migrations/001_*.sql` + runner как в `apps/agent/src/runtime/storage/sqlite.ts`.
   - Заготовка `PostgresSecretaryStore` (интерфейс + `pg` позже, за фича-флагом).
3. **`packages/providers` (`@griha/providers`)**
   - См. [01-provider-gateway.md](./01-provider-gateway.md).
4. **`packages/tts` (`@griha/tts`)**
   - TTS boundary: `TtsProvider` + реализации OpenAI-compatible/локальный fallback.
5. **`apps/secretary`**
   - React + Vite PWA (см. [07-pwa-client.md](./07-pwa-client.md)).

### 3.2. Изменения в существующих приложениях
- `apps/api`:
  - новые `src/routes/app/*.ts`, `src/app/*.ts` (BFF-сервисы), `src/app/auth/*`;
  - `src/index.ts`: монтирование `/api/app` до generic `/api` middleware (как сделано для `/api/mini`);
  - `package.json`: `zod`, `web-push`, `@griha/secretary-core`, `@griha/secretary-data`, `@griha/providers`.
- `apps/agent`:
  - новый worker для PWA-туров: `src/services/app-turns/worker.ts` (v1 в процессе бота, v2 отдельный `apps/worker`);
  - использование `@griha/providers` через адаптер `apps/agent/src/runtime/providers/gateway-bridge.ts`;
  - новые инструменты/расширения только аддитивно.
- `apps/mini-app`: без ломающих изменений; опционально общие CSS-токены/компоненты вынести в `packages/ui-tokens` позже.

## 4. Зависимости и build
- `turbo.json`: новые tasks не нужны; `build`/`typecheck` уже рекурсивные. Убедиться, что `apps/secretary` имеет `build` и `typecheck`, а `packages/*` собираются до зависимых (`^build`).
- `npm install --package-lock-only` после новых зависимостей; новые пакеты без тяжёлых нативных зависимостей.
- TypeScript strict, `NodeNext` как в существующих пакетах; для PWA - отдельный `tsconfig` с DOM lib, `moduleResolution: "Bundler"`.

## 5. Фича-флаги и env
Новый модуль `apps/api/src/app/config.ts` (и зеркало в agent):
```ts
export interface SecretaryConfig {
  pwaEnabled: boolean;          // GRIHA_SECRETARY_PWA=1
  voiceEnabled: boolean;        // GRIHA_SECRETARY_VOICE=1
  providersEnabled: boolean;    // GRIHA_SECRETARY_PROVIDERS=1
  pushEnabled: boolean;         // GRIHA_SECRETARY_PUSH=1
  multitenant: boolean;         // GRIHA_SECRETARY_MULTITENANT=1
  appBaseUrl: string;           // GRIHA_APP_URL (https://host/app)
  masterKey: string;            // GRIHA_MASTER_KEY (base64 32 bytes) - обязателен для BYOK
  vapidPublicKey?: string;      // GRIHA_VAPID_PUBLIC_KEY
  vapidPrivateKey?: string;     // GRIHA_VAPID_PRIVATE_KEY
  vapidSubject?: string;        // mailto:...
}
```
- При `pwaEnabled=false` новые `/api/app/*` возвращают 404 (или 503), старые пути работают.
- Валидация env при старте: если `providersEnabled` и нет `masterKey` - fail-fast с понятной ошибкой.
- `GRIHA_TZ` (по умолчанию `Europe/Moscow`) - для задач/напоминаний.

## 6. Общие контракты (в `@griha/secretary-core`)
```ts
export type Channel = "telegram" | "pwa" | "voice" | "system";
export type Role = "owner" | "admin" | "member" | "viewer";
export interface Tenant { id: string; name?: string; createdAt: string; }
export interface User { id: string; tenantId: string; telegramId?: string; displayName?: string; role: Role; createdAt: string; }
export interface Conversation { id: string; tenantId: string; userId: string; channel: Channel; chatId?: string; title?: string; createdAt: string; updatedAt: string; }
export interface Message { id: string; conversationId: string; role: "user" | "assistant" | "system" | "tool"; content: string; attachments?: Array<{ id: string; kind: string; mime?: string }>; createdAt: string; }
export interface Turn { id: string; conversationId: string; userId: string; status: "queued"|"running"|"completed"|"failed"|"cancelled"; idempotencyKey: string; createdAt: string; startedAt?: string; finishedAt?: string; error?: string; }
export type TurnEventType = "turn.started"|"message.delta"|"tool.started"|"tool.finished"|"approval.required"|"message.completed"|"turn.failed"|"done";
export interface TurnEvent { id: number; turnId: string; seq: number; type: TurnEventType; payload: unknown; createdAt: string; }
```
- JSON API: `{ ok: true, ... }` / `{ ok: false, error: string, message?: string }` - как в `apps/api`.
- Время - ISO8601 UTC; id - UUID/`t_`/`m_` с префиксами для читаемости.

## 7. Шаги реализации
1. Создать `packages/secretary-core` с типами и Zod-схемами; добавить unit-тесты на сериализацию/валидацию.
2. Создать `packages/secretary-data` с миграциями `tenants`, `users`, `conversations`, `messages`, `turns`, `turn_events`, `provider_configs`, `tasks`, `reminders`, `notifications`, `voice_assets`; реализовать SQLite store + `:memory:` тесты.
3. Подключить пакеты в `apps/api` и `apps/agent`, добавить `config.ts` с env-валидацией.
4. Добавить в `apps/api/src/index.ts` монтирование `/api/app` (пока только `/health` или `/meta`), не перехватывая `/api/mini` и `/api/widgets`.
5. Добавить фича-флаги и smoke-тест: при выключенном флаге `/api/app/meta` → 404, при включённом → `{ok:true, name:"griha-secretary", version}`.
6. Обновить `docs/` и `.env.example`.

## 8. Оптимизация
- Пакеты не тянут лишние зависимости: `secretary-core` - только `zod`; `secretary-data` - только `better-sqlite3` и core.
- SQLite: WAL, `busy_timeout=5000`, prepared statements в репозиториях, индексы по `(tenant_id, user_id, updated_at)` и `(conversation_id, created_at)`.
- Не открывать новые соединения на каждый запрос: singleton store в процессе, закрытие по SIGTERM.
- Миграции идемпотентны, с таблицей `schema_migrations`; не блокируют чтение.

## 9. Тестирование
- Unit (`node:test`): схемы/валидация, миграции на `:memory:`, repo CRUD, идемпотентность.
- Integration: `createApp` с временным `GRISH_AI_HOME`; проверить, что старые `/api/mini/*`, `/api/widgets/*`, `/health` не сломаны.
- CI: `npm run typecheck && npm run lint && npm run build && npm test -w @griha/api && npm test -w @griha/agent`.

## 10. Критерии приёмки
- [ ] `packages/secretary-core`, `packages/secretary-data`, `packages/providers` собираются и типизируются.
- [ ] `/api/app/meta` работает за флагом; старые тесты зелёные.
- [ ] Все новые таблицы создаются миграциями на пустой БД и не ломают существующие SQLite-файлы.
- [ ] `GRIHA_MASTER_KEY` валидируется при старте (нет ключа → понятная ошибка, не падение на первом запросе).
- [ ] В логах нет секретов; конфиг документирован.

## 11. Риски/краевые случаи
- Два процесса (`api` и `agent`) пишут в один SQLite: нужны WAL + `busy_timeout` + короткие транзакции; тяжёлые операции - через очередь.
- Миграции в нескольких процессах: использовать `BEGIN IMMEDIATE` + `schema_migrations`; один процесс-мигратор (API) или advisory lock.
- В будущем Postgres: интерфейсы репозиториев не должны протекать SQLite-деталями (`rowid`, JSON1).
