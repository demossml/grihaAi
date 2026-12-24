# Пространства и комнаты: анализ бизнес-логики и план реализации

**Статус:** реализовано в рабочем дереве; см. `apps/api/src/routes/app/spaces.ts`, `apps/api/src/routes/app/rooms.ts`, `apps/api/src/app/room-access.ts`, `packages/secretary-data/src/store.ts` и PWA `apps/secretary/src/app.ts`.
**Репозиторий:** `/Users/dmitrijsuvalov/grihaAi`.
**База:** локальный `main` на `520a2ef` + незакоммиченные изменения по комнатам/веткам и observability. Ничего из локального рабочего дерева не откатывать.
**Технологии:** TypeScript, Node.js >=22, Hono, Zod, better-sqlite3 (`secretary.sqlite`), vanilla TypeScript PWA, Playwright, `tsx --test`.

> Термины продукта: **пространство**, **комната**, **ветка**, **участник**, **владелец комнаты**, **гость**. Внутренняя граница данных `tenant_id` остаётся технической границей существующей системы; она не является «пространством» и не показывается пользователю.

---

# Часть I. Анализ бизнес-логики

## 1. Что уже есть в локальном коде

### 1.1. Схема

`packages/secretary-data/src/store.ts`:

- `conversations`:
  - `id`, `tenant_id`, `user_id`, `channel`, `chat_id`, `title`;
  - `visibility` (`private` | `shared`);
  - `kind` (`personal` | `group`);
  - `room_key`, `room_icon`, `room_description`, `announcements_only`;
  - `ai_mode` (`always` | `mention_only` | `silent`);
  - `passive_context`, `proactive_reminders`, `token_budget_daily`;
  - `pinned`, `archived`, `created_by`, `created_at`, `updated_at`.
- `conversation_members`:
  - `conversation_id`, `tenant_id`, `user_id`, `role` (`owner` | `editor` | `viewer`), `created_at`.
- `messages`:
  - `id`, `conversation_id`, `turn_id`, `role`, `author_id`, `content`;
  - `reply_to_message_id`, `thread_root_id`, `attachments_json`, `ui_json`, `idempotency_key`, `created_at`.
- `conversation_events`: `seq` + `type` + `payload_json`, основа SSE.
- `invites`: общие приглашения, с полями `conversation_id` и `conversation_role`.
- `attachments`: файл привязан к `tenant_id` + `user_id`; привязки к сообщению/комнате нет.
- `notifications`: очередь уведомлений.
- `audit_events`: аудит с `prev_hash` / `row_hash`.
- `turns`: AI-ходы по `conversation_id`.

### 1.2. Серверная логика

`apps/api/src/routes/app/chat.ts`:

- `GET /api/app/chat` — вызывает `ensureDefaultRooms()` и возвращает `conversations.list(...)`;
- `POST /api/app/chat/rooms` — создаёт комнату с `room_key = custom-...`;
- `GET/POST /api/app/chat/:id/messages`;
- `GET /api/app/chat/:id/messages/:messageId/thread`;
- `GET/POST/PATCH/DELETE /api/app/chat/:id/members`;
- `GET/PATCH /api/app/chat/:id/settings`;
- `GET /api/app/chat/:id/events` — SSE;
- проверка доступа через `conversations.canAccess(...)` и `conversations.role(...)`.

`packages/secretary-data/src/store.ts`:

- `listConversations()` выбирает диалоги, где пользователь владелец, член `conversation_members` **или** у диалога есть `room_key`;
- `getConversationRole()` для `room_key`-комнат выдаёт роль по глобальной роли пользователя (`owner/admin` → owner, `viewer` → viewer, остальные → editor);
- `canAccessConversation()` для `room_key` разрешает доступ всем пользователям границы данных; для остальных — членство или `resource_grant`;
- `createConversation()` при `kind='group'` принудительно ставит `visibility='shared'`;
- `addConversationMember()` тоже принудительно ставит `visibility='shared'`;
- `appendMessage()` уже вычисляет `thread_root_id` по `reply_to_message_id`;
- `canAccessAttachment()` ищет вложение через `LIKE '%"id":"..."%'` по `messages.attachments_json` и членство в диалоге;
- `removeConversationMember()` защищает только `conversations.user_id`, а не последнего владельца комнаты.

### 1.3. PWA

`apps/secretary/src/app.ts`:

- экран `rooms` фильтрует `state.conversations` по `roomKey`;
- кнопка «Комнаты» ведёт в этот экран;
- чат работает через `/api/app/chat`;
- ветка открывается через `loadRoomThread()`;
- `roomThread` уже есть в состоянии.

## 2. Что в текущей реализации не соответствует целевой модели

1. **Нет пространств.** Комнаты живут непосредственно в границе данных и видны через `room_key`.
2. **Нет явного членства для комнат.** `room_key` даёт доступ всем пользователям границы данных.
3. **Нет ролей пространства.** Глобальная роль пользователя подменяет роль в пространстве и комнате.
4. **Групповая комната всегда `shared`.** Нельзя создать приватную комнату для группы.
5. **`visibility` и `announcementsOnly` — неполные модели.** Нужны `room_visibility` (`members|space`) и `posting_mode` (`all_members|owners_only`).
6. **Нет direct-комнат и личных комнат как управляемых сущностей.** Комната для одного человека не описана.
7. **Нет гостей.** Невозможно дать внешнему человеку доступ только к одной комнате.
8. **Нет нормальных invite-приглашений в комнату.** Общие `invites` не дают роль, срок, лимит использований и отзыв в рамках комнаты.
9. **Нет read state и notification mode по комнате.** Уведомления отправляются без учёта настроек и прочтения.
10. **Вложения не привязаны к комнате/сообщению.** Доступ строится на JSON-поиске и `resource_grant`; это небезопасно и не масштабируется.
11. **SSE проверяет доступ только при открытии потока.** После удаления участника события могут продолжать идти.
12. **`resource_grant` может обходить членство в комнате.** Для комнат это недопустимо.
13. **Нет защиты последнего владельца комнаты и передачи владения.** `conversations.user_id` — не действующая модель owner.
14. **Нет явного AI-контекста ветки.** `turns` не хранит `thread_root_id`, поэтому ответ Гриши в ветке может строиться без её границ.
15. **`room_key` уникален на всю границу данных**, что мешает одинаковым базовым комнатам в разных пространствах.

## 3. Итоговое решение

Строим не новую систему сообщений, а **расширение существующей**:

```text
Существующая граница данных (tenant_id)
  └── spaces
        ├── space_members
        └── conversations (kind='group' = room)
              ├── room_type: group | direct
              ├── conversation_members (owner | editor | viewer)
              ├── room_user_state (notification_mode, last_read_seq)
              ├── messages (reply_to_message_id, thread_root_id, author_type)
              ├── message_mentions
              ├── attachments (conversation_id, message_id, status)
              ├── conversation_events (SSE)
              └── room_invites

personal-чат с Гришей:
  conversations (kind='personal') — отдельный продуктовый сценарий
```

Фиксированные решения:

- **Пространство** — верхний продуктовый уровень. У пользователя может быть несколько пространств.
- **Комната** всегда принадлежит одному пространству.
- **`kind='personal'`** остаётся личным диалогом с Гришей; в комнаты не входит.
- **`kind='group'`** — комната; `room_type` — `group` или `direct`.
- **`visibility=members`** — доступ только по `conversation_members`.
- **`visibility=space`** — доступ всем не-гостям пространства через эффективную роль; гость — только по явной записи в `conversation_members`.
- **Роли комнаты:** `owner`, `editor`, `viewer`. `owner` = владелец комнаты; в коде не вводить отдельное значение `room_owner`.
- **Несколько владельцев комнаты разрешены.** Последнего владельца удалить нельзя.
- **`created_by` — история, не право.** Право определяется `conversation_members.role='owner'` или `conversations.user_id` только для personal.
- **Direct:** ровно два участника с ролью `editor`; третьего добавить нельзя; уникальность активной пары через `direct_key`.
- **Solo-комната:** `group` с одним участником.
- **Гость** получает `space_members.role='guest'` и только явные `conversation_members`.
- **Гриша** — сервисный актор, не занимает `conversation_members`; режимы `off | mention_only | always`; в БД сохраняется совместимый `ai_mode` (`silent | mention_only | always`).
- **`resource_grant` не даёт доступ к комнатам.** Для комнат источник истины — `space_members` + `conversation_members`.
- **Старый `/api/app/chat` сохраняется** для личного чата и совместимости; новые комнаты и пространства получают `/api/app/spaces`, `/api/app/rooms`, `/api/app/room-invites`.
- **Ничего не удаляем физически:** комнаты архивируются (`archived_at`), сообщения помечаются `deleted_at`, вложения чистятся только по правилам истечения.

---

# Часть II. Модель данных

## 4. Новые таблицы

### 4.1. `spaces`

```sql
CREATE TABLE IF NOT EXISTS spaces (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'other',      -- business | family | personal | other
  icon TEXT,
  created_by TEXT NOT NULL,
  settings_json TEXT NOT NULL DEFAULT '{}', -- SpaceSettings
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  archived_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_spaces_tenant ON spaces(tenant_id, archived_at, updated_at DESC);
```

