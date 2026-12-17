# Telegram V2 — детальный план этапов 0–2

Дата: 2026-12-17  
Область: `apps/agent/.pi/extensions/telegram-bot`, `apps/agent/.pi/extensions/chat-setup`,
`apps/agent/.pi/extensions/user-rules`, `apps/agent/src/services/telegram`,
`apps/agent/src/services/policy`, `apps/agent/src/runtime/storage`.

## Цель

Закрыть фундамент Telegram-слоя Griha до включения конкурентных фич
(streaming, memory, receipts, moderation, governance):

1. Один канонический store по чатам и политике.
2. Появление и восстановление групп без потери `my_chat_member`.
3. Достоверные capabilities бота (privacy mode, права, админы).
4. Один policy evaluator и один command gate.
5. Явный выбор visibility/session-режима.
6. Обратимая миграция с фиче-флагом и тестами production-wiring.

## Инварианты

- Legacy-поведение при выключенном `GRIHA_TELEGRAM_V2` не меняется.
- `chat-setup.json` и `chat-policy.sqlite` не удаляются до стабилизации.
- Любое внешнее действие (онбординг, миграция) идемпотентно.
- Тексты сообщений и секреты не попадают в observability.
- Существующие 1900+ тестов остаются зелёными.

## Файлы этапа 0

### `apps/agent/src/runtime/storage/sqlite.ts`

- `openSqlite(path)` — создаёт каталог, WAL, `busy_timeout=5000`, foreign keys.
- `runMigrations(db, migrations)` — таблица `schema_migrations(id, applied_at)`,
  каждая миграция в транзакции.
- `closeSqlite(db)`.

### `apps/agent/src/services/telegram/flags.ts`

- `isTelegramV2Enabled()` — `GRIHA_TELEGRAM_V2 === "1"` (default OFF).
- `isGroupSharedSessionEnabled()` — `GRIHA_TELEGRAM_GROUP_SHARED === "1"`.
- `isGroupDiscoveryEnabled()` — V2.

### `apps/agent/tests/helpers/fake-telegram-api.ts`

Минимальный fake API для тестов capabilities/discovery/onboarding:
`getMe`, `getChat`, `getChatAdministrators`, `getChatMember`, `setMySettings`,
`sendMessage`, `deleteMessage`, `restrictChatMember`.

### Наблюдаемость

Новые события без пользовательского текста:

- `telegram.group.discovered`
- `telegram.group.migrated`
- `telegram.capability.refreshed`
- `telegram.command.denied`
- `telegram.policy.decision`

## Файлы этапа 1

### `packages/shared-types/src/telegram-v2.ts` (export из `index.ts`)

Типы:

- `TelegramChatStatus = "pending" | "active" | "archived" | "disabled"`
- `TelegramVisibilityMode = "mentions_only" | "shared_group" | "archive_only"`
- `TelegramChatCapabilities`
- `TelegramChatRecord` (chatId, type, title, workspaceId, status, visibilityMode,
  scenario, presetId, addedByUserId, capabilities, migratedFrom, migratedTo,
  customRequestedBy, waitingCustom, pendingRules, timestamps)
- `TelegramChatMember` (role, status)
- `TelegramPolicyDecision` (process, suppressReply, archive, processMedia, reply,
  reason, blockReason, visibility)
- `TelegramCommand` (`name`, `args`, `addressedToOther`).

### `apps/agent/src/services/telegram/ChatRegistryService.ts`

SQLite `~/.grish-ai/telegram.sqlite` (переопределяется `GRISH_AI_TELEGRAM_DB` для тестов):

Таблицы:

- `chats` — канон по чату (статус, visibility, scenario/preset, custom-флоу,
  `custom_requested_by`, capabilities, миграция).
- `chat_members` — роли/статусы участников.
- `chat_events` — audit lifecycle, payload без текста.
- `chat_migrations` — идемпотентные миграции chat_id.
- `pairing_codes` — одноразовые коды привязки (hash, TTL, scopes).
- `user_rules` — та же схема, что `rules.sqlite` (при V2).
- `chat_policy` / `chat_policy_history` — та же схема, что `chat-policy.sqlite`.

Методы:

- `init()` — открыть/мигрировать, опционально импортировать legacy.
- `upsertFromInbound(...)`, `ensurePending(...)`, `markArchived`,
  `markActive`, `setVisibility`, `bindWorkspace`, `setCapabilities`.
- `getSync(chatId)`, `isConfiguredSync(chatId)`, `getScenarioSync`, `getTitleSync`.
- `recordMigration(from, to)` + `listPendingMigrations`.
- `createPairingCode`, `consumePairingCode` (hash only в БД).
- `listMembers`, `upsertMember`.
- `setCustomFlow`, `getWaitingForActor` (по `custom_requested_by`, fallback
  `added_by_user_id`).

### `apps/agent/src/services/telegram/TelegramCapabilitiesService.ts`

- Получает `getMe()` (`BotFullInfo`):
  `can_join_groups`, `can_read_all_group_messages`, `privacy_mode`,
  `active_usernames`.
