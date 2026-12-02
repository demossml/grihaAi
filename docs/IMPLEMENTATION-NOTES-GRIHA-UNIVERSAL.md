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

**Статус:** ОТЛОЖЕНО (пакет промптов есть, код не реализован).

### Почему
- Автоудаление/мьют в рабочих чатах без dry-run и human confirm — прямой риск ложных банов и конфликтов с сотрудниками; ТЗ требует «dry-run default, human confirm on ban».
- Нет боевого чата, где владелец согласовал бы правила (links/flood/keywords), и нет audit-канала.
- Реализация «на глазок» нарушила бы запрет «не включать жёсткую модерацию на проде без dry-run default».

### Что должно быть перед реализацией
1. Согласованные правила и пороги (владелец).
2. Audit-канал (куда писать каждое действие).
3. Dry-run режим по умолчанию + подтверждение человеком на ban.

Инструкции: `docs/prompts/griha-universal/U06-moderation-v1.md`, `U07-moderation-safety.md`.

---

## U07 — Moderation safety

**Статус:** ОТЛОЖЕНО — зависит от U06. Требования (rate limit, dry-run, confirm, audit) зафиксированы в промпте и в `docs/WORKSPACES.md` (риски).

---

## U08 — Client intake

**Статус:** ОТЛОЖЕНО (пакет промптов есть).

### Почему
- Клиентский intake завязан на forum-topics клиентов и SLA ответа; без пилота это гадание.
- Есть существующие `inbox-triage` / `client-notes-crm`; дублировать их новым сервисом без реального кейса нельзя.
- Требует согласованных правил ПДн (152-ФЗ) и канала эскалации человеку.

Инструкции: `docs/prompts/griha-universal/U08-client-intake.md`.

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

**Статус:** выполнено 2026-12-01 (workspace/digest-события; moderation — отложено вместе с U06).

### Факты
- События: `workspace.created`, `workspace.bound`, `workspace.unbound` (добавлено), `workspace.skill.toggled`, `topic.policy.set`, `owner.digest.sent`, `owner.digest.denied`.
- Payload: только ids/флаги/счётчики (`workspaceId`, `skillId`, `enabled`, `threadId`, `version`, `workspaces`, `hours`). Текста сообщений, имён, токенов нет.
- `owner.digest.denied` пишется без `data` — сам факт отказа, без содержимого сводки.
- `moderation.action.queued/approved/rejected` не реализованы: нет модерации (U06).

### Тесты
- `cd apps/agent && GRIHA_OBS=0 npx tsx --test "tests/unit/workspace/obs-events.test.ts"` → **3 pass / 0 fail** (порядок событий, payload, запрещённые поля `text/rawText/token/apiKey/...`).
- `npx tsc -p apps/agent/tsconfig.json --noEmit` → OK.

### Следующий шаг
U12

---

## U12 — Docs/migration/rollback

**Статус:** выполнено 2026-12-01.

### Факты
- `docs/WORKSPACES.md`: модель данных, precedence (чат → тема → skills → ACL), миграция, 3 варианта отката, «5 шагов добавить фирму», non-goals и таблица рисков.
- `docs/ARCHITECTURE.md`: `workspaces.sqlite` в разделе «Data on disk», ссылка на WORKSPACES, уточнение «несколько workspace внутри одного процесса».
- `README.md`: docs-таблица пополнена WORKSPACES, RESEARCH-GRIHA-UNIVERSAL-SECRETARY, prompts/griha-universal, IMPLEMENTATION-NOTES-GRIHA-UNIVERSAL.
- Модель данных и precedence совпадают с кодом (`WorkspaceService`, `TopicPolicyService`, `skills.ts`, `scope.ts`, `ownerDigest.ts`, `onboarding.ts`).
- Миграция описана честно: `migrateChats` привязывает существующие чаты к `default`; память (`memory.sqlite`) НЕ мигрирована — это non-goal.
- Откат: backup → удаление `workspaces.sqlite` (или снятие extension) → проверка, что правила per-chat работают, cleaning не затронут.

### Проверка ссылок
- Все относительные ссылки в `docs/WORKSPACES.md` ведут на существующие файлы (`RESEARCH-…`, `prompts/griha-universal/`, `IMPLEMENTATION-NOTES-…`).
- `docs/prompts/griha-universal/README.md` уже содержит порядок U00–U12 и non-goals.

---

## Итог серии

| Шаг | Статус |
|---|---|
| U00 | выполнено (инвентаризация, отчёт) |
| U01 | выполнено (workspaces/bindings/skills + миграция) |
| U02 | выполнено (topic policies, merge) |
| U03 | выполнено (scope guard) |
| U04 | выполнено (owner-daily-brief skill) |
| U05 | выполнено (owner_digest tool) |
| U06 | отложено (риск, нужен dry-run/audit) |
| U07 | отложено (зависит от U06) |
| U08 | отложено (нет кейса/ПДн-правил) |
| U09 | выполнено (skill allow-list) |
| U10 | выполнено (onboarding tools) |
| U11 | выполнено (obs без ПДн; moderation-события отложены) |
| U12 | выполнено (docs/migration/rollback) |