### 4.2. `space_members`

```sql
CREATE TABLE IF NOT EXISTS space_members (
  space_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'member', -- space_owner | space_admin | member | viewer | guest
  added_by TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (space_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_space_members_user ON space_members(tenant_id, user_id);
CREATE INDEX IF NOT EXISTS idx_space_members_space ON space_members(space_id, role);
```

### 4.3. `room_user_state`

Хранит настройки и прочтение отдельно от членства — чтобы пользователь с доступом через `visibility=space` тоже мог читать/мьютить комнату, не создавая лишнюю запись `conversation_members`.

```sql
CREATE TABLE IF NOT EXISTS room_user_state (
  room_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  notification_mode TEXT NOT NULL DEFAULT 'all', -- all | mentions | muted
  last_read_seq INTEGER NOT NULL DEFAULT 0,       -- последний просмотренный seq conversation_events
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (room_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_room_user_state_user ON room_user_state(tenant_id, user_id);
```

### 4.4. `room_invites`

```sql
CREATE TABLE IF NOT EXISTS room_invites (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  room_id TEXT NOT NULL,
  role TEXT NOT NULL,                 -- editor | viewer
  token_hash TEXT NOT NULL UNIQUE,
  created_by TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  max_uses INTEGER NOT NULL DEFAULT 1,
  used_count INTEGER NOT NULL DEFAULT 0,
  revoked_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_room_invites_room ON room_invites(room_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_room_invites_tenant ON room_invites(tenant_id, created_at DESC);
```

### 4.5. `message_mentions`

Структурированные упоминания; не парсим display name по тексту.

```sql
CREATE TABLE IF NOT EXISTS message_mentions (
  message_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (message_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_message_mentions_user ON message_mentions(conversation_id, user_id);
```

## 5. Расширение существующих таблиц

### 5.1. `conversations`

```sql
ALTER TABLE conversations ADD COLUMN space_id TEXT;
ALTER TABLE conversations ADD COLUMN room_type TEXT NOT NULL DEFAULT 'group';
ALTER TABLE conversations ADD COLUMN room_visibility TEXT NOT NULL DEFAULT 'members';
ALTER TABLE conversations ADD COLUMN posting_mode TEXT NOT NULL DEFAULT 'all_members';
ALTER TABLE conversations ADD COLUMN archived_at TEXT;
ALTER TABLE conversations ADD COLUMN direct_key TEXT;
ALTER TABLE conversations ADD COLUMN updated_by TEXT;
```

Правила:

- `kind='personal'` — личный чат; `room_type`, `room_visibility`, `posting_mode` не используются.
- `kind='group'` — комната; `space_id` обязателен после миграции.
- `room_visibility` — авторитетное поле для комнат; старое `visibility` остаётся для совместимости personal/legacy.
- `posting_mode` — авторитетное поле; старое `announcements_only` остаётся для совместимости.
- `room_key` — только для идемпотентного создания шаблонных комнат; уникальность по пространству:
  ```sql
  DROP INDEX IF EXISTS idx_conversations_room_key;
  CREATE UNIQUE INDEX IF NOT EXISTS idx_conversations_space_room_key
    ON conversations(tenant_id, space_id, room_key)
    WHERE room_key IS NOT NULL;
  ```
- `direct_key` — нормализованная пара пользователей, например `min(userA,userB)+":"+max(...)`:
  ```sql
  CREATE UNIQUE INDEX IF NOT EXISTS idx_conversations_active_direct
    ON conversations(tenant_id, space_id, direct_key)
    WHERE kind = 'group' AND room_type = 'direct' AND archived_at IS NULL;
  ```
- `space_id` индекс:
  ```sql
  CREATE INDEX IF NOT EXISTS idx_conversations_space ON conversations(tenant_id, space_id, kind, archived_at, updated_at DESC);
  ```

### 5.2. `conversation_members`

```sql
ALTER TABLE conversation_members ADD COLUMN added_by TEXT;
```

- Роль — существующие значения `owner | editor | viewer`.
- `notification_mode` и `last_read_seq` сюда **не добавлять**, они в `room_user_state`.
- Для комнат `conversation_members` — явное членство. Для `visibility=space` участник пространства без строки получает эффективную роль, но не становится формальным участником.

### 5.3. `messages`

```sql
ALTER TABLE messages ADD COLUMN thread_root_id TEXT;
ALTER TABLE messages ADD COLUMN author_type TEXT NOT NULL DEFAULT 'user';
ALTER TABLE messages ADD COLUMN deleted_at TEXT;
ALTER TABLE messages ADD COLUMN deleted_by TEXT;
CREATE INDEX IF NOT EXISTS idx_messages_thread_root ON messages(thread_root_id, created_at);
```

`author_type`: `user | assistant | system | tool | telegram`. Backfill из `role`:

- `role='assistant'` → `assistant`;
- `role='system'` → `system`;
- `role='tool'` → `tool`;
- иначе `user`.

### 5.4. `turns`

```sql
ALTER TABLE turns ADD COLUMN thread_root_id TEXT;
CREATE INDEX IF NOT EXISTS idx_turns_thread_root ON turns(thread_root_id);
```

Нужно для того, чтобы AI-ход в ветке знал границы ветки.

### 5.5. `attachments`

```sql
ALTER TABLE attachments ADD COLUMN conversation_id TEXT;
ALTER TABLE attachments ADD COLUMN message_id TEXT;
ALTER TABLE attachments ADD COLUMN status TEXT NOT NULL DEFAULT 'pending'; -- pending | attached
CREATE INDEX IF NOT EXISTS idx_attachments_conversation ON attachments(tenant_id, conversation_id, message_id);
```

- `pending` — файл загружен, но ещё не привязан к сообщению.
- `attached` — файл привязан к сообщению комнаты.
- Для legacy-вложений `conversation_id`/`message_id` могут быть `NULL`; они сохраняют старое поведение (загрузивший или grant), но новые комнатные вложения работают только по комнате.

### 5.6. `notifications`

Схема не обязана меняться. В `payload.data` фиксируем структуру:

```ts
interface RoomNotificationData {
  spaceId: string;
  roomId: string;
  messageId: string;
  threadRootId?: string;
  authorId?: string;
  mention?: boolean;
}
```

## 6. Миграция существующих данных

Миграция выполняется в `SecretaryStore` после `ensureColumn`, в транзакции, с маркером `schema_meta['migration.rooms_spaces_v1']`.

Порядок:

1. Создать новые таблицы и колонки.
2. Для каждой существующей границы данных (`tenant_id`) создать одно начальное пространство:
   - `name = 'Основное'`;
   - `kind = 'business'`;
   - `created_by` — владелец (`users.role='owner'`) или первый пользователь;
   - детерминированный `id`, например `sp_${tenantId}` или `shortId("sp")` + карта в `schema_meta`; при повторном запуске не создавать дубль.
3. Добавить всех существующих пользователей в `space_members`:
   - `owner` → `space_owner`;
   - `admin` → `space_admin`;
   - `employee` / `member` → `member`;
   - `viewer` → `viewer`.
4. Для всех `conversations`:
   - если `kind='personal'` — оставить personal; `space_id` можно заполнить начальным пространством, но комнатный доступ не применяется;
   - если `kind='group'` — это комната:
     - `space_id = defaultSpaceId`;
     - `room_type='group'`;
     - `room_visibility = CASE WHEN visibility='shared' THEN 'space' ELSE 'members' END`;
     - `posting_mode = CASE WHEN announcements_only=1 THEN 'owners_only' ELSE 'all_members' END`;
     - `archived_at` заполнить, если `archived=1`;
     - `created_by = COALESCE(created_by, user_id)`.
5. Для каждой групповой комнаты гарантировать владельца:
   - если нет `conversation_members` с `role='owner'`, добавить `user_id`/`created_by` как `owner`;
   - существующие роли нормализовать (`owner|editor|viewer`).
6. Для старых комнат с `room_key` (базовые комнаты, ранее видимые всем):
   - `room_visibility='space'` (чтобы не потерять доступ сотрудников);
   - владелец — `created_by`/`user_id`;
   - не создавать `conversation_members` всем сотрудникам: доступ будет через `space_members`.
7. Пересчитать уникальные индексы: удалить старый `idx_conversations_room_key`, создать новый по пространству.
8. Заполнить `messages.author_type` из `role`.
9. Восстановить `thread_root_id` для старых ответов:
   - для каждого сообщения с `reply_to_message_id` и пустым `thread_root_id` подняться по цепочке `reply_to_message_id` в пределах той же комнаты;
   - при цикле/отсутствии родителя оставить `NULL` и записать предупреждение в аудит миграции;
   - корень ветки — сообщение без `reply_to_message_id`.
10. Существующие `attachments` не привязывать автоматически: оставить `conversation_id=NULL`, `message_id=NULL`, `status='pending'`; доступ по старому правилу. Новые комнатные вложения привязываются при публикации.
11. Заполнить `room_user_state` только при необходимости (для существующих members можно не создавать; default читается как `all`, `last_read_seq=0`).
12. Проверить:
    - количество spaces/space_members/conversations совпадает с ожидаемым;
    - нет group-комнат без `space_id`;
    - нет group-комнат без owner;
    - все `messages` с `reply_to_message_id` либо имеют `thread_root_id`, либо помечены как битые.
