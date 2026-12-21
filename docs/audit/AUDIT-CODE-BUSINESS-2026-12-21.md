# Аудит кода, технологий и бизнес-логики Griha AI

**Дата:** 2026-12-21  
**Снимок:** `main` = `d2a9212` (после audit-followup Grok + правок)  
**Область:** `apps/api`, `apps/agent`, `apps/secretary`, `packages/decision-core`, `packages/secretary-core`, `packages/secretary-data`, finance/memory/approval/tool-routing.

## 1. Итог

Код собирается, тесты проходят, но **production-readiness не подтверждён**: найдены реальные ошибки в финансовой бизнес-логике, ownership/ACL, маршрутизации инструментов и памяти. Блокирующие находки - в PWA finance approval, scope финансов, fallback tool selection и неполной plan/gateway проверке.

### Фактические проверки

- `npm run typecheck` - **42/42 OK**
- `npm run lint` - **OK**
- `npm run build` - **25/25 OK**
- `@griha/decision-core` - **51/51**
- `@griha/api` - **197/197**
- `@griha/agent` - **2049/2049**
- `npm run test:e2e` - **14/14**
- `npm audit --omit=dev --audit-level=high` - exit `0`

Зелёные тесты не покрывают перечисленные ниже сценарии; часть тестов подтверждает ошибочное поведение.

---

## 2. P0 - исправлять до production

### A-01. PWA approval для счёта не привязан к действию

**Где:** `apps/api/src/routes/app/finance.ts:133-140`

```ts
if (!approval || approval.tenantId !== ... || approval.userId !== ... ||
    approval.status !== "approved" || approval.toolName !== "finance.invoice.status") ...
if (!store.consumeApproval(approval.id, approval.actionHash)) ...
```

`consumeApproval` получает **тот же `approval.actionHash`**, который хранится в approval. Это тавтология: hash не сравнивается с `{invoiceId, status, amount, currency}` текущего запроса. Любой approved-approval с `toolName = "finance.invoice.status"` подходит для другого счёта или другого статуса (`paid` вместо `cancelled`). Тест `apps/api/src/finance.test.ts:92-100` создаёт approval с фиктивным `"hash-finance-1"` и это не ловит.

**Исправление:** вычислять `approvalActionHash({ tool: "finance.invoice.status", args: { invoiceId, status }, target: invoiceId })` и передавать этот hash в `consumeApproval`; хранить/сверять args в approval. Добавить тест: approval для invoice A/status paid не принимается для invoice B или cancelled.

### A-02. Scope финансов не применяется в списках и summary

**Где:**
- `packages/secretary-data/src/store.ts:2448-2477` (`listFinanceExpenses` / `summarizeFinanceExpenses`);
- `apps/api/src/app/turns/worker.ts:861-897`;
- `apps/api/src/routes/app/finance.ts:53-92`.

`listFinanceExpenses` фильтрует только по `tenant_id`, `user_id`, `date`, `category`, `conversationId`. Нет фильтра `scope` и нет обязательного `conversationId` для `scope=chat`. При этом `worker.ts:870` пишет групповой расход с `scope: "chat"`, а `finance_summary` и `expense_list` вызывают store без conversation/scope. Итог: **расходы общего чата попадают в личный summary**, а личные расходы - в сводку чата, если клиент передаёт conversationId. PWA route также принимает произвольный `scope`/`conversationId` без проверки членства в чате.

**Исправление:** ввести явный контракт `{ scope: "personal" | "chat" | "workspace", conversationId? }`; для `chat/workspace` проверять membership и обязательно фильтровать; для personal summary - `scope=personal` и `conversation IS NULL` (или `scope=personal`); добавить тесты isolation personal/group. В UI показывать выбранный scope.

### A-03. DecisionCore fallback bypasses JIT tool plan

**Где:** `apps/api/src/app/turns/context-builder.ts:250-255`

```ts
let selectedToolNames = decisionPlan.allowedTools ...
if (selectedToolNames.length === 0 && mode === "agent" && allowedToolNames) {
  selectedToolNames = [...allowedToolNames].slice(0, budget.maxToolSchemas);
}
```

