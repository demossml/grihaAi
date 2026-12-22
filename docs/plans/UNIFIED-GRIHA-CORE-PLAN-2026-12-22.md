# Единое ядро Гриши: аудит и мастер-план (PWA + Telegram)

Дата: 2026-12-22  
Статус: черновик на ревью; код объединения ещё не написан.  
Цель: одно ядро для PWA и Telegram с сохранением сильных сторон обоих контуров и без регрессий.

## 0. Что уже установлено (факты)

### 0.1. Процессы и конфигурация

Прод (`macmini`, `~/.grish-ai`) запускает два независимых процесса:

| Процесс | Роль | Текущий факт |
|---|---|---|
| `griha-api` | PWA + `TurnWorker` + SQLite `secretary.sqlite` | `apps/api/dist/index.js`; работает на `9262622` |
| `griha-ai` | Telegram-бот на `pi-coding-agent` | `apps/agent/src/bot.ts`; работает на `9262622` |

Оба процесса используют `~/.grish-ai/secretary.sqlite` для пользователей, чатов, сообщений, turns и `app_secrets`, но остальные слои расходятся.

### 0.2. Что общее уже сейчас

- `@griha/decision-core`: `buildDecisionPlan`, `DEFAULT_TOOL_MANIFEST` (146 записей), `TOOL_PACKS`, `FORBIDDEN_MODEL_TOOLS`.
- `@griha/secretary-core` и `secretary.sqlite`: users, conversations, messages, app_secrets, часть approvals/usage.
- `@griha/skills`: каталог `SKILL.md`.
- Часть инструментов: `http_request`, `coffee_sales_sellers`, `expense_add`, `expense_list`, `finance_summary`, `invoice_*`, `cron_*`, `memory_search`.
- Модель маршрутизации `auto` использует один и тот же `decision-core`: chat/agent, `allowedTools`, skill, memory plan, approval flag.

### 0.3. Где ядра реально разные

| Слой | PWA (`griha-api`) | Telegram (`griha-ai`) |
|---|---|---|
| Turn loop | `TurnWorker.executeTurn` (`apps/api/src/app/turns/worker.ts`) | `pi-coding-agent` + `TelegramSessionPool` + `.pi/extensions/*` |
| Модели/ключи | `provider_configs` в SQLite; `ProviderService` + `runProviderCall` | `~/.grish-ai/config.json`; `ModelRouter` + `pi.registerProvider` |
| Провайдерский вызов | `packages/providers/src/openai-compatible.ts`, retry/backoff, cooldown, usage | Собственный провайдер `pi-coding-agent` |
| Лимиты провайдера | rpm / dailyTokens / monthlyCostUsd через `ProviderService.checkLimits` | Нет единого `checkLimits`; свои env/бюджеты |
| Usage ledger | `provider_usage` в `secretary.sqlite` | `TelegramUsageLedger` (`QuotaStore`, локальный файл) + опциональный forward в `/api/app/usage/record` |
| Бюджеты | personal daily + group `tokenBudgetDaily`, `reserveBudget` на итерацию, лимиты контекста/вывода 300/600 | `GRIHA_TELEGRAM_DAILY_TOKEN_BUDGET` (если задан), generation budget, delegation budget 32k, workspace budget |
| Инструменты | 19 встроенных `TOOLS` в `worker.ts` | ~146 в `DEFAULT_TOOL_MANIFEST` и десятки extensions; 127 записей manifest отсутствуют в PWA |
| Субагенты | фоновые `jobs` kind `subagent`, до 2 активных, лимит `GRIHA_SUBAGENT_MAX_TOKENS` | `delegate_tasks`, `check_subagents`, `list_subagents`, `steer_subagent`; `DelegationGuard`: maxDepth 3, timeout 120s, budget 32k, maxWorkers 4 |
| Навыки | `discoverSkillsSync` — синхронная копия загрузчика в `context-builder.ts` | `discoverSkills` из `@griha/skills` в `core-agent` |
| Approvals | canonical `app_approvals` в `secretary.sqlite` | `CanonicalApprovalStore` при `GRIHA_CANONICAL_APPROVALS=enforce`, legacy `approvals.sqlite` fallback |
| Approval UX | PWA approval routes / worker resume | Telegram inline approval-gate |
| Память | `SqliteSecretaryMemoryPort` | Shared memory bridge + `memory.sqlite` dual-read, `memory_save`/`memory_search` extensions |
| Streaming/события | SSE `turn_events`, `message.delta`, `message.completed` | pi session + TelegramSessionPool + orchestration/Telemetry |
| Канальная специфика | PWA UI, вложения, голос | Telegram widgets, Mini App, file send, native UX, voice intake, business/communities |