13. Записать `schema_meta['migration.rooms_spaces_v1'] = 'done'`.

Миграция должна быть идемпотентной: повторный запуск не создаёт дублей и не перезаписывает уже заполненные поля. Перед выкаткой делать резервную копию `secretary.sqlite`.

---

# Часть III. Типы и функции

## 7. Типы в `packages/secretary-core/src/index.ts`

```ts
export type SpaceKind = "business" | "family" | "personal" | "other";
export type SpaceRole = "space_owner" | "space_admin" | "member" | "viewer" | "guest";

export interface SpaceSettings {
  adminSeesAll: boolean;          // default false; true only явной настройкой
}

export interface Space {
  id: string;
  tenantId: string;
  name: string;
  kind: SpaceKind;
  icon?: string;
  createdBy: string;
  settings: SpaceSettings;
  createdAt: string;
  updatedAt: string;
  archivedAt?: string;
}

export interface SpaceMember {
  spaceId: string;
  tenantId: string;
  userId: string;
  role: SpaceRole;
  addedBy?: string;
  displayName?: string;
  createdAt: string;
}

export type RoomType = "group" | "direct";
export type RoomVisibility = "members" | "space";
export type RoomPostingMode = "all_members" | "owners_only";
export type RoomAiMode = "off" | "mention_only" | "always";
export type RoomMemberRole = "owner" | "editor" | "viewer";
export type RoomNotificationMode = "all" | "mentions" | "muted";
export type MessageAuthorType = "user" | "assistant" | "system" | "tool" | "telegram";

export interface Room {
  id: string;                 // = conversations.id
  tenantId: string;
  spaceId: string;
  type: RoomType;
  visibility: RoomVisibility;
  title: string;
  icon?: string;
  description?: string;
  postingMode: RoomPostingMode;
  aiMode: RoomAiMode;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  archivedAt?: string;
}

export interface RoomSummary extends Room {
  role: RoomMemberRole | null;
  unreadCount: number;
  lastReadSeq: number;
  lastMessage?: {
    id: string;
    authorId?: string;
    authorType: MessageAuthorType;
    preview: string;
    createdAt: string;
  };
}

export interface RoomMember {
  roomId: string;
  tenantId: string;
  userId: string;
  role: RoomMemberRole;
  addedBy?: string;
  displayName?: string;
  telegramId?: string;
  createdAt: string;
}

export interface RoomUserState {
  roomId: string;
  tenantId: string;
  userId: string;
  notificationMode: RoomNotificationMode;
  lastReadSeq: number;
  updatedAt: string;
}

export interface RoomInvite {
  id: string;
  tenantId: string;
  spaceId: string;
  roomId: string;
  role: "editor" | "viewer";
  createdBy: string;
  expiresAt: string;
  maxUses: number;
  usedCount: number;
  revokedAt?: string;
  createdAt: string;
}

export interface RoomInviteCreated {
  invite: RoomInvite;
  token: string;              // возвращается один раз; в БД только hash
  url: string;                // /app/?invite=<token>
}

export interface RoomMessage extends Message {
  authorType: MessageAuthorType;
  threadRootId?: string;
  replyCount?: number;
  deletedAt?: string;
  mentionedUserIds?: string[];
}

export interface RoomAccess {
  user: User;
  space: Space;
  room: Room;
  spaceRole: SpaceRole;
  roomRole: RoomMemberRole | null; // эффективная роль
  explicitRoomRole: RoomMemberRole | null;
  canRead: boolean;
  canPostRoot: boolean;
  canReply: boolean;
  canManageMembers: boolean;
  canManageRoom: boolean;
}
```

Совместимые расширения существующих типов:

```ts
export interface Conversation {
  // ...существующие поля...
  spaceId?: string;
  roomType?: RoomType;
  roomVisibility?: RoomVisibility;
  postingMode?: RoomPostingMode;
  archivedAt?: string;
  directKey?: string;
  updatedBy?: string;
}

export interface Message {
  // ...существующие поля...
  authorType?: MessageAuthorType;
  threadRootId?: string;      // уже есть в локальной реализации
  replyCount?: number;
  deletedAt?: string;
}

export interface Turn {
  // ...существующие поля...
  threadRootId?: string;
}

export interface AttachmentRecord {
  // ...существующие поля...
  conversationId?: string;
  messageId?: string;
  status?: "pending" | "attached";
}
```

## 8. Модуль доступа `apps/api/src/app/room-access.ts`

### 8.1. Функции и контракты

```ts
export type SpaceAction = "read" | "create_room" | "manage";
export type RoomAction =
  | "read"
  | "post_root"
  | "reply"
  | "manage_members"
  | "manage_room"
  | "read_attachment";

export function getSpaceMembership(
  store: SecretaryStore,
  user: User,
  spaceId: string,
): SpaceMember | null;

export function assertSpaceAccess(
  store: SecretaryStore,
  user: User,
  spaceId: string,
  action: SpaceAction,
): SpaceMember;
```

Поведение `assertSpaceAccess`:

- пространство не найдено, чужая граница данных, пользователь не участник → `AppError(404, "space_not_found")`;
- `action="read"`: любой участник пространства, включая `guest` (нужно для имени/навигации; список комнат гостю всё равно фильтруется);
- `action="create_room"`: `space_owner | space_admin | member`; `viewer | guest` → `403 "space_room_create_forbidden"`;
- `action="manage"`: `space_owner | space_admin`; иначе `403 "space_manage_forbidden"`.

```ts
export function getRoomAccess(
  store: SecretaryStore,
  user: User,
  roomId: string,
): RoomAccess | null;

export function assertRoomAccess(
  store: SecretaryStore,
  user: User,
  roomId: string,
  action: RoomAction,
): RoomAccess;
```

Поведение `getRoomAccess`:

1. Найти `conversation`; если нет, `tenantId` не совпадает, `kind !== "group"` или `space_id` пуст → `null`.
2. Найти `space_members` для пользователя; если нет → `null`.
3. `explicitRoomRole` = `conversation_members.role` или `null`.
4. Эффективная роль:
   - если `explicitRoomRole` есть → она;
   - иначе если `room_visibility === "space"`:
     - `space_owner | space_admin` → `owner`;
     - `member` → `editor`;
     - `viewer` → `viewer`;
     - `guest` → `null` (гость не получает доступ к space-комнате автоматически);
   - иначе (`members`) → `null`.
5. Если `space.settings.adminSeesAll === true` и `spaceRole` in `space_owner|space_admin` → `owner` (явная настройка, по умолчанию выключена).
6. `canRead = effectiveRole !== null`.
7. Если `room.archivedAt`:
   - `canPostRoot=false`, `canReply=false`, `canManageMembers=false`; `canManageRoom` разрешён owner только для unarchive? Для `PATCH` архивированной комнаты — отдельное правило: `manage_room` у owner разрешён, запись — `409 room_archived`.
8. `canPostRoot = !archived && (role === "owner" || (role === "editor" && room.postingMode === "all_members"))`.
9. `canReply = !archived && (role === "owner" || role === "editor")`.
10. `canManageMembers = role === "owner"`.
11. `canManageRoom = role === "owner"`.

Поведение `assertRoomAccess`:

- `getRoomAccess` null → `AppError(404, "room_not_found")`;
- `action` не разрешён → `AppError(403, <код>)`;
- `action` запись при архиве → `AppError(409, "room_archived")`.

Коды:

| Условие | Код |
|---|---|
| нет пространства/комнаты/доступа | `404 room_not_found` / `404 space_not_found` |
| гость пытается создать комнату | `403 space_room_create_forbidden` |
| viewer пишет/отвечает | `403 conversation_read_only` |
| editor пишет root в `owners_only` | `403 room_owners_only` |
| нет прав управлять | `403 room_manage_forbidden` / `space_manage_forbidden` |
| архивная запись | `409 room_archived` |
| последний владелец | `409 last_room_owner` |
| direct третий участник | `409 direct_member_limit` |
| invite истёк/отозван/использован | `410 room_invite_invalid` |
| пользователь не в пространстве при прямом добавлении | `400 user_not_in_space` |

### 8.2. Проверка attachment

```ts
export function assertRoomAttachmentRead(
  store: SecretaryStore,
  user: User,
  attachmentId: string,
): AttachmentRecord;
```

Правила:

- если `attachment.conversationId` заполнен — `assertRoomAccess(..., "read")` для этой комнаты;
- если `attachment.messageId` заполнен — сообщение должно принадлежать этому conversation;
- если вложение ещё `pending` — читать может только загрузивший;
- для legacy-вложений (`conversationId=null`) — старое поведение (uploader или file grant), но `chat` grant к комнатам не применяется.

## 9. Функции `SecretaryStore`

### 9.1. Пространства

```ts
createSpace(input: {
  tenantId: string;
  ownerUserId: string;
  name: string;
  kind: SpaceKind;
  icon?: string;
  withDefaultRooms?: boolean;
}): Space
```