Если DecisionCore не выбрал инструменты (неизвестный intent, отключённый skill, отсутствие match), в `agent`-режиме модели выдаются **все доступные tools** до 8 штук. Это ломает JIT-policy, увеличивает стоимость контекста и может открыть write/high-risk операции, не предусмотренные планом. Это также объясняет часть симптома «инструменты не все подтягиваются / подтягиваются не те».

**Исправление:** убрать fallback или заменить на явный безопасный набор read-only tools с записью `decision_fallback` в trace; для `allowedToolNames` employee-ограничения сохранять. Добавить тест: при пустом `allowedTools` в agent-режиме tools` не расширяются.

### A-04. Gateway пропускает tools, которых нет в manifest

**Где:** `apps/agent/.pi/extensions/gateway/index.ts:25-34`

```ts
if (manifest) {
  if (!allowed) return { block: true, ... };
}
```

Если `toolManifestFor(event.toolName)` вернул `undefined`, tool проходит проверку DecisionPlan. Любой новый/забытый tool, отсутствующий в `DEFAULT_TOOL_MANIFEST`, обходит allow-list/ограничения плана. В enforce-режиме неизвестный tool должен блокироваться (или требовать явного manifest sync).

**Исправление:** в enforce-режиме `if (!manifest) return block;`; добавить ci-тест, что все `pi.registerTool` names присутствуют в manifest. Дополнительно проверять aliases с разной реализацией отдельно.

### A-05. DecisionCore finance.create разрешает high-risk `invoice_set_status`

**Где:** `packages/decision-core/src/index.ts:506-507`

```ts
if (action === "invoice.pay" || action === "invoice.create") add("invoice_set_status", ...);
if (action === "invoice.create") add("invoice_add", ...);
```

Создание счёта не должно давать инструмент смены статуса. Это лишний high-risk write tool в плане; модель может изменить чужой/другой счёт. Плюс `approvalRequired` для `invoice.create` равен false, хотя набор tools содержит `invoice_set_status`, у которого manifest `requiresApproval: true`.

**Исправление:** для `invoice.create` оставить только `invoice_add`; `invoice_set_status` включать только для `invoice.pay`/`invoice.cancel`; синхронизировать `approvalRequired` с canonical tools. Добавить golden-тест.

---

## 3. P1 - бизнес-логика и паритет

### A-06. Telegram и PWA finance имеют разный scope и разные пути записи

**Где:** `apps/agent/.pi/extensions/finance/index.ts:88`, `apps/agent/src/services/finance/SharedFinanceService.ts:157-158`, `apps/api/src/app/turns/worker.ts:861-897`.

- PWA `expense_add` пишет `scope: conversation.kind === "group" ? "chat" : "personal"` и передаёт `conversationId`.
- Telegram `expense_add` вызывает `HybridFinanceService.addExpense({ userId, ...params })` без `scope`/`conversationId`; запись становится `personal` даже в групповом чате.
- Manifest делает alias `secretary_record_expense → expense_add`, хотя `secretary_record_expense` пишет документ + `scope=chat`, а `expense_add` - finance ledger. Alias скрывает разную бизнес-семантику.
- Telegram `core-agent` не передаёт `availableTools`, поэтому в prompt plan инструменты указаны canonical-именами, а реальные alias-имена (`memory_add`, `group_reminder_add`, `secretary_record_expense`) могут отличаться. Модель получает неверные имена инструментов в `Decision plan`.

**Исправление:** единый canonical API с явным `scope`/`conversationId`; убрать alias до parity-теста; `core-agent` должен передавать фактически доступные tool names / решать alias в plan; тест: одинаковый групповой запрос в Telegram/PWA создаёт запись одного scope.

### A-07. Telegram core-agent показывает все skills при отсутствии выбранного skill

**Где:** `apps/agent/.pi/extensions/core-agent/index.ts:265-270`

```ts
const plannedSkills = decisionPlan?.skill
  ? skills.filter(...)
  : skills;