## 1. Найденные реальные расхождения и риски

Приоритет: **P0** — ломает корректность/безопасность; **P1** — ведёт к расхождению PWA/Telegram; **P2** — долг/риск при развитии.

### P0-1. PWA fallback подставляет все инструменты при пустом `allowedTools`

`apps/api/src/app/turns/context-builder.ts:336-340`:

```ts
if (selectedToolNames.length === 0 && mode === "agent" && allowedToolNames) {
  selectedToolNames = [...allowedToolNames].slice(0, budget.maxToolSchemas);
}
```

Прод-подтверждение: turn `t_5453b4075fd88faf` по запросу рейтинга продавцов имел `decisionDomain=finance`, `selectedTools=["invoice_add"]` и ответил «Готово.». Это не только UX-баг: модель получает случайный инструмент вместо нужного.

**Что делать:** убрать fallback; `selectedTools` должен браться только из `decisionPlan.allowedTools`/явного allowlist. Пустой набор — валидное состояние (chat/none), а не повод давать все инструменты.

### P0-2. Два источника провайдеров и моделей

- PWA читает `provider_configs` из `secretary.sqlite` (`apps/api/src/app/providers/service.ts`).
- Telegram читает `~/.grish-ai/config.json` (`apps/agent/src/utils/bootstrap/provider-bootstrap.ts`, `TelegramSessionPool`).

Следствия:
- смена ключа/модели в PWA не меняет Telegram, и наоборот;
- разные механизмы шифрования и валидации ключа;
- `provider_usage` PWA не знает о Telegram-расходах, если не настроен forward;
- недавний фикс `thinking` (`9262622`) исправлен в `@griha/providers` (PWA путь), но не в `pi`-рантайме Telegram.

### P0-3. Usage/budget ledger разделён и не обязательно синхронизирован

- PWA: `provider_usage` + `reserveBudget`/`releaseBudgetReservation`, personal daily и group `tokenBudgetDaily`.
- Telegram: `TelegramUsageLedger` (`QuotaStore`, локальный файл), forward в `/api/app/usage/record` только при заданных `GRIHA_API_URL` и `GRIHA_USAGE_INGEST_TOKEN`.
- В прод-юните `griha-ai` эти переменные/`GRIHA_TELEGRAM_DAILY_TOKEN_BUDGET` не заданы в проверенных drop-in’ах; значит единый бюджет и учёт расходов между каналами не гарантируются.

**Последствия:** Telegram-расходы могут не попадать в `provider_usage`; пользователь может получить разный остаток бюджета в PWA и Telegram; возможен перерасход при параллельных turn’ах.

### P0-4. Approvals имеют canonical и legacy хранилища

- PWA: `app_approvals` в `secretary.sqlite`.
- Telegram: `ApprovalService` читает legacy `approvals.sqlite`; при `GRIHA_CANONICAL_APPROVALS=enforce` использует `CanonicalApprovalStore` как прокси к `secretary.sqlite`.
- `approvals.sqlite` и `secretary.sqlite` реально содержат данные (в проде по 3 записи); fallback остаётся для unmapped пользователей.

**Последствия:** запрос, созданный в одном контуре, может быть не виден/не исполнен в другом; поведение зависит от mapping и флага.

### P1-1. Два загрузчика навыков

