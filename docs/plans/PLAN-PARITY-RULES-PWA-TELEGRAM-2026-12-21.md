# План: одинаковые правила для Telegram и PWA «Гриша-Секретарь»

**Дата:** 2026-12-21
**Связанные документы:**
- [Аудит Telegram-инструментов](../audit/AUDIT-TELEGRAM-TOOLS-2026-12-21.md)
- [План исправления Telegram-инструментов и AgentDecisionCore](./PLAN-FIX-TELEGRAM-TOOLS-ROUTER-2026-12-21.md)

**Цель:** чтобы Telegram-бот и PWA (`/app/`) были двумя интерфейсами одного секретаря, а не двумя разными ассистентами. Один и тот же запрос должен одинаково выбирать навык, инструменты, память, финансовый ledger, approval-политику и права доступа независимо от канала.

---

## 1. Главный принцип

Оба канала должны использовать **один decision-слой и один доменный слой**:

```text
Telegram message                         PWA message
       │                                      │
       └──────────────┬───────────────────────┘
                      ▼
        SessionContext: tenant / user / chat / workspace / role / channel
                      │
                      ▼
             @griha/decision-core
     intent → skill → memory plan → tools → approval → budget
                      │
                      ▼
          Shared domain services / Repository
  MemoryService · TaskReminderService · FinanceService · PolicyService
                      │
                      ▼
           Channel Tool Adapter (тонкий)
   Telegram: pi tools / inline approval · PWA: TurnWorker / approval UI
                      │
                      ▼
              Audit + DecisionTrace
```

**Что нельзя:** держать отдельную логику выбора инструментов/памяти в `core-agent` для Telegram и отдельную в `context-builder`/`worker` для PWA. Канал должен решать только:
- как принять сообщение/файл/голос;
- как показать approval и ответ;
- как выполнить транспортный вызов.

Всё остальное - общее.

---

## 2. Что уже есть и что это значит

### Уже есть
- `packages/decision-core`: детерминированный `buildDecisionPlan()` - intent, skill, memory plan, allowedTools, approval, budget, trace.
- `apps/api/src/app/turns/context-builder.ts`: PWA уже получает `decisionPlan`.
- `apps/api/src/app/turns/worker.ts`: PWA использует `selectedToolNames` из плана.
- `apps/agent/.pi/extensions/core-agent`: Telegram строит план на turn и умеет `/why`.
- `gateway`: блокирует forbidden tools и manifest-инструменты вне плана.
- Частично закрыты ownership/ACL, approval, финансовая валидация и scoped memory/cron.

### Чего ещё не хватает для полного паритета
1. PWA и Telegram всё ещё используют разные хранилища памяти (`secretary.sqlite` vs `memory.sqlite` + group memory).
2. Финансы Telegram раздвоены (`finance.sqlite` vs `documents.sqlite`), а PWA-финансовых tools пока нет.
3. В PWA нет полного набора тех же tools, что в Telegram (финансы, cron, group/workspace memory, календарь и т.д.).
4. Manifest `decision-core` покрывает не все 156 Telegram-инструментов; legacy-дубли ещё не удалены.
5. Policy/approval нужно применять в одном месте для обоих каналов, а не только в отдельных tools.
6. Нет обязательного goldеn-теста «одна фраза → одинаковый план в Telegram и PWA».

---

## 3. Как это будет работать на примерах

### Пример 1: «Запиши расход 450 рублей на кофе»
Оба канала:
1. `DecisionCore` определяет `domain=finance`, `action=expense.record`.
2. Skill: `expenses`.
3. Memory plan: читает `session`, `profile`, `personal` (top-K), `domain` (finance); не тащит весь архив.
4. Tool plan: canonical `expense_add`; в Telegram/PWA адаптер маппит его в доступный tool канала.
5. Approval: запись расхода не требует approval (если policy workspace не требует иного).
6. Пишет в **один** finance ledger с полями `tenant/user/chat/workspace`.
7. Возвращает одинаковую сумму/категорию/ссылку на запись.