- создаёт `spaces`, `space_members(owner)`, аудит `space.created`;
- если `withDefaultRooms` — вызывает `createDefaultRoomsForSpace(spaceId, ownerUserId, "business")`;
- имя обрезается/валидируется до 80 символов; `kind` по умолчанию `other`.

```ts
getSpace(id: string, tenantId: string): Space | null
getSpaceMembership(spaceId: string, userId: string): SpaceMember | null
listSpacesForUser(tenantId: string, userId: string): Array<Space & { role: SpaceRole; roomCount: number; unreadCount: number }>
updateSpace(id: string, tenantId: string, patch: {
  name?: string; icon?: string; settings?: Partial<SpaceSettings>;
}): Space | null
archiveSpace(id: string, tenantId: string, actorId: string): Space | null
```

`listSpacesForUser` возвращает только `space_members` пользователя; `roomCount` — комнаты, доступные пользователю через эту функцию; `unreadCount` — сумма непрочитанных по `room_user_state`.

```ts
listSpaceMembers(spaceId: string): SpaceMember[]
addSpaceMember(input: {
  spaceId: string; tenantId: string; userId: string; role: SpaceRole; addedBy: string;
}): SpaceMember
updateSpaceMemberRole(input: {
  spaceId: string; tenantId: string; userId: string; role: SpaceRole;
}): SpaceMember | null
removeSpaceMember(input: {
  spaceId: string; tenantId: string; actorId: string; userId: string;
}): { ok: boolean; reason?: "last_owner" | "owns_rooms" | "not_found" }
```

Правила `removeSpaceMember`:

- нельзя удалить последнего `space_owner` → `reason="last_owner"`;
- если пользователь является `room_owner` в комнатах пространства, где есть другие участники, и не передан владелец → `reason="owns_rooms"`; API возвращает `409` со списком комнат;
- для комнат, где пользователь единственный, владелец может быть переназначен или комната архивируется;
- при удалении из пространства пользователь теряет эффективный доступ к `space`-комнатам; его `conversation_members` строки в приватных комнатах также удалить (или оставить? Решение: удалить все room memberships в этом пространстве и записать аудит; сообщения остаются).

### 9.2. Комнаты

```ts
createRoom(input: {
  tenantId: string;
  spaceId: string;
  creatorId: string;
  title: string;
  icon?: string;
  description?: string;
  type?: "group" | "direct";
  visibility?: RoomVisibility;
  postingMode?: RoomPostingMode;
  aiMode?: RoomAiMode;
  memberIds?: string[];
}): Room
```

Поведение:

- создаёт `conversations(kind='group', space_id, room_type, room_visibility, posting_mode, ai_mode...)`;
- `visibility` по умолчанию `members`; `postingMode` по умолчанию `all_members`; `aiMode` по умолчанию `mention_only`;
- creator → `conversation_members(role='owner')`;
- `memberIds` — только пользователи с `space_members`; для `direct` `memberIds` не используется;
- `room_key` для custom не нужен; для шаблонов — `room_key` из шаблона;
- `visibility='space'` не создаёт member-строк всем участникам; они получают эффективную роль.

```ts
createDefaultRoomsForSpace(input: {
  tenantId: string;
  spaceId: string;
  creatorId: string;
  template: "business" | "family" | "personal";
}): Room[]
```

Шаблон `business`:

| `roomKey` | icon | title | visibility | postingMode |
|---|---|---|---|---|
| `general` | 📢 | Общая комната | `space` | `owners_only` |
| `barista` | ☕ | Бариста | `space` | `all_members` |
| `supplies` | 📦 | Поставки и закупки | `space` | `all_members` |
| `equipment` | 🔧 | Оборудование | `space` | `all_members` |
| `ideas` | 💡 | Идеи и предложения | `space` | `all_members` |

Идемпотентно по `(tenant_id, space_id, room_key)`. **Не вызывать на `GET /chat`.** Только при `createSpace({withDefaultRooms:true})` или явном `POST /spaces/:id/room-templates`.

```ts
getRoom(id: string, tenantId: string): Room | null
listRoomsForUser(input: {
  tenantId: string;
  spaceId: string;
  userId: string;
  includeArchived?: boolean;
}): RoomSummary[]
updateRoom(id: string, tenantId: string, patch: {
  title?: string;
  icon?: string;
  description?: string;
  visibility?: RoomVisibility;
  postingMode?: RoomPostingMode;
  aiMode?: RoomAiMode;
}): Room | null
archiveRoom(id: string, tenantId: string, actorId: string): Room | null
```

`listRoomsForUser`:

- `kind='group'` и `space_id=spaceId`;
- пользователь должен быть участником пространства;
- если `explicitRoomRole` есть → включить;
- иначе если `room_visibility='space'` и `spaceRole` в `space_owner|space_admin|member|viewer` → включить;
- если `spaceRole='guest'` → только явные `conversation_members`;
- `archived` исключать, если `includeArchived` не true;
- вычислять `role`, `unreadCount`, `lastReadSeq`, `lastMessage`.

```ts
getRoomMember(roomId: string, userId: string): RoomMember | null
listRoomMembers(roomId: string): RoomMember[]
addRoomMember(input: {
  roomId: string; tenantId: string; userId: string; role: RoomMemberRole; addedBy: string;
}): RoomMember
updateRoomMemberRole(input: {
  roomId: string; tenantId: string; userId: string; role: RoomMemberRole;
}): RoomMember | null
removeRoomMember(input: {
  roomId: string; tenantId: string; actorId: string; userId: string;
}): { ok: boolean; reason?: "last_owner" | "direct_member" | "not_found" }
leaveRoom(input: { roomId: string; tenantId: string; userId: string }): {
  ok: boolean;
  archived?: boolean;
  reason?: "last_owner" | "not_found";
}
```

Правила:

- `addRoomMember`:
  - для `direct` → `409 direct_member_limit`;
  - пользователь должен иметь `space_members`; если нет — `400 user_not_in_space` (внешний человек только через invite);
  - нельзя добавить `guest` в `space`-комнату без явного room member? Можно: явный member гость получает доступ;
  - если уже есть — обновить роль (идемпотентно), вернуть.
- `updateRoomMemberRole`:
  - `direct` → `409`;
  - понижение последнего `owner` → `null`/API `409 last_room_owner`;
  - повышение до `owner` разрешено owner.
- `removeRoomMember`:
  - `direct` → `409 direct_member` (только leave);
  - последний `owner` → `last_owner`;
  - после удаления: удалить `room_user_state`? оставить для истории? Решение: удалить state, чтобы при повторном добавлении настройки не наследовались; `conversation_members` удалить; записать аудит; событие `room.member.removed`.
- `leaveRoom`:
  - последний owner → `last_owner`;
  - direct: удалить membership; если осталось <2 активных → архивировать комнату (`archived_at=now`); вернуть `archived:true`;
  - обычная: удалить membership; если участников 0 → архивировать.

```ts
findOrCreateDirectRoom(input: {
  tenantId: string;
  spaceId: string;
  creatorId: string;
  targetUserId: string;
}): { room: Room; created: boolean }
```

- `creatorId !== targetUserId` иначе `400 direct_self`;
- оба пользователя должны быть участниками пространства (не `guest`? Гость может быть в direct по invite, но direct создаётся участником пространства; внешний — через invite. Решение: direct create только для non-guest участников);
- `direct_key`: `sorted([creatorId,targetUserId]).join(":")`;
- искать активную `room_type='direct'` с тем же `direct_key` в пространстве;
- если найдена — вернуть `created:false`;
- иначе создать комнату `type='direct'`, `visibility='members'`, `posting_mode='all_members'`, `ai_mode='mention_only'`; добавить двух участников `editor`; `created:true`;
- unique-индекс защищает гонку; при `SQLITE_CONSTRAINT` повторить поиск.

### 9.3. Состояние пользователя в комнате

```ts
getRoomUserState(roomId: string, tenantId: string, userId: string): RoomUserState
upsertRoomUserState(input: {
  roomId: string; tenantId: string; userId: string;
  notificationMode?: RoomNotificationMode;
  lastReadSeq?: number;
}): RoomUserState
markRoomRead(input: { roomId: string; tenantId: string; userId: string; seq?: number }): RoomUserState
countUnreadRoomEvents(roomId: string, lastReadSeq: number): number
```

- `getRoomUserState` при отсутствии возвращает виртуальное состояние `{ notificationMode:"all", lastReadSeq:0 }` без записи в БД.
- `markRoomRead` без `seq` ставит `latestConversationEventSeq(roomId)`; с `seq` — `MAX(current, seq)`.
- `countUnreadRoomEvents`: `SELECT COUNT(*) FROM conversation_events WHERE conversation_id=? AND seq > ? AND type='message.created'`.
- При `appendMessage` от пользователя обновлять его `lastReadSeq` до нового `event.seq` (свои сообщения не считаются непрочитанными).

### 9.4. Приглашения