Telegram: `discoverSkills` из `@griha/skills`.
PWA: `discoverSkillsSync` — копия парсинга frontmatter в `context-builder.ts:165-207`.

Риск: парсинг `tags`, описаний, вложенностей и порядок будут расходиться; исправление в одном месте не попадёт в другое. PWA также матчит тело навыка по `messageLower.includes(tag)`, а Telegram — через `decisionPlan.skill`/allowlist; это разные правила выбора.

### P1-2. Разные поверхности инструментов и регистрация

- PWA — жёсткий `TOOLS` (19 инструментов) + switch в `executeTool`.
- Telegram — десятки extension’ов; manifest содержит 146 записей, из которых 127 только Telegram.
- Одинаковые имена (`finance_summary`, `expense_add`, `http_request`) реализованы в двух местах с разными деталями.
- В Telegram gateway проверяет `getSessionDecisionPlan` + manifest + scopes; в PWA worker проверяет `allowedToolsForUser`/assignment и `approval` иначе.

Риск: инструмент есть в Telegram, но отсутствует в PWA; `decision-core` не является единым исполняемым контрактом; проверки безопасности дублируются.

### P1-3. Субагенты реализованы двумя способами

- PWA: `/api/app/jobs` kind `subagent`, до 2 активных, `executeJob` вызывает провайдера с `GRIHA_SUBAGENT_MAX_TOKENS`, учитывает личный/чат-бюджет, но нет чат-инструмента `delegate_tasks`.
- Telegram: `multi-agent` extension: `delegate_tasks`/`check_subagents`/`list_subagents`/`steer_subagent`, `DelegationGuard` (depth/timeout/budget/workers), `RealSubAgentRunner`.

Риск: после объединения нужно не потерять ни фоновые jobs PWA, ни интерактивное делегирование Telegram; иначе пользовательские сценарии сломаются.

### P1-4. Telegram-конфиг и env-фрагменты отличаются от PWA

Пример: `GRIHA_COFFEE_STORE_UUID`/`GRIHA_COFFEE_BASE_URL` и `GRIHA_COFFEE_AGENT_SECRET_REF` — в `griha-ai`/расширениях, а PWA-инструмент `coffee_sales_sellers` ищет store через `/stores` и имеет свою логику поиска секрета. Это уже приводило к путанице `agt_` vs `scx_` и требует унификации.

### P1-5. Разные модели хранения/миграции доменов

В Telegram значительная часть данных живёт в legacy SQLite (`finance.sqlite`, `memory.sqlite`, `approvals.sqlite`, `calendar.sqlite`, `commitments.sqlite`, `contacts.sqlite`, и т.д.), часть уже dual-read/dual-write в `secretary.sqlite` (`HybridFinanceService`, `CanonicalApprovalStore`, `SecretaryMemoryBridge`). В PWA основной store — `secretary.sqlite`.

Риск: при объединении нельзя просто «переключить всё на одно хранилище» без миграции и обратной совместимости.

### P1-6. Diagnostics и fallback различаются

- PWA: `turn.empty_response`, `message.delta`, `provider_usage`, retry/cooldown.
- Telegram: `TelegramUsageLedger`, отдельные fallback-сообщения (`TelegramSessionPool.ts`), свой orchestration/telemetry.

Риск: один и тот же сбой виден в одном контуре и не виден в другом.

### P2. Дублирование и старые флаги

- `GRIHA_DECISION_ROUTER=shadow|enforce` работает в PWA (`context-builder`) и Telegram (`gateway` extension) по-разному: в PWA plan влияет на выбор инструментов/режима, в Telegram gateway блокирует незарегистрированные/неразрешённые инструменты.
- `packages/skills/skills/coffee-external-api/SKILL.md` на момент аудита лежал вне git; после ревью его надо закоммитить отдельно.

## 2. Целевая архитектура (рекомендуемый вариант)

### Вариант A — **общее ядро как пакет, два channel-adapter’а** (рекомендуется)

Сохраняем два процесса на первом этапе, но выносим общую логику в `@griha/core` (или набор core-пакетов) и оставляем каналам только транспорт/UI:

```text
                 ┌─────────────────────────────┐
Telegram adapter │  @griha/core (kernel)       │  PWA adapter
(pi extensions,  │  decision/routing           │  (HTTP/SSE,
 widgets, voice) │  turn/orchestration         │   attachments)
       └────────>│  provider gateway           │<────────┘
                 │  tool registry + policy     │
                 │  budgets/usage ledger       │
                 │  approvals/effects          │
                 │  skills loader              │
                 │  delegation/subagents       │
                 │  memory ports               │
                 └──────────────┬──────────────┘
                                │
                    единый канонический store
                  (secretary.sqlite + миграции)
```

Ключевые правила:

1. **Один ProviderGateway** для обоих контуров: `provider_configs`/единый ключ/модели, лимиты, retry/cooldown, usage, thinking-политика.
2. **Один BudgetService**: personal daily, conversation/group daily, provider limits; резервирование и списание в одном месте; Telegram-пользователи маппятся через `telegramId` (это уже есть в `users`).
3. **Один ToolRegistry + ToolSpec**: имя, схема, risk, scopes, ownerScope, каналы, approval, idempotency. PWA-инструменты и Telegram `pi` extensions подключаются как адаптеры к одному контракту; aliases сохраняются.
4. **Один SkillLoader** (использовать `@griha/skills`, убрать `discoverSkillsSync`).
5. **Один Approval/Effect слой**: canonical `app_approvals`, legacy — только адаптер на время миграции; одинаковые TTL/actionHash/idempotency.
6. **Один Subagent API**: `DelegationService` с guard limits; PWA jobs и Telegram `delegate_tasks` — два фасада над одним менеджером.
7. **Один DecisionPlan**: убрать fallback all-tools; `decision-core` — единственный источник режима/инструментов/approval/памяти.
8. **Каналы остаются разными** в UI/транспорте: Telegram widgets/voice/files; PWA web UI/SSE/attachments. Это не дублирование ядра.

### Почему не вариант B (один процесс) сразу

Один оркестратор-сервис на оба канала — привлекательнее по эксплуатации, но выше риск: придётся переносить `pi`-сессии, extensions, streaming и Telegram-виджеты до того, как стабилизированы контракты. Это можно сделать после того, как вариант A отработает 2 релиза без регрессий.

### Вариант B — один оркестратор-сервис

Один процесс владеет turn-loop/провайдерами/бюджетами/инструментами; PWA и Telegram — только входы. Плюс: единая память/счётчики/очереди. Минус: самый большой blast radius, требует переписать Telegram runtime.

### Вариант C — поглощение одного контура другим

`pi` как ядро с API-адаптером или PWA-worker как ядро с Telegram-адаптером. Отклоняется как основной: потеря богатых Telegram extensions в первом случае либо потеря контроля PWA/безопасности во втором.

**Решение к утверждению:** начинать с варианта A; вариант B — отдельное решение после стабилизации.

## 3. Контракты ядра (что должно стать единым)

1. **DecisionPlan** — `mode`, `allowedTools`, `skill`, `memoryPlan`, `approval`, `trace`; итог `selectedTools` никогда не расширяется скрытым fallback’ом.
2. **ProviderCall** — `{config, role, model, messages, tools, maxTokens, temperature}` → `{text, toolCalls, usage, costUsd, model}`; лимиты/retry/cooldown/usage — внутри.
3. **BudgetReservation** — `reserve({scope, budget, tokens, conversationId})` → `{id}` / отказ; `commit/release`; единый ключ tenant/user/conversation.
4. **ToolSpec** — `name`, `description`, `parameters`, `risk`, `write`, `scopes`, `channels`, `requiresApproval`, `aliases`, `ownerScope`.
5. **Approval** — `create`, `verify(actionHash)`, `consume`, `expire`; TTL, actor, chat/user scope; canonical store.
6. **Skill** — `name`, `description`, `tags`, `path`, `body`, `enabled`; загрузка/фильтрация/приоритет — только через `@griha/skills`.
7. **Delegation** — `delegate({tasks, parent, budget, limits})`, `status`, `cancel`; guard: depth/timeout/tokens/workers.
8. **UsageRecord** — `source` (pwa/telegram/subagent), `providerConfigId`, `model`, `input/output/cache tokens`, `cost`, `estimated`, `turnId/jobId`; единый ledger.
9. **Event** — `turn.started`, `message.delta`, `tool.*`, `approval.*`, `turn.empty_response`, `turn.failed`, `done`; одинаковые имена/поля или явный маппинг канала.