### Пример 2: «Сколько я потратил за месяц?»
Оба канала:
1. `finance / expense.summary`.
2. `finance_summary` + `expense_list`.
3. Один ledger, итоги **по валютам** (`RUB`, `USD` раздельно), без смешивания.
4. Одинаковый период/таймзона/формат ответа.

### Пример 3: «Оплати счёт invoice-1»
Оба канала:
1. `finance / invoice.pay`; approval `required=true`.
2. Модель **не видит** `approval_grant/deny/consume/policy_set`.
3. Создаётся approval-запрос, привязанный к `actor + action + args + invoiceId`.
4. Пользователь подтверждает:
   - в Telegram - inline-кнопкой;
   - в PWA - карточкой approval.
5. Только после этого tool вызывает `consumeActionForActor()` и меняет статус счёта.
6. Повторное использование approval отклоняется.

### Пример 4: «Запомни, что я люблю кофе по утрам»
Оба канала:
1. `memory / memory.write`.
2. В личном чате - scope `personal:{user}`; в группе - `group:{chat}` при явном решении/подтверждении.
3. Пишется в единый `MemoryService`, а не в три разных SQLite-файла.
4. В PWA и Telegram поиск памяти возвращает один и тот же результат.

### Пример 5: «Напоминай каждое утро в 9 делать зарядку»
Оба канала:
1. `reminder / reminder.schedule`.
2. Skill: `commitment-tracking`.
3. Canonical tool: `cron_create`; scope `personal:{user}` или `group:{chat}`.
4. Напоминание хранится в едином `TaskReminderService`, доставка - через `NotificationDispatcher` (Telegram/Web Push).

---

## 4. Единый контракт `DecisionPlan`

Уже есть базовый тип. Для паритета фиксируем его как версионированный контракт:

```ts
interface DecisionPlan {
  routerVersion: string;
  intent: { domain; action; confidence; reasons };
  mode: "chat" | "agent";
  skill: { id; reason } | null;
  allowedTools: string[];        // canonical names, resolved per channel
  toolset: string[];
  memoryPlan: {
    read: MemoryReadRequest[];
    write: MemoryWriteRequest[];
    budget: { recent: number; summary: number; memory: number; structured: number };
  };
  approval: { required: boolean; action?: string; reason: string };
  output: { format: "text" | "short_text" | "file"; maxOutputTokens: number };
  trace: DecisionTrace;
}
```

Правила:
- `allowedTools` всегда канонические имена; канальный адаптер превращает их в свои реальные tools через manifest aliases.
- `FORBIDDEN_MODEL_TOOLS` (`approval_grant`, `approval_deny`, `approval_consume`, `policy_set`, `expense_policy_set`, `tool_authorize`) не попадают в план никогда.
- Если модель вызывает tool вне `allowedTools` или forbidden tool - gateway канала блокирует вызов и пишет audit.
- В `turn.started` / trace сохраняется `decisionPlan` без секретов и без полного текста пользователя.

---

## 5. Единый Tool Manifest

Расширить `DEFAULT_TOOL_MANIFEST` до всех существующих инструментов обоих каналов.

Каждая запись:

```ts
interface ToolManifestEntry {
  name: string;                 // canonical
  aliases: string[];            // telegram/pwa legacy names
  domain: Domain;
  toolset: string;
  channels: Array<"telegram" | "pwa">;
  risk: "low" | "medium" | "high";
  scopes: string[];
  requiresApproval: boolean;
  ownerScope: "personal" | "chat" | "workspace" | "system";
  deprecatedAliasOf?: string;
}
```

Правила:
- Один смысл - один canonical tool. Например:
  - `expense_add` ← alias `secretary_record_expense`;
  - `finance_summary` ← alias `expenses_sum`;
  - `memory_save` ← alias `memory_add`;
  - `reminder_create` ← alias `group_reminder_add`/`commitment_add` там, где это допустимо.
