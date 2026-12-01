# IMPLEMENTATION NOTES — Griha universal multi-workspace

Серия `griha-universal`. Правила: [`prompts/griha-universal/RULES-FOR-CODER-AGENT.md`](prompts/griha-universal/RULES-FOR-CODER-AGENT.md).
Research: [`RESEARCH-GRIHA-UNIVERSAL-SECRETARY.md`](RESEARCH-GRIHA-UNIVERSAL-SECRETARY.md).

---

## U00 — Инвентаризация multi-chat capacity

**Статус:** выполнено 2026-12-01 (read-only).

### Факты
- Один бот `griha_ai_bot` обслуживает многие чаты; session key `tg:{uid}:{chat}[:t:{thread}]`.
- Policy scope — `global|chat` (`user-rules`); per-topic override отсутствует.
- 3 активных чата в chat-setup (listener), 2 темы в ЦЕХ (`thread_id=2`); 6.7 — `group` без тем.
- Privacy mode выключен (архив обычных текстов).
- Workspace/tenant-сущности нет; память `memory.sqlite` глобальная и не подключена в Telegram-субсессии.

### Ограничения
- Нельзя разделить «фирма A / фирма B»; нельзя per-topic policy; все skills инжектятся всем.

### Следующий шаг
U01

---

## U01 — Workspace / ChatBinding

**Статус:** выполнено 2026-12-01.

### Факты
- `apps/agent/src/services/workspace/WorkspaceService.ts`: SQLite `~/.grish-ai/workspaces.sqlite`, таблицы `workspaces`, `chat_bindings`, `workspace_skills`.
- `default` workspace + идемпотентная миграция chat-setup чатов на старте telegram-bot.
- Session key и chat-setup.json не менялись; unbind не удаляет данные.
- Obs: `workspace.created`, `workspace.bound`.

### Тесты
- `cd apps/agent && GRIHA_OBS=0 npx tsx --test "tests/unit/workspace/*.test.ts"` → **6 pass / 0 fail**.

### Следующий шаг
U02

---

## U02 — Topic policy

**Статус:** выполнено 2026-12-01.

### Факты
- `apps/agent/src/services/workspace/TopicPolicyService.ts`: SQLite `~/.grish-ai/workspaces.sqlite`, таблица `topic_policies` (PK `chat_id + thread_id`), версия политики инкрементится при `set`.
- Правила темы синтезируются в `UserRule[]` с `source: "topic-policy"`, `priority: 200`, `scope: "chat"` — совместимы с prefilter без нового резолвера.
- `prepareGroupTurn` принимает `threadId?` в `getHardRules`/`getSoftRules` и передаёт `input.threadId` (в т.ч. в prefilter).
- В `telegram-bot/index.ts` merge: правила чата → правила темы (последнее значение выигрывает). Soft/hard разделяются по `kind`. Нет политики темы → поведение 1:1 с per-chat contract (default не меняется).
- Значения `key/value` переиспользуют существующие ключи пресетов (`require_mention`, `listen_only`, `auto_reply_photos`, `cleaning_threads`, …) — новых ключей не вводили.
- Obs: `topic.policy.set`.

### Что НЕ делали
- Не меняли схему chat-setup.json и формат существующих правил.
- Не добавляли UI/команды управления политикой тем (это U10).
- Не включали никаких правил на боевых chat_id.

### Тесты
- `cd apps/agent && GRIHA_OBS=0 npx tsx --test "tests/unit/workspace/*.test.ts"` → **12 pass / 0 fail**.
- `npx tsc -p apps/agent/tsconfig.json --noEmit` → OK.
- `npx eslint apps/agent/src/services/workspace apps/agent/tests/unit/workspace apps/agent/.pi/extensions/telegram-bot/group-runtime.ts apps/agent/.pi/extensions/telegram-bot/index.ts` → exit 0.

### Следующий шаг
U03

---

## U03 — Memory isolation

**Статус:** выполнено 2026-12-01 (guard + тесты); полная миграция памяти — backlog.