```ts
createRoomInvite(input: {
  tenantId: string;
  spaceId: string;
  roomId: string;
  createdBy: string;
  role: "editor" | "viewer";
  ttlMs?: number;       // default 7 days
  maxUses?: number;     // default 1
}): RoomInviteCreated

getRoomInviteByTokenHash(tokenHash: string): RoomInvite | null
listRoomInvites(roomId: string): RoomInvite[]
revokeRoomInvite(input: { roomId: string; inviteId: string; actorId: string }): boolean
redeemRoomInvite(input: {
  token: string;
  userId: string;
  tenantId: string;
}): {
  room: Room;
  alreadyMember: boolean;
  spaceMembershipCreated: boolean;
}
```

Поведение `createRoomInvite`:

- только `room_owner` (проверка в роуте через `assertRoomAccess`);
- `token = randomBytes(24).toString("base64url")`, в БД `hash(token)`;
- `maxUses` >=1; `ttlMs` default 7 суток; `expiresAt` ISO;
- возвращает `url` `/app/?invite=<token>`.

Поведение `redeemRoomInvite` (транзакция):

1. Найти по `token_hash`; если нет/expired/revoked/`usedCount >= maxUses` → `410 room_invite_invalid`.
2. Найти room/space; проверить tenant.
3. Если пользователь уже `conversation_members` в комнате → вернуть `alreadyMember:true`, не увеличивать `usedCount`.
4. Если пользователь не в `space_members` → добавить `guest`, `addedBy=invite.createdBy`, `spaceMembershipCreated=true`.
5. Добавить `conversation_members` с ролью invite; `addedBy=invite.createdBy`.
6. `usedCount++`.
7. Аудит `room.invite.redeem`; событие `room.member.added`.
8. Вернуть room.

### 9.5. Сообщения и ветки

```ts
appendMessage(input: {
  conversationId: string;
  turnId?: string;
  role: "user" | "assistant" | "system" | "tool";
  authorType?: MessageAuthorType;
  kind?: "text" | "reminder" | "system";
  authorId?: string;
  content: string;
  addressedToAi?: boolean;
  replyToMessageId?: string;
  threadRootId?: string;        // только для внутреннего использования; не из клиента
  attachments?: Message["attachments"];
  ui?: unknown;
  mentionedUserIds?: string[];
  idempotencyKey?: string;
}): RoomMessage
```

Правила:

- если `replyToMessageId` задан — родитель обязан существовать и быть в том же `conversationId`, иначе `404 reply_message_not_found` (в API до вызова store);
- `threadRootId` вычисляется только сервером:
  - родитель без `thread_root_id` → новый корень = `parent.id`;
  - родитель с `thread_root_id` → тот же корень;
  - клиентский `threadRootId` игнорируется;
- `author_type` по умолчанию:
  - `role='user'` → `user`;
  - `role='assistant'` → `assistant`;
  - `role='system'` → `system`;
  - `role='tool'` → `tool`.
- `mentionedUserIds`: сохранить в `message_mentions` (валидировать в API по участникам комнаты);
- событие `message.created` с payload:
  ```ts
  { messageId, role, authorType, authorId?, content, replyToMessageId?, threadRootId?, mentionedUserIds? }
  ```
- для сообщения пользователя обновить `room_user_state` автора `lastReadSeq` до `event.seq`.

```ts
listRoomMessages(input: {
  roomId: string;
  limit?: number;   // default 50, max 200
  before?: string;
  rootOnly?: boolean; // default true для комнат
}): RoomMessage[]

listThreadReplies(rootMessageId: string, limit?: number): RoomMessage[]
countThreadReplies(rootMessageId: string): number
getMessage(id: string): RoomMessage | null
softDeleteMessage(input: {
  messageId: string; tenantId: string; actorId: string; reason?: string;
}): RoomMessage | null
```

`softDeleteMessage`:

- ставит `deleted_at`, `deleted_by`; контент оставить? Для приватности: заменить `content = ''`, `attachments_json = NULL`? Решение: при soft delete сохранить запись для истории ветки, но API возвращает `content=""`, `attachments=[]`, `deletedAt`; аудит `message.deleted`; событие `room.message.deleted`.
- Удалять сообщение может `owner` (любое) или `editor` (своё, если `message.authorId===user.id`); `viewer` не может.

`listRoomMessages`:

- `rootOnly` default true для `/rooms/:id/messages`;
- для корней добавить `replyCount = countThreadReplies(id)` (батч-запрос);
- `before` — курсор `created_at` (как сейчас) или message id; для плана: `before` = ISO `created_at`, возвращать `hasMore` в API.

### 9.6. Вложения

```ts
createAttachment(input: { ... }) // существующий
bindRoomAttachments(input: {
  tenantId: string;
  roomId: string;
  messageId: string;
  uploaderId: string;
  attachmentIds: string[];
}): AttachmentRecord[]
```

Поведение:

- каждая запись должна существовать, `tenantId` совпадать, `userId === uploaderId`;
- если `status === "attached"` и `conversationId !== roomId` → `409 attachment_already_bound`;
- если `conversationId` уже установлен и не совпадает → `409`;
- transaction: `UPDATE attachments SET conversation_id=?, message_id=?, status='attached' WHERE id=? AND user_id=?`;
- при ошибке — rollback (сообщение не создаётся).

```ts
canAccessAttachment(input: {
  attachmentId: string;
  tenantId: string;
  userId: string;
}): boolean
```

- получает attachment; если нет/tenant mismatch → false;
- если `conversation_id` установлен → `assertRoomAccess` read (без выбрасывания; вернуть false при ошибке);
- если `status='pending'` → только uploader;
- если legacy (`conversation_id IS NULL`) → uploader OR file grant (старое поведение).

```ts
cleanupPendingAttachments(nowIso: string, olderThanMs: number): number
```

- удалять файл + запись `attachments` в статусе `pending`, `created_at < threshold`; запускать через существующий background job/периодическую задачу; не трогать attached.

### 9.7. События и аудит

Использовать существующие:

```ts
appendConversationEvent(conversationId, type, payload): ConversationEvent
listConversationEvents(conversationId, afterSeq, limit): ConversationEvent[]
latestConversationEventSeq(conversationId): number
appendAudit({ tenantId, userId, action, targetType, targetId, meta })
```

Новые типы событий:

- `message.created`
- `thread.reply.created` (дополнительно к `message.created`? Решение: не дублировать; `message.created` с `threadRootId` или отдельный `message.reply.created`. Для простоты: `message.created` + `thread.reply.created` как отдельный тип для SSE; `appendMessage` при `threadRootId` отправляет `thread.reply.created` вместо? Лучше одно событие `message.created` с `threadRootId`; в плане зафиксировать: существующий `message.created`, для ответа payload содержит `threadRootId`. Дополнительные события: `room.member.added`, `room.member.removed`, `room.member.role_changed`, `room.updated`, `room.archived`, `room.read.updated`, `room.message.deleted`.)
- `room.member.added`: `{ roomId, userId, role, addedBy }`
- `room.member.removed`: `{ roomId, userId, removedBy }`
- `room.member.role_changed`: `{ roomId, userId, role, changedBy }`
- `room.updated`: `{ roomId, changed: string[] }`
- `room.archived`: `{ roomId, archivedAt, actorId }`
- `room.message.deleted`: `{ roomId, messageId, deletedAt, actorId }`
- `room.read.updated`: `{ roomId, userId, lastReadSeq }`

Аудит: `space.created`, `space.updated`, `space.archived`, `space.member.add/remove/role`, `room.created`, `room.updated`, `room.archived`, `room.member.add/remove/role`, `room.invite.create/revoke/redeem`, `room.message.delete`. Использовать существующий `audit_events`; никакой новой таблицы аудита не нужно.

---

# Часть IV. API

## 10. Регистрация и права

Новые роуты подключаются в `apps/api/src/app/index.ts`:

```ts
routes.route("/spaces", createSpaceRoutes(store, repositories));
routes.route("/rooms", createRoomRoutes(store, repositories));
routes.route("/room-invites", createRoomInviteRoutes(store, repositories));
```

Обновить `apps/api/src/app/auth/permissions.ts`:

- `GET/POST/PATCH/DELETE /spaces...` → capability `chat`;
- `GET/POST/PATCH/DELETE /rooms...` → capability `chat`;
- `POST /room-invites/:token/accept` → capability `chat`;
- `viewerWriteBlocked` должен блокировать `POST/PATCH/DELETE` для `/spaces`, `/rooms`, `/room-invites` (глобальный viewer остаётся read-only);
- `normalizeAppPath`/тесты permissions расширить.

Для всех новых роутов `appUser(c)` даёт `User`. Проверки доступа выполняются через `room-access.ts`.

## 11. Пространства