- Дубли не удаляем сразу: сначала помечаем `deprecatedAliasOf`, затем после миграции скрываем из `allowedTools` и из system prompt.
- В Telegram manifest строится из существующих `pi.registerTool`, в PWA - из `TOOLS`/адаптеров `TurnWorker`.
- Если у канала нет tool для нужного canonical действия, router возвращает пустой `allowedTools` и команда получает понятный отказ, а не молчаливое выполнение не тем tool.

---

## 6. Общий доменный слой

### 6.1 `MemoryService`
Единый сервис/репозиторий для:
- профиля пользователя (`profile`);
- личных фактов/предпочтений (`personal`);
- групповых решений/follow-up (`group`);
- workspace-заметок (`workspace`);
- диалоговых summary (`dialogue`);
- доменных структурированных данных (`domain`).

Обязательные поля: `tenantId`, `userId`, `chatId?`, `workspaceId?`, `scope`, `kind`, `sourceChannel`, `sourceMessageId?`, `status`, `embedding`, `updatedAt`.
Правила:
- читать только в пределах разрешённых scope;
- запись `personal` не видна другим пользователям;
- запись `group` видна только участникам чата;
- секреты/пароли/карты не сохраняются;
- удаление/изменение текста удаляет и embedding;
- `memory_search` в Telegram и PWA использует один гибридный поиск (LIKE + vector), а не разные БД.

Миграция:
- `memory.sqlite` Telegram facts → canonical memory с `owner_id`/`chat_scope`;
- `group-memory.sqlite` decisions/questions → `group` scope;
- `secretary.sqlite memory_items` PWA → тот же canonical store;
- идемпотентный backfill/дедупликация, backup перед миграцией.

### 6.2 `TaskReminderService`
Единый сервис для:
- задач PWA (`task_create`/`task_list`);
- личных напоминаний;
- групповых напоминаний;
- commitments;
- cron-расписаний;
- календарных событий, если они являются напоминаниями.

Scope: `personal:{user}`, `group:{chat}`, `workspace:{id}`.
Правила:
- `idempotencyKey` по `sourceMessageId` + типу;
- timezone/DST;
- доставка через `NotificationDispatcher` в Telegram и Web Push;
- `cron` jobs имеют `ownerId` и не видны другим пользователям.

### 6.3 `FinanceService` / Ledger
Канонический ledger:
- `expenses`, `invoices`, `budgets`, `policies`, `reconciliations`;
- scope `personal` / `chat` / `workspace`;
- суммы в `MoneyMinor` (целые копейки/центы) + ISO-валюта;
- даты ISO, период half-open/timezone-safe;
- state machine счетов: `draft → sent → due → overdue → paid/cancelled`;
- сводки всегда раздельно по валютам;
- единый ledger для Telegram и PWA.

PWA добавляет tools/экраны:
- `expense_add`, `expense_list`, `finance_summary`, `invoice_add/list/set_status`;
- экран «Финансы»;
- approval-карточка для `invoice.pay`.

Старые источники:
- `finance.sqlite` и `documents.sqlite` мигрируют через adapter/migration;
- на время миграции включён флаг `GRIHA_CANONICAL_FINANCE=shadow|enforce`;
- `expenses_sum`/`secretary_record_expense` остаются алиасами до завершения миграции.

### 6.4 `PolicyService` и approval
Один approval-контур для обоих каналов:
- модель не может вызывать `approval_grant`/`approval_consume`;
- approval создаётся только сервером при попытке side-effect;
- approval хранит `actorId`, `action`, `argsHash`, `target`, `expiresAt`, `status`;
- подтверждение:
  - Telegram: inline-кнопка/команда `/approve`;
  - PWA: кнопка в карточке approvals;
- выполнение side-effect всегда вызывает `verifyAndConsume(actorId, action, args, approvalId)`;
- policy `minAmount`, `requireReceipt`, `requireApproval` проверяется в доменном сервисе, а не только в description tool;
- PWA и Telegram используют один и тот же policy-объект (tenant/user/workspace).