### Факты
- `apps/agent/src/services/workspace/scope.ts`: `buildScopeKey`, `scopeAllows`, `assertWorkspaceAccess`, `resolveChatScope`.
- Workspace — жёсткая граница: разные `workspaceId` не пересекаются; chat/thread только сужают. Запись без темы не проходит запрос с темой.
- `assertWorkspaceAccess` fail closed: пустой workspace/user → deny; `canManage` (owner/admin) → allow; иначе нужен `isMemberOfWorkspace`, без него deny.
- `resolveChatScope` берёт binding из WorkspaceService; unbound chat → `default` (session keys не менялись).
- `WorkspaceService.init`/`TopicPolicyService.init` теперь создают каталог БД (`mkdir -p`) — устранён падение на пустом `GRISH_AI_HOME`.

### Что НЕ делали (осознанно)
- Не меняли схему `memory.sqlite` и не добавляли workspaceId в записи памяти — это отдельная миграция (backlog U12). До неё изоляция обеспечивается тем, что memory-инструменты читают только текущий chatId, а cross-chat идут через ACL.
- Не ослабляли `assertCanReadChat`; group tools продолжают работать как раньше (тесты `group-history-tools`, `acl-matrix` зелёные).
- Guard применён в `owner_digest` (U05) и будет использован в workspace tools (U10).

### Тесты
- `cd apps/agent && GRIHA_OBS=0 npx tsx --test "tests/unit/workspace/*.test.ts"` → **18 pass / 0 fail**.
- `npx tsc -p apps/agent/tsconfig.json --noEmit` → OK; eslint → exit 0.

### Следующий шаг
U04

---

## U04 — Owner Daily Brief

**Статус:** выполнено 2026-12-01.

### Факты
- `packages/skills/skills/owner-daily-brief/SKILL.md`: утро (план) + вечер (сверка), Europe/Moscow, 5–8 строк, пустые секции не печатаются.
- Опирается только на существующие tools: `commitment_add/list/complete`, `group_reminder_add/list`, `briefing_generate`. Новых tools/агентов/кронов нет.
- Явные запреты: выдумывать задачи/сроки, менять чужие commitments, оценки и штрафы сотрудникам, выносить ПДн клиентов в дайджест.
- `docs/SKILLS.md`: каталог обновлён (31 skill), добавлена строка `owner-daily-brief`.

### Тесты
- `cd apps/agent && GRIHA_OBS=0 npx tsx --test "tests/unit/skills/owner-daily-brief.test.ts"` → **4 pass / 0 fail** (discovery, tools, формат/MSK, запреты).
- `npx tsc -p apps/agent/tsconfig.json --noEmit` → OK; eslint → exit 0.

### Замечание
- `parseFrontmatter` не разворачивает YAML folded (`>`) в description — skill всё равно discovered по `name` из frontmatter, но `description` в meta пустая. Это pre-existing поведение всех skills; в U04 не чинил (вне scope), тест проверяет содержимое файла.

### Следующий шаг
U05

---

## U05 — Owner digest

**Статус:** выполнено 2026-12-01.

### Факты
- `apps/agent/src/services/workspace/digest.ts`: pure aggregation (`sumWorkspace`) + формат (`formatOwnerDigest`), `clampSinceHours` (default 24, max 168).
- `apps/agent/src/services/workspace/ownerDigest.ts`: `runOwnerDigest` — ACL (`canManage` только owner/admin), сбор по workspace → чатам, obs `owner.digest.sent` / `owner.digest.denied` (без содержимого).
- Tool `owner_digest` в `apps/agent/.pi/extensions/workspace/index.ts` (подхватывается `.pi/settings.json` glob автоматически). Параметры: `sinceHours?`, `workspaceId?`.
- Счётчики: сообщения/медиа — новый `DocumentsRepository.summarizeArchiveSince` (SQL group by, без текста); расходы — `listExpenseRowsForReport` + фильтр по `createdAt`; уборка — `CleaningService.list` (ok/remarks/bad/unknown).
- В ответе нет `raw_text`, имён, телефонов; названия групп — только для узнаваемости точки (обрезка 40 символов).
- Archived workspace исключаются; нет bindings → секция не печатается; пусто → «Данных за период нет.»

### Что НЕ делали
- Автоматическую рассылку дайджеста (cron/группы) — это отдельный шаг, тут только tool по запросу владельца.
- Не давали доступ member: `assertWorkspaceAccess`/`canManage` fail closed.
- Не трогали `memory.sqlite`.

