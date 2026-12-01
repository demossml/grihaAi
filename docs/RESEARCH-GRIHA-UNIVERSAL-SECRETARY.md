# Griha → универсальный multi-workspace секретарь

> **Статус:** research + архитектурный план (Фаза A). Код прода не менялся.
> **Дата:** 2026-12-01. **Репозиторий:** `demossml/grihaAi`, `main`.
> **Связанные документы:** [`TELEGRAM-BOT.md`](TELEGRAM-BOT.md), [`SECRETARY.md`](SECRETARY.md), [`SKILLS.md`](SKILLS.md), [`RESEARCH-COFFEE67-OPS-BOT.md`](RESEARCH-COFFEE67-OPS-BOT.md).

---

## 1. Executive summary

Griha уже является **одним ботом на много чатов**: `chat_id` и `message_thread_id` участвуют в session key, правила и архив скоупятся по чату, а skills подключаются без переписывания ядра. Но между «много чатов» и «много фирм» есть разрыв: **нет сущности Workspace**, нет per-topic policy, нет реестра включённых skills и нет гарантированной изоляции памяти между контурами.

Предлагаемая модель — **Workspace (фирма) → Chat bindings → Topic policies → Skills enabled → Memory scope**. Она добавляется поверх существующих `chat_id`, не ломая сессии, правила и cleaning-skill. Вертикали (уборка, закупки, клиентский intake, модерация) остаются **skills + policy packs**, а не новыми агентами.

**Что строим внутри Griha:** реестр workspace/чатов, topic policy override, реестр skills, owner-only digest, дневной план, moderation queue (dry-run default), intake-tickets.
**Что не делаем:** переписывание ядра, отдельный бот на каждую фирму, LangGraph/CrewAI «по привычке», auto-ban без человека, cross-tenant memory.

---

## 2. As-is Griha

| Область | Как сейчас | Файлы |
|---|---|---|
| Сессии | `tg:{uid}:{chat}[:t:{thread}]`; изоляция по пользователю/чату/теме | `apps/agent/.pi/extensions/telegram-bot/session-key.ts`, `TelegramSessionPool.ts` |
| Темы | `message_thread_id` из message/reply; ответ в ту же тему | `telegram-bot/threads.ts`, `normalizer.ts`, `TelegramBridge.ts` |
| Политика | hard/soft правила, scope `global|chat`; prefilter в коде | `user-rules/UserRulesService.ts`, `prefilter.ts`, `chat-policy.ts` |
| Онбординг | `chat-setup.json`, silent-until-configured, пресеты | `chat-setup/ChatSetupService.ts`, `RulePresets.ts` |
| Секретарь | тихий архив, напоминания MSK, роли участников | `src/services/reminders/*`, `src/services/secretary/participants.ts` |
| Skills | `SKILL.md` discovery, инъекция в system prompt | `packages/skills/*`, `core-agent/index.ts` |
| Cleaning | skill + `cleaning_check` + `cleaning.sqlite` + retention | `src/services/cleaning/*`, `packages/skills/skills/cleaning-check` |
| ACL | `users.json` (owner/admin/user/blocked), `aclMode` | `src/services/UsersService.ts` |
| Архив/расходы | `documents.sqlite`, chat-scoped | `src/services/documents/*` |
| Память | глобальная `memory.sqlite` (`project_id`/`bot_id`), **не подключена в Telegram-субсессии** | `sqlite-rag-memory/*`, `TelegramSessionPool.ts` (`SUB_SESSION_EXTENSIONS`) |
| Наблюдаемость | JSONL obs, `telegram_*` метрики | `packages/observability`, `telegram-bot/metrics.ts` |
| Cron | jobs + Telegram delivery + thread | `cron/CronService.ts`, `runtime/automation/*` |

### 2.1 Что уже хорошо для multi-workspace

- Один процесс/бот обслуживает много групп; данные чата не пересекаются в `documents.sqlite` (все запросы по `chat_id`).
- Session key уже учитывает тему; `/new` сбрасывает только свою тему.
- `group_history`/`group_recent`/`group_report` проверяют доступ к чату, а `groups_compare` — fail-closed по каждому chatId.
- Skills — данные, а не код: новая вертикаль = `SKILL.md` (+ tool, если нужен side-effect).

### 2.2 Ограничения

- Нет Workspace: нельзя сказать «эти 3 группы — фирма A, эти 2 — фирма B».
- Policy — per chat; нельзя «в теме Уборка автоответ, в теме Клиенты только @».
- Нет реестра «какие skills включены в этой фирме»; в prompt попадают все 29+ skills.
- Память глобальная по `project_id`, но Telegram-субсессии её не используют; cross-chat tools ограничены ACL, а не workspace.
- Нет модерации каналов/групп, нет intake-tickets, нет owner-digest.

---

## 3. Мировые паттерны

### 3.1 Multi-tenant Telegram