### 6.5 Identity и ACL
`SessionContext` обязателен для обоих каналов:
```ts
{
  tenantId, userId, chatId?, workspaceId?, threadId?,
  channel: "telegram" | "pwa",
  role, capabilities, isGroupChat
}
```
Запрещён fallback `owner` при отсутствии identity.
Каждый запрос к памяти/задаче/финансам/чату проверяет:
- tenant match;
- owner или participant chat;
- role/capability;
- scope resource grants (если появятся).

---

## 7. Как именно будет применяться решение в каждом канале

### Telegram
1. `TelegramSessionPool` формирует `SessionContext`.
2. `core-agent` вызывает `buildDecisionPlan()`.
3. System prompt получает только:
- краткий индекс skills (или выбранный skill);
- `explainDecision(plan)` без внутренних секретов.
4. `gateway`:
- блокирует forbidden tools;
- блокирует tools вне `allowedTools`;
- проверяет capabilities/trust.
5. Tool выполняется через доменный сервис (memory/finance/tasks).
6. При `approval.required` создаётся approval и inline-кнопка.
7. `/why` показывает план и причины.

### PWA
1. `POST /api/app/chat/:id/messages` создаёт turn с `user/tenant/conversation/channel=mobile`.
2. `TurnWorker` вызывает тот же `buildDecisionPlan()`.
3. `TOOLS` фильтруется:
- по `plan.allowedTools` через manifest aliases;
- по capabilities пользователя;
- forbidden tools физически отсутствуют.
4. Выполнение tool идёт через те же доменные сервисы.
5. При `approval.required` создаётся approval в PWA; SSE показывает карточку подтверждения; `POST /approvals/:id/decide` проверяет actor/action/args.
6. В ленте/`turn.started` доступен `decisionDomain/decisionSkill`; добавить экран/команду «Почему так» для trace.

---

## 8. Порядок реализации

### Этап 0. Контракты и parity-фикстуры (1 PR)
- Зафиксировать `DecisionPlan` v1, `ToolManifestEntry`, `MemoryPlan`, `ApprovalDecision`.
- Собрать 30-40 фраз на русском: приветствие, память, расход, сводка, счёт, напоминание, календарь, документы, группа, HTTP, OCR.
- Для каждой фразы - ожидаемые `domain/action/skill/tools/memoryScopes/approval`.
- Добавить `packages/decision-core/src/fixtures.ts` и тест `parity.test.ts`.
- Acceptance: один и тот же fixture даёт одинаковый canonical plan для `channel=telegram` и `channel=pwa` (различаются только resolved tool names).

### Этап 1. Полный manifest и enforcement в обоих gateway (1-2 PR)
- Расширить `DEFAULT_TOOL_MANIFEST` на все реальные инструменты.
- Добавить `channels` и aliases.
- В PWA `TurnWorker`: отфильтровать `TOOLS` по manifest + `allowedTools`; проверить forbidden tools; логировать trace.
- В Telegram `gateway`: использовать manifest для всех tools, не только для тех, что есть в списке.
- Acceptance: тест «модель пытается вызвать approval_grant/чужой tool/неразрешённый tool» -> blocked в обоих каналах.

### Этап 2. Единая память (2 PR: schema+service, миграция)
- Вынести `MemoryService` в общий пакет/`secretary-data`.
- Перевести PWA `/memory` и Telegram `memory_*`, `group_*`, profile читателей на него.
- Мигрировать `memory.sqlite`, group-memory и `secretary.sqlite.memory_items`.
- Acceptance: факт, сохранённый в Telegram, находится в PWA-чате тем же пользователем; факт другого пользователя/чата не находится; удаление удаляет embedding.

### Этап 3. Единые задачи/напоминания (1-2 PR)
- `TaskReminderService` для PWA tasks/reminders, Telegram commitments, group reminders, cron.
- Owner/chat/workspace scope, idempotency, timezone/DST.
- Acceptance: напоминание из PWA приходит в Telegram и Web Push; напоминание из Telegram видно в PWA; повторный tool-вызов не дублирует.