## 4. План миграции без поломок

### Волна 0. Страховка и baseline (без изменения поведения)

- Снять бэкапы `secretary.sqlite` и legacy SQLite (`approvals.sqlite`, `memory.sqlite`, `finance.sqlite`, `chat-policy.sqlite`).
- Зафиксировать прод-HEAD, env-drop-ins, флаги, состояние сервисов, ключевые метрики.
- Добавить/зафиксировать parity-тесты: одинаковый запрос в PWA и Telegram → одинаковый `DecisionPlan` (mode/allowedTools/approval).
- Зафиксировать контрактные тесты для `ProviderGateway`, `BudgetService`, `ToolRegistry`, `SkillLoader`, `DelegationGuard`.
- **Gate:** baseline зелёный; без этого не начинать изменения.

### Волна 1. Единые провайдеры, ключи и usage

- Выбрать canonical хранилище провайдеров: `provider_configs` в `secretary.sqlite`.
- Сделать адаптер чтения legacy `config.json` (Telegram) → та же модель/ключ; миграция ключа с проверкой расшифровки.
- Перевести Telegram-вызовы провайдера через общий `ProviderGateway` (или явный proxy-адаптер `pi` с теми же лимитами/usage).
- Настроить `GRIHA_API_URL`/`GRIHA_USAGE_INGEST_TOKEN` для forward Telegram usage в API-ledger, если оставляем локальный ledger на переходный период.
- Единый `BudgetService`: personal/group/provider limits; для Telegram маппинг `telegramId → user.id`; проверить двойное списание и гонки.
- **Gate:** PWA и Telegram пишут usage в один ledger; бюджеты блокируют одинаково; ключ/модель меняются из одного источника; rollback — вернуть legacy-адаптер чтением конфига.

### Волна 2. Единый DecisionPlan и исправление P0-1

- Убрать fallback всех инструментов в `context-builder.ts`.
- Перевести PWA и Telegram на один и тот же `selectedTools`/approval из `DecisionPlan`.
- Убедиться, что Telegram gateway и PWA worker используют один и тот же `ToolRegistry`/manifest; несовместимые имена — через aliases.
- **Gate:** parity-тесты на 10–15 сценариев (chat, finance, coffee rating, http_request, memory, approval, group); прод-turns: `selectedTools` совпадает с планом.

### Волна 3. Единый ToolRegistry + Skills + Approvals

- Зарегистрировать PWA `TOOLS` и Telegram extensions через общий `ToolSpec`; вынести общие проверки scopes/approval/idempotency в ядро.
- Удалить `discoverSkillsSync`; использовать `@griha/skills` в обоих контурах; один формат `tags`/фильтра.
- Canonical approvals: `secretary.sqlite`; legacy `approvals.sqlite` — read-only адаптер; проверить `GRIHA_CANONICAL_APPROVALS=enforce` и unmapped пользователей.
- **Gate:** запрос approval, созданный в PWA, виден/подтверждается в Telegram и наоборот; skills одинаково подхватываются; инструменты Telegram доступны через единый реестр.

### Волна 4. Единые субагенты и фоновые задачи

- Вынести `DelegationGuard`/limits в ядро; сделать `DelegationService`.
- PWA `/api/app/jobs` kind `subagent` и Telegram `delegate_tasks/check_subagents` — фасады над одним менеджером; usage/budget общие.
- **Gate:** фоновый subagent PWA и Telegram-делегирование используют одни лимиты; отмена, таймаут, глубина, бюджет проверены fault-тестами.