- `getChat`, `getChatAdministrators(return_bots)`, `getChatMember(botId)`.
- Кэш с TTL (60s), ручной `refresh(chatId)`.
- `diagnose(chatId)` возвращает структуру и человекочитаемый отчёт:
  - бот не в чате;
  - бот не админ;
  - privacy mode включён;
  - нет прав удалять/ограничивать;
  - требуется пере-добавление после смены privacy mode.
- `setPrivacyMode` — отдельный вызов `setMySettings` только по явному запросу.

### `apps/agent/src/services/telegram/GroupDiscoveryService.ts`

Обрабатывает:

- `my_chat_member` — add/promote/demote/remove;
- `new_chat_members` / `left_chat_member`;
- `migrate_to_chat_id`;
- `chat_shared` / `chat_join_request` (точка входа для onboarding);
- первое сообщение из неизвестной группы → `pending` + событие + DM-уведомление
  владельцу/добавившему;
- повторная доставка `update_id` идемпотентна.

`migrateChat(from, to)` — идемпотентный job: обновить `chats`, `chat_members`,
`chat_events`, `chat_policy`, `user_rules` в `telegram.sqlite`; записать
`chat_migrations`; внешние БД (`documents.sqlite`, `workspaces.sqlite`,
`group-reminders.sqlite`) обновляются через подключаемые callbacks/adapters с
своими идемпотентными операции.

### `apps/agent/src/services/telegram/OnboardingService.ts`

- `requestPairingCode` / `claimPairingCode`.
- `beginFromAdded` — safe defaults + pending + DM.
- `beginFromSharedChat` — `chat_shared` из DM.
- `markConfigured`.
- `notifyUnknownGroup` — владельцу/добавившему, без спама (dedupe по chatId).
- Подключается к `chat-setup/handlers.ts`: `onChatMemberAdded` и
  `handleSetupCallback` сохраняют прежний контракт.

### `ChatSetupService` adapter

Добавляется optional `registry?: ChatRegistryService` в конструктор.
Когда registry задан (`GRIHA_TELEGRAM_V2=1` в `getChatSetupService()`), методы
`list/get/isConfiguredSync/getScenarioSync/getChatTitleSync/markPending/markCompleted/
markSkipped/markArchived/reactivateFromArchived/touchLastSeen/updateChatMeta/
applyScenario/beginCustom/getWaitingForActor/setPendingRules/confirmCustom/cancelCustom`
делегируют в registry. Правила по-прежнему пишутся через `UserRulesService`
(при V2 — в `telegram.sqlite`), policy — в `chat_policy` `telegram.sqlite`.

### Migration

`apps/agent/src/services/telegram/migrations.ts`:

- `migrateLegacyTelegramData({ configDir, dbPath, dryRun })`:
  - `chat-setup.json` → `chats`;
  - `chat-policy.sqlite` → `chat_policy` + history;
  - `rules.sqlite` → `user_rules`;
  - `workspaces.sqlite:chat_bindings` → `chats.workspace_id`.
- Идемпотентно, с `--dry-run`, отчётом counts.
- CLI `apps/agent/scripts/migrate-telegram-v2.ts`.

### Normalizer / controller

- `normalizer.ts`: `bot_command` entity учитывается как self-mention; поля
  `migrateToChatId`, `chatShared`, `serviceContext` пробрасываются.
- `TelegramBotController`:
  - не выбрасывает `migrate_to_chat_id`, `new_chat_members`, `left_chat_member`;
  - новые optional hooks: `onServiceMessage`, `onGroupSeen`, `onChatMigrated`;
  - `my_chat_member` проходит через `GroupDiscoveryService`;
  - `rulesGetChatMember` реально передаётся в `makeGuardedRulesHandler` из
    `telegram-bot/index.ts` (исправление P0 wiring).

### Commands / ACL

`apps/agent/src/services/telegram/CommandRouter.ts`:

- `parseBotCommand(text, botUsername)` — `/cmd`, `/cmd@bot`, args.
  Команда другому боту не исполняется.
- `authorizeCommand({ command, chatType, userId, chatId, status, canManage,
  aclCheck })` — единая матрица:
  - management commands (`/rules`, `/setup`, `/groups`, `/users`, `/update`,
    `/usage`, `/status`, `/queue`) требуют активный чат (для групп) и ACL/роль;
  - read-only `/start` разрешён в private; в группе — не шлёт меню;
  - pending-группа: команды, кроме `/start`, не исполняются.
- `TelegramBridge`: optional `commandAuthorizer`, `botUsername`, `sessionKeyBuilder`,
  `onGroupSeen`; нормализация `@bot` до существующей диспетчеризации.

## Файлы этапа 2

### Единый policy engine

`apps/agent/src/services/policy/ChatPolicyEngine.ts`:

- `rulesToEffectivePolicy(rules, overrides?)`.
- `evaluateEffectivePolicy(policy, input) → TelegramPolicyDecision`.
- Поддержка visibility:
  - `mentions_only` — текущее поведение;
  - `shared_group` — читает все сообщения только при `bot_can_read_all || bot_is_admin`;
    иначе `blockReason = "visibility-needs-admin"`;
  - `archive_only` — только archive/media, агент off.
- Сохраняет точные `blockReason`: `listen_only`, `require_mention`,
  `bot-ignored`, `service-ignored`, `only-from`, `other-mention`,
  `group-not-configured`.
- `user-rules/prefilter.ts` — тонкий adapter к engine (публичный API сохранён).
- `user-rules/chat-policy.ts` — `evaluateChatPolicy` / `evaluatePolicyFromRules`
  делегируют engine; `ChatPolicyStore` выбирает БД по V2.
- `group-runtime.ts` — `prepareGroupTurn` использует переданный evaluator;
  добавлено поле `visibility` в результат и `blockReason` без изменения
  существующих полей.

### Session routing

`apps/agent/src/services/telegram/SessionRouter.ts`:

- `sessionKey({ userId, chatId, threadId, chatType, memoryScope })`:
  - legacy: `tg:{uid}:{chat}[:t:{thread}]`;
  - shared: `tg:group:{chat}[:t:{thread}]`.
- `TelegramBridge` принимает `sessionKeyBuilder` (default legacy) и применяет во
  всех agent-путях.

### Custom onboarding actor fix

- `ChatSetupRecord.customRequestedBy?: string`.
- `beginCustom` сохраняет requester; `getWaitingForActor` ищет по нему, а не
  только по `addedByUserId`.

### Scoped rule delete fix

- `runRulesCommand` resolveRule учитывает `ctx.chatId`: ищет global + chat.
- `user-rules/verify` тест: правило с scope=chat можно удалить по 8-символьному
  префиксу из `/rules list`.

### Visibility / topic

- `TopicPolicyService` остаётся источником topic overrides; `workspace` и
  `chat-setup` передают их в engine (уже есть в index wiring).
- При V2 чтение чата/политики/правил идёт из `telegram.sqlite`.

## Тестовая матрица

1. `sqlite-migrations.test.ts` — открытие, WAL, идемпотентные миграции.
2. `chat-registry.test.ts` — pending/active/archive, members, pairing code
   hash/expiry/one-time, custom requester.
3. `group-discovery.test.ts` — unknown group, add/remove, migrate_to_chat_id
   idempotent, duplicate update, first message.
4. `telegram-capabilities.test.ts` — privacy mode/admin flags, diagnose, cache,
   API error fail-closed.
5. `chat-policy-engine.test.ts` — matrix: require_mention, listen_only,
   reply_to_bot, only_my, visibility modes; blockReason.
6. `command-router.test.ts` — `/rules@bot`, `/start@other`, args, pending group,
   ACL/management matrix.
7. `telegram-bridge-v2.test.ts` — `@bot` commands in group, command authorizer
   denies, sessionKeyBuilder shared/per-user, custom onboarding actor.
8. `telegram-migration.test.ts` — legacy JSON/SQLite → V2, dry-run,
   idempotency, rollback (legacy files intact).
9. Existing tests: `npm run typecheck`, `npm run lint`, agent test suite.

## Порядок выполнения

1. Types + storage + flags (этап 0).
2. ChatRegistry + migration + capabilities + discovery (этап 1).
3. Policy engine + adapters + rule fixes + command router + session router
   (этап 2).
4. Wiring в controller/bridge/index под флагом `GRIHA_TELEGRAM_V2=1`.
5. Тесты, typecheck, build, тесты agent/api; затем документация и коммит.
6. Включение флага на сервере — отдельным шагом после проверки `/diagnose`.

## Rollback

- Выключить `GRIHA_TELEGRAM_V2=1` (или не задавать его).
- Legacy `chat-setup.json`, `rules.sqlite`, `chat-policy.sqlite` остаются
  нетронутыми; V2 пишет в `telegram.sqlite`.
- Миграция не удаляет и не перезаписывает legacy-файлы.
- Snapshot перед обновлением уже покрывает все `*.sqlite` через
  `apps/agent/src/services/update/snapshot.ts`.

## Критерии приёмки этапов 0–2

- Неизвестная группа создаёт `pending`-запись и видна в `/groups`.
- `migrate_to_chat_id` переносит запись и правила, идемпотентно.
- `/rules add|delete|on|off` работает в группе в production-wiring.
- `/rules delete <8-char-prefix>` удаляет chat-scoped правило.
- Команды `/cmd@bot` работают; команды другому боту не исполняются.
- `ChatPolicyEngine` — единственный evaluator; старый prefilter — adapter.
- Visibility `mentions_only/shared_group/archive_only` даёт предсказуемый
  `blockReason`; при privacy mode без admin — `visibility-needs-admin`.
- `GRIHA_TELEGRAM_V2=0` — все старые тесты и поведение 1:1.
- `GRIHA_TELEGRAM_V2=1` — V2-тесты проходят; typecheck/lint/build зелёные.