### Этап 4. Канонический finance ledger (2-3 PR)
- `FinanceService` с `MoneyMinor`, валютами, датами, state machine счетов.
- Интеграция в Telegram (замена `finance.sqlite`/дублирующих documents-путей).
- PWA API `finance` + tools + экран «Финансы».
- Approval для `invoice.pay` и policy `requireApproval`.
- Миграция `finance.sqlite`/`documents.sqlite` expenses, сверка сумм по валютам.
- Acceptance: одинаковый запрос «расход 450 RUB» и «сколько потратил» в Telegram/PWA читает один ledger; `RUB` и `USD` не смешиваются; отрицательная сумма отклоняется.

### Этап 5. Общий approval/policy (1-2 PR)
- Вынести policy evaluation в `PolicyService`.
- Привести `ApprovalRequest` к actor/action/argsHash/TTL.
- PWA approval API и Telegram inline/команда используют один verify+consume.
- Убрать все model-visible approval mutation tools.
- Acceptance: `invoice.pay` не проходит без approval; повторный approval отклонён; другой пользователь не может approve/consume.

### Этап 6. Единые правила для skills/HTTP/tools (1 PR)
- Один каталог skills с `channels`, triggers, domains, allow-list.
- PWA-экран skills: включение/выключение; Telegram `/skills` использует тот же allow-list.
- `http_request` включается в обоих каналах только по web/http intent + enabled skill.
- Добавить `/why` в PWA UI (экран «Почему так»).
- Acceptance: disabled skill не попадает в `allowedTools` ни в одном канале; `/why` показывает одинаковые причины.

### Этап 7. Shadow/Canary/rollout (1 PR)
- Флаги:
  - `GRIHA_DECISION_ROUTER=shadow|enforce` (default `shadow` на первый релиз);
  - `GRIHA_CANONICAL_MEMORY=shadow|enforce`;
  - `GRIHA_CANONICAL_FINANCE=shadow|enforce`.
- В shadow: план считается, пишется в trace, но старые решения выполняются; сравнить diff на N днях.
- Canary: только owner/owner test-chat.
- Enforce: включить маршрутизацию и блокировку.
- Rollback: флаг → shadow, сервисы возвращаются к legacy adapter без потери данных.
- Acceptance: логи показывают 0 необработанных domain/tool; rollback проверен тестом.

### Этап 8. Финальные parity-проверки
- Golden: 30-40 фраз × 2 канала = одинаковые canonical plans.
- Cross-channel: память, задачи, расходы, напоминания.
- Security: forbidden tools, IDOR, approval replay, missing identity, foreign chat.
- E2E: Telegram fixture + PWA Playwright (`/app/` + approval + finance + memory).
- `npm run typecheck`, `lint`, `build`, все unit tests, `test:e2e`, `npm audit --omit=dev --audit-level=high`, secret scan.

---

## 9. Что будет первым в работе

1. Зафиксировать parity-фикстуры и расширить manifest всех текущих tools.
2. Включить единый `DecisionPlan` enforcement в PWA worker и Telegram gateway.
3. Объединить память (Telegram memory/group memory/PWA memory) и добавить тесты isolation.
4. Поднять PWA finance tools на каноническом ledger и перевести Telegram finance tools на него же.
5. Перевести approval/policy на один actor-bound контур.
6. Включить shadow -> canary -> enforce с аудитом решений.

## 10. Что не будет ломаться

- Старые Telegram-команды, skills и tools остаются доступны через aliases на период миграции.
- PWA может какое-то время использовать legacy adapter, но решения (skill/memory/tools/approval) уже будут приниматься общим `DecisionCore`.
- При отсутствии identity/ACL/approval операция блокируется (fail-closed), а не выполняется как `owner`.
- Секреты и токены не попадают в `DecisionPlan`/trace.