| Метод | Маршрут | Доступ | Тело | Ответ |
|---|---|---|---|---|
| GET | `/api/app/spaces` | любой аутентифицированный | — | `{ ok:true, spaces: SpaceListItem[] }` |
| POST | `/api/app/spaces` | любой аутентифицированный, кроме viewer? Решение: любой не-viewer | `{ name, kind?, icon?, withDefaultRooms? }` | `201 { ok:true, space: Space }` |
| GET | `/api/app/spaces/:id` | `assertSpaceAccess(read)` | — | `{ ok:true, space, role, rooms?: RoomSummary[] }` |
| PATCH | `/api/app/spaces/:id` | `assertSpaceAccess(manage)` | `{ name?, icon?, settings? }` | `{ ok:true, space }` |
| DELETE | `/api/app/spaces/:id` | `assertSpaceAccess(manage)`; только owner | — | `{ ok:true, archived:true }` |
| GET | `/api/app/spaces/:id/members` | `assertSpaceAccess(read)`; guest → 403 | — | `{ ok:true, members: SpaceMember[] }` |
| POST | `/api/app/spaces/:id/members` | `assertSpaceAccess(manage)` | `{ userId, role }` | `201 { ok:true, member }` |
| PATCH | `/api/app/spaces/:id/members/:userId` | `assertSpaceAccess(manage)` | `{ role }` | `{ ok:true, member }` |
| DELETE | `/api/app/spaces/:id/members/:userId` | `assertSpaceAccess(manage)` | — | `{ ok:true }` или `409` |

Правила:

- `GET /spaces` возвращает только пространства, где пользователь в `space_members`; `guest` возвращает пространство? Гость должен иметь навигацию к своей комнате; можно вернуть пространство с `role="guest"` и `roomCount=1` (только его комнаты). `guest` не получает список людей.
- `POST /spaces`: создатель → `space_owner`; если `withDefaultRooms` — создать бизнес-шаблон.
- `POST /spaces/:id/members`: нельзя добавить `space_owner` через обычного admin? Решение: `space_owner` может назначить любого; `space_admin` может назначать только `space_admin|member|viewer`; `guest` назначать только через room invite (но можно явно добавить? Решение: `space_admin`/`space_owner` могут добавить `guest` в пространство без комнаты? Бессмысленно; запретить `guest` через этот endpoint, гость только через room invite). 
- `PATCH`/`DELETE` последнего `space_owner` → `409 last_space_owner`.
- `DELETE` пространства: soft archive; если есть активные комнаты — архивировать их или запретить? Решение: запретить `409 space_has_active_rooms`, пока owner не архивирует комнаты; или архивировать каскадно? Для простоты: soft archive space и всех его комнат в транзакции, сообщения сохраняются; доступ закрывается. План: каскадный archive комнат.

## 12. Комнаты

| Метод | Маршрут | Доступ | Тело | Ответ |
|---|---|---|---|---|
| GET | `/api/app/spaces/:spaceId/rooms` | `assertSpaceAccess(read)` | query `includeArchived` | `{ ok:true, rooms: RoomSummary[] }` |
| POST | `/api/app/spaces/:spaceId/rooms` | `assertSpaceAccess(create_room)` | `CreateRoomBody` | `201 { ok:true, room }` |
| POST | `/api/app/spaces/:spaceId/direct` | `assertSpaceAccess(create_room)` | `{ userId }` | `{ ok:true, room, created }` |
| POST | `/api/app/spaces/:spaceId/room-templates` | `assertSpaceAccess(create_room)` | `{ template: "business"|"family"|"personal" }` | `{ ok:true, rooms }` |
| GET | `/api/app/rooms/:id` | `assertRoomAccess(read)` | — | `{ ok:true, room, access: { role, canPostRoot, canReply, canManage... } }` |
| PATCH | `/api/app/rooms/:id` | `assertRoomAccess(manage_room)` | `{ title?, icon?, description?, visibility?, postingMode?, aiMode? }` | `{ ok:true, room }` |
| DELETE | `/api/app/rooms/:id` | effective owner or space owner/admin | — | `{ ok:true, archived:true }` |
| POST | `/api/app/rooms/:id/leave` | `assertRoomAccess(read)`; explicit/implicit? | — | `{ ok:true, archived? }` |
| GET | `/api/app/rooms/:id/members` | `assertRoomAccess(read)` | — | `{ ok:true, members: RoomMember[], role }` |
| POST | `/api/app/rooms/:id/members` | `assertRoomAccess(manage_members)` | `{ userId, role }` | `201 { ok:true, member }` |
| PATCH | `/api/app/rooms/:id/members/:userId` | `assertRoomAccess(manage_members)` | `{ role }` | `{ ok:true, member }` |
| DELETE | `/api/app/rooms/:id/members/:userId` | `assertRoomAccess(manage_members)` | — | `{ ok:true }` |
| GET | `/api/app/rooms/:id/messages` | `assertRoomAccess(read)` | query `limit? before? rootOnly?` | `{ ok:true, messages: RoomMessage[], hasMore }` |
| GET | `/api/app/rooms/:id/messages/:messageId/thread` | `assertRoomAccess(read)` | query `limit?` | `{ ok:true, root: RoomMessage, replies: RoomMessage[], hasMore }` |
| POST | `/api/app/rooms/:id/messages` | `assertRoomAccess(post_root|reply)` | `RoomMessageBody` | `202 { ok:true, stored, aiTriggered, message, turnId? }` |
| DELETE | `/api/app/rooms/:id/messages/:messageId` | `assertRoomAccess(read)` + owner/author | — | `{ ok:true }` |
| POST | `/api/app/rooms/:id/read` | `assertRoomAccess(read)` | `{ seq? }` | `{ ok:true, lastReadSeq }` |
| PATCH | `/api/app/rooms/:id/notification-settings` | `assertRoomAccess(read)` | `{ mode }` | `{ ok:true, state }` |
| GET | `/api/app/rooms/:id/events` | `assertRoomAccess(read)` | `Last-Event-ID`/`after` | SSE |

### 12.1. `CreateRoomBody`

```ts
{
  title: string;                     // 1..80
  icon?: string;                     // <= 8 chars
  description?: string;              // <= 240
  visibility?: "members" | "space";  // default "members"
  postingMode?: "all_members" | "owners_only"; // default "all_members"
  aiMode?: "off" | "mention_only" | "always";  // default "mention_only"
  memberIds?: string[];              // только space_members, не для direct
}
```

### 12.2. `RoomMessageBody`

```ts
{
  text?: string;
  replyToMessageId?: string;
  attachments?: Array<{ id: string }>;
  mentionedUserIds?: string[];
  clientMessageId?: string;
  mode?: "normal" | "queue" | "steer" | "interrupt";
}
```

Правила:

- `text` или `attachments` обязательны;
- `replyToMessageId`: родитель должен принадлежать этой комнате; иначе `404 reply_message_not_found`;
- `mentionedUserIds`: все id должны быть участниками комнаты (или иметь эффективный доступ); иначе `400 mentioned_user_not_found`;
- `postingMode=owners_only`:
  - root без `replyToMessageId`: только owner; иначе `403 room_owners_only`;
  - reply: editor/owner;
- `viewer`: `403 conversation_read_only`;
- `aiMode`:
  - `off` (`silent` в БД): AI не запускается;
  - `mention_only`: запускается при `@Гриша`/`@Гриша`-подобном обращении или ответе на сообщение assistant;
  - `always`: AI запускается на все сообщения (как текущий `isGroup` logic, но с учётом room);
- `turn.threadRootId = parentMessage?.threadRootId ?? parentMessage?.id` при ответе; иначе `null`;
- attachments: `bindRoomAttachments` в одной транзакции с `appendMessage`; при ошибке сообщение не создаётся;
- `idempotencyKey = header Idempotency-Key || clientMessageId || random`; повторный запрос возвращает существующее сообщение (для `stored`-only) или существующий turn (как сейчас).

### 12.3. `GET /rooms/:id/messages/:messageId/thread`

- найти сообщение; если его `conversation_id !== roomId` → `404`;
- если `thread_root_id` есть → root = `getMessage(threadRootId)`, иначе root = message;
- вернуть `root` + `listThreadReplies(root.id)`.

### 12.4. Приглашения

| Метод | Маршрут | Доступ | Тело | Ответ |
|---|---|---|---|---|
| POST | `/api/app/rooms/:id/invites` | `assertRoomAccess(manage_members)` | `{ role: "editor"\|"viewer", maxUses?, expiresInDays? }` | `201 { ok:true, invite, token, url }` |
| GET | `/api/app/rooms/:id/invites` | `assertRoomAccess(manage_members)` | — | `{ ok:true, invites: RoomInvite[] }` |
| DELETE | `/api/app/rooms/:id/invites/:inviteId` | `assertRoomAccess(manage_members)` | — | `{ ok:true }` |
| POST | `/api/app/room-invites/:token/accept` | любой аутентифицированный | — | `{ ok:true, room, alreadyMember, spaceMembershipCreated }` |

- `invite.role`: `editor | viewer`; owner через invite не выдаётся.
- `expiresInDays` default 7; `maxUses` default 1.
- `token` в ответе только при создании; в списках — нет.
- `accept`: `410` для invalid/expired/revoked/used; если пользователь уже в комнате — `200 alreadyMember:true`.

## 13. Совместимость `/api/app/chat`

- `GET /api/app/chat`:
  - больше не вызывает `ensureDefaultRooms`; возвращает personal-чаты пользователя и доступные комнаты по новым правилам (для старых экранов);
  - для комнат применяет `room_visibility`/membership; `room_key` больше не даёт доступа.