### Тесты
- `cd apps/agent && GRIHA_OBS=0 npx tsx --test "tests/unit/workspace/*.test.ts"` → **29 pass / 0 fail** (включая deny member, archived, пустые нули, archive-счётчики).
- `GRIHA_OBS=0 npx tsx --test "tests/unit/group-report.test.ts"` → без регрессии (35 pass вместе с workspace).
- `npx tsc -p apps/agent/tsconfig.json --noEmit` → OK; eslint → exit 0.

### Следующий шаг
U09 (U06–U08 — модерация/intake: только пакет промптов, см. ниже), затем U10–U12.

---

## U06 — Moderation v1

**Статус:** не начато

---

## U07 — Moderation safety

**Статус:** не начато

---

## U08 — Client intake

**Статус:** не начато

---

## U09 — Skill registry

**Статус:** выполнено 2026-12-01.

### Факты
- `apps/agent/src/services/workspace/skills.ts`: `filterSkillsForWorkspace(skills, enabled)`, `ALWAYS_ENABLED_SKILLS = ["core"]`, `getEnabledSkillsForChat(chatId)`.
- Семантика: `enabled === undefined` → все skills (legacy 1:1); явный список (даже пустой) → фильтр + `core` всегда.
- `core-agent` (`before_agent_start`) фильтрует `discoverSkills()` по workspace текущего чата через `getSessionContext`; ошибки чтения → все skills (fail open только на «нечего фильтровать», не на доступ).
- Tools: `workspace_skill_list`, `workspace_skill_enable`, `workspace_skill_disable` (owner/admin через `canManage`); `core` отключить нельзя.
- Cleaning доступен по умолчанию: пока в `workspace_skills` нет строк — ограничений нет.

### Что НЕ делали
- Не меняли формат SKILL.md и discovery/format.
- Не делали глобальных изменений для всех чатов: настройка скоупится workspace.
- `/skills` и `collectSkillCommands` не фильтровали (команды остаются глобальными) — осознанно, чтобы не ломать slash-команды.

### Тесты
- `cd apps/agent && GRIHA_OBS=0 npx tsx --test "tests/unit/workspace/skills.test.ts"` → **6 pass / 0 fail**.
- Регрессия: `tests/unit/skill-catalog.test.ts` + `tests/unit/wiring-skill-commands.test.ts` + workspace → **45 pass / 0 fail**.
- `npx tsc -p apps/agent/tsconfig.json --noEmit` → OK; eslint → exit 0.

### Следующий шаг
U10

---

## U10 — Onboarding

**Статус:** выполнено 2026-12-01 (tools; отдельный UI не делали — MVP).

### Факты
- `apps/agent/src/services/workspace/onboarding.ts`: `createWorkspaceHandler`, `bindChatHandler`, `listWorkspacesHandler`, `showWorkspaceHandler`, `normalizeChatId`.
- Tools в `apps/agent/.pi/extensions/workspace/index.ts`: `workspace_create`, `workspace_bind_chat`, `workspace_list`, `workspace_show` + `workspace_topic_policy_set/get/delete` (политика тем из U02 теперь настраивается без SQL).
- ACL: все tools только owner/admin (`canManage`), fail closed без контекста пользователя.
- Валидация chatId: только числовой Telegram id (в т.ч. отрицательный), иначе invalid — защита от опечаток.
- Дубликат имени workspace → invalid с указанием существующего id (без второго workspace).
- Подсказки в ответе: «добавь бота в чат → workspace_bind_chat»; секретов/токенов в выводе нет.
- Группы в forum не конвертируются, боты/токены не создаются, в чужие чаты ничего не пишется.

### Как добавить фирму (5 шагов)
1. Добавить бота в рабочий чат/канал.
2. `workspace_create(name)` → получить id.
3. `workspace_bind_chat(chatId, workspaceId, chatTitle?)`.
4. (опц.) `workspace_skill_enable/disable` для ограничения skills.
5. (опц.) `workspace_topic_policy_set` для правил конкретной темы.

### Тесты
- `cd apps/agent && GRIHA_OBS=0 npx tsx --test "tests/unit/workspace/*.test.ts"` → **40 pass / 0 fail** (create/bind/list/show, deny member, дубликат slug, валидация chatId).
- `npx tsc -p apps/agent/tsconfig.json --noEmit` → OK; eslint → exit 0.

### Следующий шаг
U11

---

## U11 — Obs/metrics

**Статус:** не начато

---

## U12 — Docs/migration/rollback

**Статус:** не начато