### Допущения, зафиксированные без вопросов владельцу
- `ownerUserId` в прод-конфиге отсутствует → bootstrap делает владелец (иначе workspace tools возвращают deny, ничего не ломая).
- Группы в forum не конвертировались; `6.7 Багратиона` остаётся обычной группой, темы доступны в супергруппах (например `ЦЕХ НИКОЛАЕВА`, thread 2).
- Прод не деплоился; прод-медиа не удалялись; секреты не печатались.
- `default OFF` для всего, что может писать в рабочие чаты (модерация/авто-ответы не включались).

### Риски, которые остаются
- Память (`memory.sqlite`) не тегирована workspaceId: изоляция сейчас через текущий chatId + ACL, не через схему памяти.
- Дайджест опирается на архив (`chat_archive`); при выключенном архиве будут нули — это честно, но владельцу нужно знать.


---

## Offline hardening (2026-12-01, без прода)

Полный отчёт — [HARDENING-UNIVERSAL-OFFLINE.md](HARDENING-UNIVERSAL-OFFLINE.md).

- Добавлены инварианты H1: `tests/unit/workspace/integration-invariants.test.ts` (изоляция двух workspace, topic override T1/T2/default, skill allow-list, идемпотентная миграция + unbind не трогает архив, onboarding invalid/duplicate/deny).
- H2: `src/services/moderation/types.ts` — type-only каркас (dryRun/approval/audit/executor), runtime-кода нет; `tests/unit/workspace/no-live-moderation.test.ts` статически запрещает `deleteMessage/restrictChatMember/banChatMember` и импорт Telegram-клиентов в workspace/moderation.
- U06–U08 остаются отложенными: live-модерация без staging, dry-run и audit-канала не пишется.
- H3: полный suite **1847 pass / 0 fail** (401 suite), typecheck 23/23, eslint exit 0, cleaning/vision **115 pass / 0 fail**.
- H5: код ядра не менялся; правки только в тестах/типах.
- Прод не трогали: не было ssh, restart, изменения config, сообщений в рабочие чаты. Коммиты локальные, не запушены.

### Offline hardening — итог прогона (2026-12-01 23:10 MSK)

- HEAD при проверке: `6247184`; `origin/main` совпадал; прод не трогался (нет ssh/restart/config/сообщений в чаты).
- `tests/**/*.test.ts`: **1847 pass / 0 fail** (401 suite).
- `npm run typecheck`: 23/23 задачи OK.
- eslint (workspace, moderation, tests/unit/workspace): exit 0.
- cleaning/vision отдельно: **115 pass / 0 fail**.
- Деплой-инварианты подтверждены: миграция в `try/catch`, extension подхватывается glob, `owner-daily-brief` discovered, live-модерации нет, `chat-setup.json`/session keys не меняются.
- Выкат на Mac Mini описан в [HARDENING-UNIVERSAL-OFFLINE.md](HARDENING-UNIVERSAL-OFFLINE.md) §H6: `git pull --ff-only` (или `/update` при чистом дереве) + рестарт владельцем.

---

## Deploy follow-up: голос и «залипание» на теме (2026-12-02)

После выката на Mac Mini выяснились два продуктовых разрыва, не связанных с workspace-моделью.

### 1. Голосовой ввод (STT)
- `faster-whisper` не был установлен → голосовые не транскрибировались.
- Код: `@griha/stt` теперь выбирает интерпретатор `options.pythonPath` → env `GRIHA_STT_PYTHON` → `python3`;
  при `ENOENT` ошибка содержит подсказку про `GRIHA_STT_PYTHON` (`packages/stt/src/index.ts`).
- `SttOptions.pythonPath` добавлен в `packages/shared-types`.
- Тесты: 3 новых в `packages/stt/src/index.test.ts` (pythonPath, env fallback, понятная ошибка) → пакет **9 pass**.
- Доки: [VOICE-STT-SETUP.md](VOICE-STT-SETUP.md) (venv, env, systemd/launchd, ошибки, пересборка `npm run build -w @griha/stt`).

### 2. Бот «залип» на прошлой теме (ремонт)
- Причина — закреплённый контекст (сессия чата/темы, правила `/rules`, личные заметки/профиль, `config.profile`), а не workspace-код.
- Добавлена `IDENTITY_POLICY` (`core-agent/identity-policy.ts`): универсальный помощник, текущая задача важнее прошлого контекста,
  объясняет «многофункциональный помощник» 3–5 примерами, предлагает `/new` при устаревшем контексте. Вставлена в `before_agent_start`.
- Добавлен tool `delete_client_note` (owner/admin) — удаление «залипших» заметок: `src/services/learning/notes-access.ts` + guard-тесты.
- Доки: [TROUBLESHOOTING-PERSONA.md](TROUBLESHOOTING-PERSONA.md) (`/new`, `/rules list|off|delete`, `/notes`, `/profile`, `config.profile`, `workspace_skill_list`).

### Проверки
- `tests/**/*.test.ts` (agent): **1856 pass / 0 fail** (403 suite).
- `npm test -w @griha/stt`: **9 pass / 0 fail**.
- `npm run typecheck`: 23/23; eslint по затронутым путям: exit 0.
- Прод не трогался; на Mac Mini после `git pull` требуется `npm run build -w @griha/stt` (изменён пакет) и рестарт.