- `POST /api/app/chat`:
  - создаёт personal-чат (как раньше), но не комнату; для комнат — `/api/app/spaces/:id/rooms`.
- `POST /api/app/chat/:id/messages`:
  - если conversation — комната (`kind='group'`), использует `assertRoomAccess` и `posting_mode`/`ai_mode` вместо глобальной роли;
- `GET /api/app/chat/:id/events`:
  - внутри потока проверять `assertRoomAccess(read)` на каждом цикле/событии; при потере доступа закрыть поток.
- `canAccessConversation`:
  - для personal: owner/`conversation_members`/grant (как раньше);
  - для group-комнаты: только `getRoomAccess` (плюс `space` правила); `resource_grant` игнорируется;
  - старые `resource_grants` для `chat` больше не дают доступа к комнатам.

---

# Часть V. Уведомления, SSE, AI, вложения

## 14. Уведомления

Новый модуль `apps/api/src/app/rooms/notifications.ts`:

```ts
interface NotifyRoomMessageInput {
  tenantId: string;
  room: Room;
  message: RoomMessage;
  actorUserId?: string;
  actorDisplayName?: string;
  threadRootId?: string;
  mentionedUserIds?: string[];
}

export function notifyRoomMessage(input: NotifyRoomMessageInput): number;
```

Алгоритм:

1. Получить получателей с доступом к комнате:
   - explicit `conversation_members`;
   - для `room_visibility='space'` — все `space_members` с ролью `space_owner|space_admin|member|viewer`, кроме `guest`;
   - объединить без дублей.
2. Исключить `actorUserId` (автор).
3. Для каждого получателя:
   - получить `room_user_state` (default `notification_mode='all'`);
   - `muted` → пропустить;
   - `mentions` → отправить только если `mentionedUserIds` содержит получателя или он участник ветки (`thread_root_id` и он автор корня/ответа в этой ветке);
   - `all` → отправить.
4. Текст:
   - title: `${room.icon ?? "💬"} ${room.title}`;
   - body: `${actorDisplayName ?? "Сотрудник"}: ${message.content.slice(0,160)}` (для ассистента — `Гриша: ...`);
   - url: `/app/?space=<spaceId>&room=<roomId>${threadRootId ? "&thread="+threadRootId : ""}`;
   - data: `RoomNotificationData`.
5. `notifications.create` с `idempotencyKey = "chat:<messageId>:<userId>"`; kind `chat`.
6. Вернуть количество созданных.

Уведомления создаются **через существующую очередь** (`NotificationDispatcher`), не отправляются прямо из HTTP-обработчика.

## 15. SSE

Существующий `GET /api/app/chat/:id/events`; новый `GET /api/app/rooms/:id/events` (можно тот же handler).

- Доступ: `assertRoomAccess(read)` до начала потока.
- `afterSeq = Last-Event-ID || query.after || 0`.
- Каждый цикл:
  - проверить актуальный `getRoomAccess`; если `null` — закрыть поток (`event: room.access_revoked`);
  - прочитать `listConversationEvents(roomId, seq)`;
  - для каждого события отправить только если доступ сохраняется.
- События `room.member.removed` должны привести к закрытию потока удалённого пользователя при следующей итерации.
- Никаких payload других комнат.
- Heartbeat — как сейчас.
- Ограничение соединений — существующий механизм / добавить per-user limit.

## 16. AI в комнатах

- `aiMode` API: `off | mention_only | always`; в БД `ai_mode`: `silent | mention_only | always`; маппинг:
  - API `off` → DB `silent`;
  - API `mention_only` → DB `mention_only`;
  - API `always` → DB `always`.
- При `POST /rooms/:id/messages`:
  - `addressed = room.aiMode === "always" || (room.aiMode !== "off" && (address.addressed || replyToGrisha))`;
  - если `addressed=false` — сохранить сообщение (user message), не создавать turn;
  - если `addressed=true` — создать turn с `conversationId=room.id`, `threadRootId` (при ответе), `userId=user.id`;
  - `turns.create` принимает `threadRootId?`; worker при сборке контекста использует:
    - room messages (последние N);
    - если `threadRootId` — сообщения ветки;
    - не личную историю пользователя, не другие комнаты/пространства;
  - ответ ассистента `messages.append({ role:"assistant", authorType:"assistant", ... })` с тем же `threadRootId`, если ход был в ветке;
  - approval-контур остаётся для инструментов с внешним эффектом.

## 17. Вложения

- `POST /api/app/attachments`: без изменений API; запись `status='pending'`, `conversation_id=NULL`, `message_id=NULL`.
- `POST /rooms/:id/messages`: перед `appendMessage` вызвать `bindRoomAttachments` в транзакции; привязать к созданному `messageId`; если сообщение не создалось — вложения остаются pending.
- `GET /api/app/attachments/:id`: вызывать `assertRoomAttachmentRead`; для attached — доступ по комнате; для pending — только uploader; legacy — uploader/file grant.
- `DELETE /api/app/attachments/:id`: только uploader, как сейчас; если attached — запретить удаление? Решение: запретить `409 attachment_in_use`, пока сообщение не удалено soft; или разрешить только owner? Для простоты: только uploader и только `pending`; attached удаляется при soft delete сообщения/очистке. План: `DELETE` only pending; attached — `409`.
- `cleanupPendingAttachments`: фоновая задача/периодический вызов; удаляет pending старше 24ч.

---

# Часть VI. PWA

## 18. Состояние и экраны

`apps/secretary/src/app.ts`:

Добавить в `state`:

```ts
spaces: Space[];
activeSpaceId: string | null;
rooms: RoomSummary[];
activeRoomId: string | null;
activeRoom: Room | null;
roomAccess: { role: RoomMemberRole | null; canPostRoot: boolean; canReply: boolean; canManageMembers: boolean; canManageRoom: boolean } | null;
roomMessages: RoomMessage[];
roomThread: { rootId: string; root: RoomMessage | null; replies: RoomMessage[] } | null;
roomMembers: RoomMember[];
spacesLoading: boolean;
roomsLoading: boolean;
roomCreateOpen: boolean;
roomInviteOpen: boolean;
roomMembersOpen: boolean;
roomSettingsOpen: boolean;
```

Экраны/маршруты:

- `screen="rooms"` — список пространств/комнат;
- `screen="room"` — открытая комната;
- существующие `screen="chat"` — personal-чаты; не смешивать.

Функции клиента (в `app.ts`):

```ts
async function loadSpaces(): Promise<void>
// GET /spaces -> state.spaces; выбрать activeSpaceId из localStorage или первый

async function selectSpace(spaceId: string): Promise<void>
// state.activeSpaceId = spaceId; localStorage; await loadRooms(spaceId)

async function loadRooms(spaceId: string): Promise<void>
// GET /spaces/:id/rooms -> state.rooms

async function createSpace(input: { name: string; kind: SpaceKind; icon?: string; withDefaultRooms?: boolean }): Promise<Space>
// POST /spaces; обновить spaces; выбрать новое пространство

async function createRoom(input: { title: string; icon?: string; description?: string; visibility?: RoomVisibility; postingMode?: RoomPostingMode; aiMode?: RoomAiMode; memberIds?: string[] }): Promise<Room>
// POST /spaces/:active/rooms; добавить в state.rooms; открыть

async function openDirectRoom(userId: string): Promise<Room>
// POST /spaces/:active/direct; открыть

async function openRoom(roomId: string): Promise<void>
// GET /rooms/:id + GET /rooms/:id/messages?rootOnly=1; state.activeRoomId; screen="room"

async function loadRoomMessages(roomId: string, opts?: { rootOnly?: boolean }): Promise<void>
// GET /rooms/:id/messages

async function openRoomThread(rootId: string): Promise<void>
// GET /rooms/:id/messages/:rootId/thread -> state.roomThread

async function sendRoomMessage(input: { text: string; replyToMessageId?: string; attachments?: Array<{id:string}>; mentionedUserIds?: string[]; clientMessageId?: string }): Promise<void>
// POST /rooms/:id/messages; если reply -> обновить roomThread; иначе добавить в roomMessages; обновить lastReadSeq

async function loadRoomMembers(roomId: string): Promise<void>
async function addRoomMember(roomId: string, userId: string, role: RoomMemberRole): Promise<void>
async function updateRoomMemberRole(roomId: string, userId: string, role: RoomMemberRole): Promise<void>
async function removeRoomMember(roomId: string, userId: string): Promise<void>
async function createRoomInvite(roomId: string, role: "editor"|"viewer", maxUses?: number, expiresInDays?: number): Promise<RoomInviteCreated>
async function revokeRoomInvite(roomId: string, inviteId: string): Promise<void>
async function acceptRoomInvite(token: string): Promise<Room>
async function markRoomRead(roomId: string, seq?: number): Promise<void>
async function setRoomNotificationMode(roomId: string, mode: RoomNotificationMode): Promise<void>
```

PWA UI:

- Верхняя панель: переключатель пространств (`<select data-action="select-space">` или кнопки).
- Экран «Комнаты»:
  - список `state.rooms` текущего пространства;
  - карточки: icon, title, description, last message preview, unread badge, role/mute chip;
  - кнопка «Создать комнату»;
  - кнопка «Написать» — выбор сотрудника для direct;
  - для space_owner/admin — «Создать пространство».