- **Один бот — много чатов.** Telegram Bot API не даёт «tenant»-сущности: бот получает `chat.id`, `message_thread_id` и должен сам скоупить данные. Managed bots / Business Bots — это про управление ботами и бизнес-аккаунты, а не про изоляцию фирм ([core.telegram.org/bots/features](https://core.telegram.org/bots/features)).
- **Изоляция — в приложении.** Паттерн: `tenant_id`/`workspace_id` в каждой строке данных + проверка на входе, а не отдельный токен на клиента. Отдельный бот/токен нужен только при юридическом требовании отдельного бренда.
- **Privacy mode.** Бот в группе по умолчанию видит только команды/reply; для архива/модерации privacy mode нужно выключить у BotFather. Это операционное требование, не код.

### 3.2 Topic-as-session

- Telegram-форумы дают `message_thread_id`; бот отвечает в тот же thread ([Bot API `Message`](https://core.telegram.org/bots/api#message)).
- Паттерн «тема = контекст»: каждая тема — отдельная сессия/история, а policy может быть на чат или на тему. В Griha уже есть session-per-topic; не хватает **policy-per-topic**.
- Клиентский support: одна тема на клиента/тикет, ответы в теме, закрытие темы = закрытие тикета. Это дешевле отдельного helpdesk и использует нативный UI Telegram.

### 3.3 Moderation stacks

- **Shieldy** ([github.com/1inch/shieldy](https://github.com/1inch/shieldy)): капча/ограничения, report-chat для ошибок, admin id; анти-спам как отдельный бот.
- **Rose** (rosebot.me) и **Combot** (combot.org): правила, фильтры ссылок/слов, throttling, мьюты, лог-канал.
- Общие принципы: least privilege (`can_delete_messages`, `can_restrict_members` только при необходимости), **лог-канал/audit**, throttle, dry-run, человек подтверждает бан. Не «бот-судья» без апелляции.

### 3.4 Orchestration

- **Skills + router достаточно**, пока задача — один вертикальный срез с tool-calls и правилами. Griha уже так работает.
- **Graph/crew нужен**, когда есть durable multi-step процесс с ветвлениями, ретраями, human-gates и параллельными исполнителями (например, intake → квалификация → несколько отделов → SLA). Тогда лучше маленький state machine/Workflow, а не LangGraph/CrewAI «по умолчанию».
- Решение: не тащить фреймворк, пока не доказана дыра. Для модерации/интейка хватит таблиц + очередей + cron.

---

## 4. Целевая модель данных

```text
Workspace (фирма)
  ├─ ChatBinding (chat_id → workspace_id, title, type)
  ├─ TopicPolicy (chat_id + thread_id → rule overrides)
  ├─ WorkspaceSkill (workspace_id + skill_id → enabled/config)
  └─ MemoryScope (workspace_id / chat_id / thread_id)
```

### 4.1 `workspaces.sqlite` (новая БД)

| Таблица | Поля |
|---|---|
| `workspaces` | `id`, `name`, `slug`, `status`, `created_at`, `updated_at` |
| `chat_bindings` | `chat_id PK`, `workspace_id`, `chat_title`, `chat_type`, `bound_at` |
| `topic_policies` | `chat_id`, `thread_id`, `rules_json`, `version`, `updated_at` (PK chat+thread) |
| `workspace_skills` | `workspace_id`, `skill_id`, `enabled`, `updated_at` (PK workspace+skill) |

- `default` workspace создаётся миграцией; все существующие `chat-setup` чаты биндятся в `default`.
- Session key **не меняется** (`tg:uid:chat:t:thread`) — workspace резолвится из binding на ходе.
- Topic policy — **override поверх chat rules**: пустой = поведение 1:1 (per-chat contract сохраняется).

### 4.2 Память

- `sqlite-rag-memory` уже имеет `project_id`/`bot_id`; workspace можно маппить на `project_id = workspace:<id>`.
- Telegram-субсессии память не используют (`SUB_SESSION_EXTENSIONS`), поэтому основной риск утечки — cross-chat tools и TUI. Guard: owner-only для cross-workspace, chat-scope для участников.
- Полная миграция памяти — отдельный шаг (U03), не блокирует workspace/policy.

### 4.3 Модерация и intake

- `moderation_actions` (`id`, `workspace_id`, `chat_id`, `message_id`, `action`, `reason`, `actor`, `status`, `created_at`) — audit log.
- `intake_tickets` (`id`, `workspace_id`, `chat_id`, `thread_id`, `status`, `summary`, `requester`, `assignee`, `created_at`).
- Side-effects (`deleteMessage`, `restrictChatMember`) — только через approval/human-confirm; dry-run default.

---

## 5. Матрица сценариев

| Сценарий | Статус | Что есть | Чего не хватает |
|---|---|---|---|
| Дневной план владельца (голос/текст) | **частично** | commitments, reminders, calendar, voice STT | единый skill/поток «план → задачи/напоминания → вечерняя сверка» |
| Multi-firm isolation | **частично** | chat-scoped archive/expenses; ACL | Workspace entity, binding, workspace guard |
| Channel censor | **нет** | — | rules engine, delete/restrict queue, audit channel, dry-run |
| Client intake | **нет** | — | ticket model, topic-per-client, escalation |
| Ops vertical (cleaning) | **есть** | skill + tool + retention | per-workspace enable (реестр skills) |
| Cross-chat owner digest | **частично** | `groups_compare`, `group_report` | owner-only digest по workspace, counts-only |

---

## 6. Угрозы

1. **Утечка между фирмами**: общий `memory.sqlite`, cross-chat tools, один `groups_compare`. Митигация: workspace binding + guard; «нет binding → default, не чужой workspace».
2. **Ложный бан**: модерация удаляет/ограничивает по правилу. Митигация: dry-run, throttle, human confirm, audit, appeal.
3. **Rate limit Telegram**: массовые удаления/рассылки. Митигация: per-chat queue, 429 retry_after, лимиты действий в минуту.
4. **152-ФЗ**: фото/ПДн клиентов. Митигация: retention, no cross-tenant, owner-only digest, no raw text in logs.
5. **Prompt injection** с фото/подписи/OCR: уже есть `sanitizeForAgent`/injection scan; новые tools не должны исполнять инструкции из контента.
6. **Права администратора**: delete/restrict требуют прав; без прав — только report/queue.

---

## 7. Рекомендация архитектуры

**Строить внутри Griha:**

1. `WorkspaceService` (SQLite) + миграция существующих чатов в `default`.
2. `TopicPolicyService` (override поверх chat rules).
3. `WorkspaceSkillService` + фильтрация skills в `core-agent`.
4. `owner_digest` (owner/admin, counts-only) и `daily-brief` skill.
5. Moderation queue с dry-run (отдельные U06–U07), intake (U08).
6. Obs-события на workspace-действия.

**Не делать:**

- не переписывать Telegram-ядро и session key;
- не заводить отдельный бот на каждую фирму;
- не тащить LangGraph/CrewAI;
- не включать auto-ban и cross-tenant memory;
- не обещать «вечный автоответчик» — эскалация человеку обязательна.

---

## 8. Серия промптов U00–U12

Исполняемый пакет: [`prompts/griha-universal/`](prompts/griha-universal/README.md).

| ID | Цель |
|---|---|
| U00 | Инвентаризация multi-chat capacity (лимиты, session key, policy scope) |
| U01 | Workspace/Org модель + миграция без ломки chat_id |
| U02 | PolicyPack: policy per chat + per topic (default per chat) |
| U03 | Memory isolation: запрет утечки между workspace/topic |
| U04 | Owner Daily Brief skill (диктовка → tasks/reminders, MSK) |
| U05 | Cross-chat owner digest (owner-only, без ПДн) |
| U06 | Moderation skill v1 (links/flood/keywords), queue, audit |
| U07 | Moderation safety: rate limits, dry-run, human confirm |
| U08 | Client-intake skill: request → ticket → optional topic |
| U09 | Skill registry: enable skills per workspace/chat |
| U10 | Onboarding wizard: добавить канал/фирму без SQL |
| U11 | Obs/metrics: per-workspace volume, mod actions, escalations |
| U12 | Docs + migration guide + rollback |

Критерии приёмки и «не делать» — в каждом файле пакета.

---

## 9. Библиотеки и инструменты

| Нужда | Решение | Обоснование |
|---|---|---|
| Multi-tenant данные | **существующий SQLite + workspace_id** | уже есть better-sqlite3, миграции, тесты |
| Topic routing | **существующий `message_thread_id`** | не нужен новый фреймворк |
| Moderation | **свой queue + Bot API** | Shieldy/Rose — референсы, не зависимость |
| Orchestration | **skills + rules + cron** | graph/crew не доказали дыру |
| Memory scope | **`project_id`/`workspace_id`** | уже есть в `memory.sqlite` |
| Observability | **`@griha/observability`** | уже пишет JSONL |
| Web/LLM | существующие провайдеры | не добавлять SDK без нужды |

**Не добавляем** LangGraph, CrewAI, отдельную БД, Redis, очередь — пока нет измеренной необходимости.

---

## 10. Open risks / non-goals

- **Non-goal:** глубокая интеграция Sixth Cup (касса/склад) — backlog.
- **Non-goal:** auto-ban без человека; «бот-судья».
- **Non-goal:** отдельный бот/токен на каждую фирму.
- **Non-goal:** per-workspace модель/провайдер LLM в первой волне.
- **Risk:** 6.7 — обычная group, темы недоступны без конвертации.
- **Risk:** ownerUserId не задан на проде; owner-функции требуют bootstrap.
- **Risk:** модерация требует прав администратора и может ошибаться; только dry-run сначала.
- **Risk:** 152-ФЗ и хранение фото — retention/consent обязательны.

---

*Документ — research. Реализация — по пакету [`prompts/griha-universal/`](prompts/griha-universal/README.md), начиная с U00.*