### Волна 5. Turn orchestration, streaming и очистка

- Вынести общий turn-loop/orchestration в `@griha/core`; каналы — адаптеры событий/SSE/Telegram.
- Удалить дублирующие fallback’и, старые адаптеры и фичефлаги только после 2 стабильных релизов.
- **Gate:** PWA SSE и Telegram ответы/стриминг не регрессируют; rollback на предыдущий релиз проверен на staging.

## 5. Тестовый и приёмочный контур

### Обязательные тесты

1. **Contract tests:** ToolSpec, ProviderGateway, BudgetService, SkillLoader, DelegationGuard, ApprovalService.
2. **Parity matrix:** для каждого сценария `chat/agent`, `allowedTools`, `selectedTools`, `approval`, `budget`, `skills`, `memory` — PWA vs Telegram.
3. **Provider fault injection:** 429/Retry-After, cooldown, timeout, stream error, empty response, thinking/max_tokens.
4. **Tool/Approval tests:** дубликат tool_call (idempotency), отклонённый/истёкший approval, actionHash mismatch, cancellation.
5. **Budget tests:** личный/групповой/provider limits; параллельные turn’ы; subagent budget; двойное списание.
6. **Migration tests:** копия прод-БД + legacy SQLite; чтение старых данных после миграции; откат.
7. **E2E smoke:** PWA-ответ, Telegram-ответ, coffee_sales_sellers, http_request с `secretRef`, approval-сценарий, usage после каждого деплоя.

### Canary и метрики

- Метрики: `provider_usage` по источникам, число `turn.failed`/`turn.empty_response`, latency p95, 429/cooldown, ошибки tool, доля отказов approval, расхождения budget.
- Canary: сначала owner-личка обоих каналов → тестовый групповой чат → Telegram-группы → все пользователи.
- Критерий остановки: рост ошибок, расхождение usage/бюджета, потеря истории/одобрений, падение parity-тестов.

### Rollback

- Каждая волна имеет feature flag и обратный путь:
  - провайдеры: legacy `config.json` adapter;
  - бюджеты: старый ledger/путь, но с запретом двойного списания;
  - tools: старый `TOOLS`/gateway;
  - approvals: legacy read-only fallback;
  - orchestration: вернуть старый worker/pi-путь.
- Rollback проверяется до canary, а не после инцидента.

## 6. Открытые решения для владельца

1. **Форма ядра:** начинаем с варианта A (`@griha/core` + два процесса) или сразу B (один оркестратор)? Рекомендация: A.
2. **Канонический runtime инструментов:** сохраняем `pi` extensions за адаптером или переносим их логику в PWA-паттерн? Рекомендация: сохраняем расширения, оборачивая в `ToolRegistry`.
3. **Единый store:** считать `secretary.sqlite` каноном для core-сущностей (providers, budgets, approvals, secrets, usage, skills) и мигрировать legacy SQLite волнами? Рекомендация: да.
4. **Бюджетная политика:** переносим PWA-модель (personal/group/provider) как основную, Telegram env-бюджет оставляем как legacy-override? Рекомендация: да, с явной миграцией значений.
5. **Объём PWA-инструментов:** даём ли сразу все 146 инструментов или только приоритетные (finance, coffee, memory, reminders, http, approvals), остальные — через адаптер/по мере готовности? Рекомендация: приоритетные сейчас, остальные волнами.
6. **Окна миграции:** допустим ли canary с временными расхождениями между каналами и кто утверждает rollback?

## 7. Критерий готовности плана

План считается готовым к реализации, когда:

- утверждена архитектура (вариант A/B/C) и список канонических сущностей;
- закрыты вопросы из §6;
- под каждую волну есть tests, feature flag, rollback и acceptance criteria;
- нет открытых P0-рисков без митигации;
- есть владелец, порядок деплоя и критерии остановки canary.

После утверждения этого документа следующим шагом будет **волна 0**: бэкапы, baseline-метрики и parity-тесты. Код объединения без утверждения плана не меняем.