- Экран комнаты:
  - header: icon, title, description, участники, настройки;
  - root feed: `roomMessages` с `replyCount`;
  - `Ветка · N` — `openRoomThread`;
  - панель ветки: root + replies + composer (replyToMessageId=rootId);
  - composer: text, attachments (reuse upload), mention picker (структурированные `mentionedUserIds`), disabled if `!canReply`/archived;
  - при open — `markRoomRead`.
- Участники:
  - список с ролями;
  - добавить (поиск по `GET /spaces/:id/members`? Нужен список сотрудников; использовать существующий `GET /members` tenant; но новый endpoint `GET /spaces/:id/candidates`? Проще: `GET /api/app/spaces/:id/members` только участники; для добавления нужен список пользователей пространства? Если пользователь уже в пространстве, он в списке; если нет — invite. Для добавления в комнату — только участники пространства. UI показывает `state.spaceMembers` из `GET /spaces/:id/members`; для администратора — всех. Но `GET /spaces/:id/members` для guest 403. Fine.
  - роль выбрать; удалить; последний owner — кнопка отключена по ответу.
- Приглашение:
  - role select, maxUses, expiresInDays;
  - показать URL, copy; список активных, отозвать.
- Mobile: ветка отдельным экраном/панелью; composer не перекрывается клавиатурой.

CSS: `apps/secretary/src/styles.css` добавить классы для space switch, room cards, thread panel, member modal, invite modal, badges.

## 19. Совместимость PWA

- Старый экран `rooms` переписать на `/spaces` + `/rooms`, а не фильтр по `roomKey`.
- Старый `loadChat()` остаётся для personal-чатов; `GET /chat` больше не создаёт комнаты.
- При открытии `/app/?invite=<token>` — вызвать `acceptRoomInvite(token)`, удалить параметр из URL, открыть комнату.
- При `/app/?space=<id>&room=<id>&thread=<root>` — восстановить пространство/комнату/ветку.

---

# Часть VII. Порядок реализации

## 20. Этап 0. Фиксация и проверка

- Сохранить текущий локальный diff; не делать `git reset`, `git checkout`, `git clean`.
- Сделать копию `secretary.sqlite`.
- Проверить локальную ветку/изменения командами:
  ```bash
  cd /Users/dmitrijsuvalov/grihaAi
  git status --short --branch
  git diff --stat
  git log -8 --oneline --decorate
  ```
- Утвердить этот документ как спецификацию.

## 21. Этап 1. Core + схема + миграция

Файлы:

- `packages/secretary-core/src/index.ts` — типы Space, Room, RoomMember, RoomInvite, RoomAccess, расширения Conversation/Message/Turn/Attachment;
- `packages/secretary-data/src/store.ts` — новые таблицы, `ensureColumn`, индексы, `migrateRoomsV1()`;
- `packages/secretary-data/src/repositories.ts` — расширить интерфейсы `ConversationRepository`, добавить `SpaceRepository`, `RoomRepository`, `RoomInviteRepository` (или новые интерфейсы; API зависит от них);
- тесты `store.test.ts`, `repositories.test.ts`.

Результат: схема и миграция на копии базы; существующие personal-чаты не сломаны.

## 22. Этап 2. Доступ и API пространств/комнат

Файлы:

- `apps/api/src/app/room-access.ts`;
- `apps/api/src/routes/app/spaces.ts`;
- `apps/api/src/routes/app/rooms.ts`;
- `apps/api/src/routes/app/room-invites.ts`;
- `apps/api/src/app/auth/permissions.ts`;
- `apps/api/src/app/index.ts`.

Функции:

- все из §8, §9, §10–§13;
- zod-схемы;
- аудит;
- unit/API тесты.

## 23. Этап 3. Сообщения, ветки, вложения, SSE

Файлы:

- `apps/api/src/routes/app/chat.ts` — совместимость, проверки комнат, ответы, ветки, SSE;
- `apps/api/src/routes/app/attachments.ts` — доступ;
- `apps/api/src/app/rooms/notifications.ts`;
- `packages/secretary-data/src/store.ts` — `bindRoomAttachments`, `canAccessAttachment`, `softDeleteMessage`, `thread_root_id` backfill;
- `apps/api/src/...` — воркер AI/уведомлений.

## 24. Этап 4. PWA

Файлы:

- `apps/secretary/src/app.ts`;
- `apps/secretary/src/styles.css`;
- тесты `e2e/secretary.spec.ts`.

## 25. Этап 5. Проверки и документация

- `npm run typecheck`;
- `npm run build`;
- `npm test -w @griha/secretary-data`;
- `npm test -w @griha/api`;
- `npx playwright test e2e/secretary.spec.ts`;
- миграционный тест на копии реальной `secretary.sqlite`;
- обновить `README.md`, `docs/SECRETARY-PWA.md`, при необходимости новый ADR.

---

# Часть VIII. Тестовая матрица

## 26. Минимальные тесты

| Сценарий | Ожидание |
|---|---|
| Пользователь создаёт пространство | создатель `space_owner`, пространство в `GET /spaces` |
| Пользователь создаёт комнату | создатель `owner`, комната private, только у него |
| Пользователь создаёт direct | 2 участника `editor`, повторный запрос возвращает ту же комнату |
| Пользователь создаёт direct в другом пространстве | другая комната |
| Solo-комната | `group` с 1 участником, owner |
| Не участник комнаты | 404 на room/messages/thread/attachments/SSE |
| Участник пространства без room membership | 404 на private room |
| Участник пространства и `visibility=space` | read 200 |
| Гость и `visibility=space` без room member | 404 |
| Гость добавлен в комнату | read 200, другие комнаты 404 |
| Viewer пишет | 403 |
| Editor пишет root | 201/202 |
| Editor в `owners_only` пишет root | 403 |
| Editor в `owners_only` отвечает в ветке | 202 |
| Owner меняет настройки/участников | 200 |
| Последний owner удаляется | 409 |
| Owner удаляет себя при наличии второго owner | 200 |
| Пользователь удалён из space | теряет доступ к space-комнатам и private room memberships |
| Invite создан/принят | гость + room member с ролью |
| Invite повторно/истёк/отозван | 410 |
| Direct получает третьего участника | 409 |
| Ответ на ответ | та же ветка |
| Корневая лента | только root + replyCount |
| Вложение чужой комнаты | 404 |
| Вложение до привязки | только uploader |
| Участника удалили при SSE | поток закрывается/события прекращаются |
| Автор сообщения | не получает своё уведомление |
| Mention/reply notification | получает только нужный участник |
| `muted` | уведомлений нет |
| AI `off` | turn не создаётся |
| AI `mention_only` | turn только при упоминании/ответе assistant |
| AI `always` | turn на каждое сообщение |
| AI в ветке | `turn.thread_root_id` заполнен, контекст ветки |
| Миграция реальной копии | все сообщения/члены/вложения сохранены, owner у group-комнат есть |
| Старый personal-чат | работает как раньше |

Тесты должны быть детерминированными, изолированными; для миграции — фикстура с данными старой схемы.

---

# Часть IX. Критерии приёмки и ограничения

## 27. Критерии готовности

- Все endpoints из §10–§13 реализованы и покрыты тестами.
- `room-access.ts` — единственный источник проверки прав комнат.
- `resource_grant` не открывает комнаты.
- Вложения комнат проверяются по комнате.
- SSE перепроверяет доступ.
- Миграция идемпотентна и проверена на копии реальной базы.
- PWA: переключатель пространств, комнаты, direct/solo, ветки, участники, invite, read state.
- Старый личный чат с Гришей работает.
- Документация обновлена.

## 28. Вне первой версии

- Telegram-мост комнат (привязка группы/топика, двусторонняя синхронизация) — отдельный этап после PWA.
- Вложенные ветки глубже одного корня.
- Гостевой доступ к нескольким пространствам одновременно (гость получает доступ только в рамках приглашений; отдельное членство в другом пространстве возможно через другое приглашение).
- Полный RBAC-конструктор ролей; фиксированные роли `owner/editor/viewer`.
- Автоматическое создание шаблонных комнат при `GET /chat` — запрещено; только явное действие.

## 29. Риски и меры

| Риск | Мера |
|---|---|
| Потеря доступа после миграции | default space + `space_members` из существующих ролей; legacy room_key → `space` |
| Утечка через вложения | `conversation_id/message_id` + `assertRoomAttachmentRead`; refusals для pending |
| Утечка через SSE | проверка на каждом событии; закрытие потока при потере доступа |
| Дубли direct | `direct_key` + частичный unique index; повтор при constraint |
| Потеря владельца | транзакционная проверка последнего owner |
| Ломается personal chat | отдельная ветка кода для `kind='personal'`; регрессионные тесты |
| Долгая миграция | один transaction, идемпотентность, `schema_meta`, backup |
| Путаница со старыми `invites` | новые `room_invites`; старые не трогать |

---

*Конец плана. Следующий шаг — этап 0: проверка локального diff и резервная копия базы; затем этап 1.*