if (plannedSkills.length > 0) sections.unshift("## Available skills", formatSkillsForPrompt(plannedSkills), ...)
```

При `decisionPlan.skill === null` (обычный chat, неоднозначный запрос) в system prompt попадают **все skills**, а не индекс/только выбранный skill. Это раздувает контекст и противоречит JIT-плану.

**Исправление:** при `skill === null` вставлять только компактный индекс (name + description) или ничего; полный `SKILL.md` только для выбранного skill; тест на отсутствие полного skill text при null.

### A-08. Telegram shared memory search не использует vector RAG

**Где:** `apps/agent/src/services/memory/SecretaryMemoryBridge.ts:67-77` (`searchSharedMemory` → `store.listMemory`, LIKE), `apps/api/src/app/turns/worker.ts:776-794` (PWA `memory_search` → `searchMemoryByVectorAsync`).

Один и тот же запрос в PWA и Telegram даёт разное качество поиска; shared memory embeddings не используются в Telegram. Group chat memory остаётся отдельным путём.

**Исправление:** единый `MemoryService.search` с hybrid lexical+vector; scope `personal/group/chat`; Telegram bridge вызывает его; миграция/индексация существующих memories.

### A-09. Остаточный `"owner"` fallback в Telegram extensions

**Где:** `apps/agent/.pi/extensions/moderation/index.ts:11`, `apps/agent/.pi/extensions/connector/index.ts:10`, `apps/agent/.pi/extensions/coffee-timesheet/index.ts:115`, `apps/agent/.pi/extensions/users-acl/index.ts:15`.

В отличие от finance/commitment/calendar, эти пути при отсутствии session context превращают пользователя в `"owner"`. В multi-user сценарии возможны операции от имени владельца/потеря user context.

**Исправление:** тот же fail-closed policy, что в finance: для Telegram/PWA/model tools без `userId` — ошибка `identity_required`; для CLI/TUI — явный bootstrap actor, не строка-заглушка.

### A-10. Даты и деньги в finance: нестрогая валидация

**Где:** `packages/secretary-data/src/store.ts:860-879`, `2418-2440`, `2448-2455`.

- `financeDate("2026-02-31")` проходит regex и `new Date(...)`: JS нормализует дату в `2026-03-03`, но в БД сохраняется исходная строка `2026-02-31`.
- `financeDate` принимает ISO timestamp; `listFinanceExpenses` сравнивает `date` строками (`date <= to`), поэтому запись `2026-12-21T10:00:00Z` не попадёт в `to=2026-12-21`.
- `addFinanceExpense` проверяет `amount > 0`, но `amount=0.001` округляется в `0` minor units; возможна нулевая сумма.
- `sourceKey` idempotency - check-then-insert, при конкурентных запросах unique index может дать ошибку вместо возврата существующей записи; при повторе с другой суммой silently возвращается старая запись.

**Исправление:** строгий календарный парсер даты (валидировать год/месяц/день), хранить `date` в одном canonical формате `YYYY-MM-DD`, проверять `amountMinor > 0`, транзакционный upsert/обработка unique conflict, при mismatch sourceKey возвращать `idempotency_conflict`.

### A-11. PWA status invoice требует approval для всех изменений, Telegram/API - только paid/cancelled

**Где:** `apps/api/src/app/turns/worker.ts:258` (`invoice_set_status: risk high`), `apps/agent/.pi/extensions/finance/index.ts` (approval only paid/cancelled), `apps/api/src/routes/app/finance.ts:133-140` (only paid/cancelled).

Одинаковая операция `invoice_set_status(sent/due/overdue)` в PWA worker будет требовать approval как high-risk; в Telegram и API пройдёт без approval. Это расхождение channel-policy.

**Исправление:** risk/approval вычислять по действию (`invoice.pay`/`invoice.cancel` high, `sent/due/overdue` medium), а не по имени tool; single policy function для worker/API/Telegram; тесты parity.

---

## 4. P2 - технический долг и риски

- **Единого approval store нет:** `approvals.sqlite` (Telegram) и `app_approvals` в `secretary.sqlite` (PWA). Actor-bound consume есть, но cross-channel approval/audit и миграция не завершены.
- **Legacy financing:** `HybridFinanceService` имеет canonical fallback, но `documents.sqlite`/`finance.sqlite` остаются отдельными источниками; `secretary_record_expense` dual-write не удаляет/не синхронизирует canonical запись при удалении/редактировании документа; `document_fill` policy coverage неполный.
- **PWA tool parity:** 18 PWA handlers vs ~150 Telegram tools; многие Telegram-only домены (CRM/travel/documents/moderation/coffee timesheet) в PWA недоступны. Manifest теперь honest, но продуктовая функция отсутствует.
- **`better-sqlite3` синхронный** в API event loop + SQLite WAL; при большом количестве одновременных turn/SSE/jobs возможны latency spikes; нужен load test и лимиты/kill switch. `sqlite-vec` использует фиксированную размерность (`GRIHA_EMBEDDINGS_DIM`, default 384); при внешнем embedding другой размерности vector index не используется, остаётся BLOB fallback.
- **`manifest.honesty.test.ts` хардкодит `PWA_WORKER_TOOLS`** вместо чтения реального `worker.ts`; тест может не заметить расхождение. Нужен единый registry/type или генерация из `TOOLS`.
- **`core-agent`/`plan-registry`** plan хранится в памяти по sessionId и не очищается при отсутствии нового prompt/смене канала; нужен lifecycle/clear и тест stale plan.

---

## 5. План исправлений

### P0 (1-2 PR)

1. **A-01** - исправить checksum approval для invoice status; добавить негативные тесты (другой invoice, другой status, replay).
2. **A-02** - ввести scope filter для `listFinanceExpenses`/summary и API; запретить произвольный conversationId; тесты personal/chat isolation.
3. **A-03** - удалить агентский fallback `allowedToolNames`; DecisionCore plan is authoritative; тест пустого плана.
4. **A-04** - gateway deny unknown tools в enforce; синхронизировать manifest с реальными handlers; ci-тест.
5. **A-05** - убрать `invoice_set_status` из `invoice.create`; выровнять approval flags.

### P1 (следующие 2-3 PR)

6. **A-06** - один canonical finance service с explicit `scope/conversationId`; убрать двойные алиасы; добавить parity-тесты Telegram/PWA.
7. **A-07** - skills prompt: при null только индекс; JIT полный skill только выбранный; snapshot token budget.
8. **A-08** - единый MemoryService/search hybrid; мигрировать/проиндексировать shared memory; group scope.
9. **A-09** - fail-closed identity в оставшихся extensions, CLI bootstrap отдельно.
10. **A-10/A-11** - strict dates/MoneyMinor, idempotency conflict, unified tool risk policy.

### P2

11. Unified approvals + migration script; legacy data migrator (`finance.sqlite`, `documents.sqlite`, `memory.sqlite`) с dry-run/backup/verification.
12. Load/chaos test для API/SSE/worker; metrics; benchmark SQLite vs Postgres plan.
13. Расширение PWA handlers по приоритетным бизнес-доменам (CRM/documents/travel) или явное скрытие как Telegram-only.

## 6. Acceptance tests для исправлений

- `finance approval` с hash другого invoice/status → 403.
- Personal summary не содержит `scope=chat` расходы; group summary не содержит personal.
- Пустой DecisionPlan в agent-режиме → `selectedToolNames=[]`.
- Gateway блокирует tool, отсутствующий в manifest, при `enforce`.
- `invoice_create` plan не содержит `invoice_set_status`.
- `financeDate("2026-02-31")` → validation error; timestamp date filtering корректно работает.
- Telegram/PWA одинаковый finance scenario → одинаковый scope и канонический ledger.
- При `skill=null` в prompt нет полного текста skills.
- All existing `typecheck/lint/build/tests/e2e` + `npm audit --omit=dev --audit-level=high`.

**Код приложения в этом аудите не менялся.** Аудит является статическим + фактическим прогоном тестов на `d2a9212`.
