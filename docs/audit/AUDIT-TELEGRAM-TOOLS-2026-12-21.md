# Аудит инструментов Telegram-агента: бизнес-логика и план исправлений

**Дата:** 2026-12-21  
**Область:** `apps/agent/.pi/extensions/*`, доменные сервисы `apps/agent/src/services/*`, `src/utils/finance/*`, схемы `src/types/index.ts`.  
**Метод:** статический аудит регистраций `pi.registerTool`, сравнение контрактов и фактических сервисов, проверка ownership/ACL, approval-policy, scoping, идемпотентности, денежных единиц и статусов.  
**Код приложения в этом проходе не менялся** — только отчёт и план.

## 0. Краткий вердикт

В Telegram-агенте зарегистрировано **156 вызовов `pi.registerTool`** (часть условная, например group-memory v2). Инструменты покрывают почти все домены, но между ними есть **системные бизнес-несootветствия**:

1. **Финансы раздвоены:** один и тот же смысл «запиши расход / покажи расходы» ведёт в разные БД (`finance.sqlite` и `documents.sqlite`) с разными ключами владения и разными итогами.
2. **Approval-гейт можно обойти из видимой модели:** `approval_grant`, `approval_deny`, `approval_consume` доступны как tools без проверки актора; `invoice_set_status` не связывает `paid` с реальным approval.
3. **Есть IDOR/утечки по ID и chatId:** `invoice_set_status`, `commitment_update/complete/cancel`, `event_cancel`, `memory_*`, `generate_expense_report`, `handoff_*`, `cron_*` не везде проверяют владельца/ACL.
4. **Деньги считаются без валюты:** `summarizeExpenses` складывает разные валюты в один `total`; суммы могут быть бессмысленными.
5. **Policy-настройки не работают:** `ReceiptIntelligenceService.evaluatePolicy` не вызывается; `expense_policy_set` сохраняет правила, но они не применяются в document-flow.
6. **Память раздроблена:** `memory.sqlite` Telegram-инструментов глобальная и без user/tenant, `group-memory.sqlite` отдельная, `secretary.sqlite` PWA — третья. «Запомни» в разных каналах даёт разные хранилища.
7. **Governance/approval-таблица не подключена к реальному исполнению:** зарегистрировано 5 governed tools, `authorize()` вызывается только из `tool_authorize`, а не в gateway; `hasApproval` можно передать самому.

Это не мелкие баги отдельных формулировок, а **разные источники истины и разные права** для одинаковых пользовательских действий.

---

## 1. Карта инструментов (фактическая)

| Домен | Инструменты | Где хранит данные |
|---|---|---|
| Финансы (личные) | `expense_add`, `expense_list`, `transaction_categorize`, `invoice_add`, `invoice_list`, `invoice_set_status`, `finance_summary` | `finance.sqlite` (expenses/invoices), ключ `user_id` |
| Расходы/чеки (workspace/chat) | `secretary_record_expense`, `expenses_sum`, `expenses_list`, `generate_expense_report`, `report_data_expenses`, `report_data_problems`, `document_fill`, `expense_reconcile_import`, `expenses_match`, `expenses_review`, `expense_policy_set`, `expenses_missing_receipts` | `documents.sqlite` (`expense_documents`, `expense_reconciliations`, `expense_policies`), ключ `chat_id/workspace_id` |
| Напоминания/обязательства | `group_reminder_add/list/confirm`, `commitment_add/list/update/complete/cancel`, `cron_create/list/enable/disable/run_now/update_notepad` | `group-reminders.sqlite`, `commitments.sqlite`, `memory.sqlite` |
| Память | `memory_add/search/delete`; `group_*` memory tools | `memory.sqlite` (глобально), `group-memory.sqlite`, PWA `secretary.sqlite` |
| Календарь/CRM/поездки | `event_add/list/cancel`, `contact_upsert/list/touch`, `travel_*` | `calendar.sqlite`, `contacts.sqlite`, `travel.sqlite` |
| Approval/governance | `approval_required/status/grant/deny/consume/cancel`, `policy_get/set`, `tool_registry_list`, `tool_authorize` | `approvals.sqlite`, `governance.sqlite` |

---

## 2. Находки

### TL-01 — P0/High: approval можно выдать самому себе tool-вызовом

Где:
- `apps/agent/.pi/extensions/approval-gate/index.ts` (`approval_grant`, `approval_deny`, `approval_consume`)
- `apps/agent/.pi/extensions/approval-gate/ApprovalService.ts` (`grant()` / `deny()` / `resolve()`)

Факт:
- `approval_grant` вызывает `getService().grant(params.id)` — метод **не принимает actorId** и не проверяет `authorizedApproverIds`/`allowSelfApprove`.
- `approval_deny` и `approval_consume` также не принимают actor context.
- Это инструменты, доступные модели. Модель может вызвать `approval_required`, затем `approval_grant` с полученным `requestId` и обойти ручное подтверждение.
- `policy_set` тоже доступен модели и позволяет изменить финансовую политику без явного пользовательского подтверждения.

Последствие: approval-гейт является консультативным, а не обязательным. Это критично для финансовых и любых side-effect действий.

Что исправить:
1. Убрать `approval_grant`, `approval_deny`, `approval_consume` из model-visible tools (или оставить только внутренние вызовы).
2. Подтверждение/отказ делать только через Telegram inline callback/команду с actorId; `applyApprovalDecision` уже actor-bound — использовать только его.
3. Любой side-effect tool должен вызывать `verifyAction` + одноразовый `consumeAction` в том же сервисном слое непосредственно перед мутацией; без валидного approval возвращать `approval_required`.
4. `policy_set` вынести в явную команду/UI с подтверждением; из tool-вызова — запретить.
5. Тесты: модель пытается `grant/consume` → отказ; чужой actor → `FORBIDDEN`; повторный consume → `NOT_APPROVED`.

### TL-02 — P0/High: два независимых финансовых учёта

Где:
- `apps/agent/.pi/extensions/finance/index.ts` (`expense_add`, `expense_list`, `finance_summary`, `invoice_*`)
- `apps/agent/.pi/extensions/documents/index.ts` (`secretary_record_expense`, `expenses_sum`, `expenses_list`, `generate_expense_report`, `report_data_*`)
- `apps/agent/src/services/finance/FinanceService.ts`
- `apps/agent/src/services/documents/DocumentsRepository.ts`

Факт:
- `expense_add` пишет в `finance.sqlite` (ключ `user_id`), `expense_list`/`finance_summary` читают оттуда же.
- `secretary_record_expense` пишет в `documents.sqlite` (`expense_documents`, ключ `chat_id`), `expenses_sum`/`expenses_list`/отчёты читают оттуда же.
- Это две разные таблицы, два разных скоупа, две разные выдачи.
- В одном сообщении пользователя «запиши расход 500 на кофе» модель может выбрать любой из двух tools — результат зависит от выбора модели, а не от бизнес-правила.
- `finance_summary` не видит документы/чеки из workspace; `expenses_sum` не видит личные `finance.expenses`.

Последствие: пользователь получает разные суммы расходов в зависимости от того, какой tool выбрал агент; отчёты не сходятся; миграции и бэкапы дают неполную картину.

Что исправить:
1. **Зафиксировать канонический ledger**: один `FinanceService` (или единый repository-порт) для личных расходов и workspace-расходов.
2. Старые tools (`expense_add`/`secretary_record_expense` и др.) на время миграции сделать алиасами с явным `scope: personal | workspace`; затем удалить дубли из tool-каталога.
3. Мигрировать `finance.expenses` в канонический ledger с `workspace_id = personal:{userId}` и сохранить `source`/`idempotency`.
4. Один публичный агрегатор `finance_summary` с явным `scope` и разбивкой по валютам/workspace; старые summary tools пометить deprecated.
5. Контрактные тесты: одна и та же фраза «запиши расход…» → один ledger; сумма в finance и reports одинаковая.

### TL-03 — P0/High: отсутствие ownership/ACL на мутациях и части чтений

Конкретные точки:
- `invoice_set_status`: `getFinance().getInvoice(params.id)` и `setInvoiceStatus(params.id, status)` не фильтруют по `user_id`; зная `id`, можно сменить статус чужого счёта. (`finance/index.ts:206-227`, `FinanceService.ts`, `getInvoice`/`setInvoiceStatus`).
- `commitment_update`, `commitment_complete`, `commitment_cancel`: `CommitmentService.update(id, patch)` без `user_id`; любой tool-вызов может изменить чужое обязательство по id. (`commitment-tracking/index.ts:110-163`, `CommitmentService.ts:265`).
- `event_cancel`: `CalendarService.cancel(id)` без `user_id`. (`proactive-assistant/index.ts`, `CalendarService.ts`).
- `generate_expense_report`: берёт `params.chatId ?? tctx.chatId` и сразу вызывает repo.query, **без `assertCanReadChat`**; в личке можно передать чужой group chatId. (`documents/index.ts:365-405`).
- `handoff_create` / `handoff_list`: принимают произвольный `params.chatId` без ACL; `handoff_update` проверяет только `canManage`, без проверки chat membership.
- `memory_delete`: удаляет факт по id без владельца; `memory_add/search` вообще не принимают user/chat в качестве обязательного контекста.
- `group_reminder_confirm`: проверяет только глобальный `canManage`, не проверяет `chatId` записи и доступ актора к этому чату.

Последствие: IDOR/утечки между пользователями/чатами в мультипользовательском Telegram-пространстве; для owner-only режима риск ниже, но архитектурно неверно и станет блокером при открытой регистрации.

Что исправить:
1. Все сервисные методы менять на ownership-aware: `WHERE id = ? AND user_id = ?` / `workspace_id = ?`; возвращать `NOT_FOUND` вместо чужой записи.
2. В tool-слое брать `userId`/`chatId` только из `getSessionContext`; параметрический `chatId` разрешать только после `assertCanReadChat`.
3. `memory_*` перевести на tenant/user/chat-scoped API (см. TL-07).
4. Добавить регрессионные тесты: чужой `invoice id`, `commitment id`, `event id`, `chatId` → deny; группа без membership → deny; member не может `document_fill`/policy.

### TL-04 — P0/High: денежные единицы, валюты и даты несогласованы

Где:
- `apps/agent/src/utils/finance/finance.ts` (`summarizeExpenses`)
- `apps/agent/src/types/index.ts:563-605` (`ExpenseAddSchema`, `InvoiceAddSchema`)
- `apps/agent/.pi/extensions/finance/index.ts:269-311` (`finance_summary`)

Факт:
- `summarizeExpenses` делает `summary.total += e.amount` для всех расходов **без группировки по `currency`**; RUB + USD + EUR складываются в одно число. `finance_summary` печатает `Всего: <sum>` без валюты.
- `ExpenseAddSchema.amount` и `InvoiceAddSchema.amount` — `Type.Number()` без `minimum`/positive; можно записать 0, отрицательную сумму, `NaN`-подобные значения; валюта — свободная строка (`rub`, `RUB`, `₽`).
- `FinanceService.listExpenses` сравнивает `date >= from` / `date <= to` строками; формат даты не валидируется (принимается `2026-12-01`, `01.12.2026`, ISO с временем).
- `finance_summary` считает прошлый период как `[from - len, to - len]` и включает границы; периоды перекрываются и зависят от парсинга `new Date()` (UTC).
- `invoice_add` вызывает `deriveInvoiceStatus("draft", dueDate)`, а `deriveInvoiceStatus` при `current === "draft"` возвращает `draft` без перехода; `refreshInvoiceStatuses` также пропускает `draft`. То есть новый счёт никогда не становится `sent`/`overdue`, хотя `invoice_list` обещает автоматическое обновление.
- `finance_summary` не вызывает `refreshInvoiceStatuses()` перед поиском overdue, поэтому аномалии по просрочке могут быть устаревшими.

Что исправить:
1. Ввести `MoneyMinor` (целые копейки/центы) в доменном слое или строгий парсер `Decimal`; запретить `amount <= 0`, нормализовать валюту (`ISO 4217`, uppercase).
2. Агрегации всегда `byCurrency`; `total` только при одной валюте, иначе `mixed`.
3. Валидировать даты `YYYY-MM-DD` и хранить ISO/локальную дату единообразно; период считать полуинтервалом `[from, to)` с явной timezone.
4. Определить state machine счёта: `draft -> sent -> due -> overdue -> paid/cancelled`; `refreshInvoiceStatuses` должен обрабатывать `draft` согласно правилу (например, `sent` при явной отправке), а `finance_summary` вызывать refresh.
5. Тесты: RUB+USD не складываются; отрицательная сумма отклоняется; период не перекрывается; draft/overdue переходы.

### TL-05 — P0/High: policy/approval не связаны с реальными финансовыми операциями

Где:
- `apps/agent/src/services/documents/ReceiptIntelligenceService.ts:488-543` (`setPolicy`, `evaluatePolicy`)
- `apps/agent/.pi/extensions/documents/index.ts:717-790` (`expense_policy_set`, `document_fill`, `expense_reconcile_import`, etc.)
- `apps/agent/src/services/governance/GovernanceService.ts:213-219` (`DEFAULT_TOOLS`)
- `apps/agent/.pi/extensions/governance/index.ts:89-120` (`tool_authorize`)

Факт:
- `evaluatePolicy` определён, но **нигде не вызывается** (поиск по `apps/agent` показывает только определение). `expense_policy_set` сохраняет `require_receipt`/`require_approval`/лимиты, но document-flow их не проверяет.
- `expense_policy_set` оперирует `minAmountCents`/`maxAmountCents`, а `expense_documents.total` хранится как decimal-сумма; без явной конвертации правило будет сравнивать 1000 RUB с 100000 cents неправильно.
- `invoice_set_status`: для `paid` вызывает `requiresApproval("invoice.pay", { amount, currency })` **без policy**, обычно получает `required: true` и возвращает текст «вызови approval_required», но сам не проверяет approval и не потребляет его. После подтверждения повторный вызов снова упирается в policy; при наличии `autoApproveBelow` — наоборот, платит без approval.
- `ToolRegistryService.authorize` вызывается только из инструмента `tool_authorize`; gateway/исполнитель инструментов его не вызывает. `DEFAULT_TOOLS` содержит только 5 инструментов (system_update, send_file, invoice_set_status, group_memory_delete, expense_policy_set); остальные ~150 tools не проходят capability/risk/approval-проверку. `hasApproval` в `tool_authorize` — просто boolean от вызывающего.

Что исправить:
1. Единый `PolicyService` + `ApprovalService`: проверять policy и approval в сервисном слое перед любой финансовой мутацией (`expense_add`/`expense_record`/`document_fill`/`invoice_set_status`/импорт/сопоставление).
2. Убрать «совет» из tool-текста: tool должен либо выполнить действие после валидного approval, либо вернуть `approval_required` с созданным requestId; после approval — consume ровно один раз.
3. Перевести policy-лимиты в те же minor units, что и расходы; добавить `currency`.
4. Подключить `ToolRegistryService.authorize` в gateway/executor до вызова любого tool; сгенерировать полный каталог из `pi.registerTool` метаданных, не только 5 defaults.
5. Тесты: policy `requireApproval=true` блокирует запись/изменение; после approval операция проходит ровно один раз; повторный consume отклоняется; tool без записи в registry не исполняется.

### TL-06 — P1/High: fallback `"owner"` создаёт смешение идентичностей

Где:
- `resolveUserId` в `finance/index.ts`, `crm/index.ts`, `commitment-tracking/index.ts`, `proactive-assistant/index.ts`, `travel/index.ts`, `handoff/index.ts`
- `ApprovalService.resolveIdentity` в `approval-gate/index.ts`

Факт: при отсутствии `getSessionContext(...)` все эти инструменты используют `"owner"`. Это происходит в CLI/фоновых/cron/субагентских/будущих multi-user путях, где session context может быть не установлен. В результате:
- записи одного пользователя/бота попадают в owner-пространство;
- owner видит чужие данные, а пользователь — owner-данные;
- невозможно корректно применить tenant/user isolation.

Что исправить:
1. Fail closed: если `userId` или необходимый `chatId` отсутствует — возвращать ошибку `identity_required`, не писать в `"owner"`.
2. Явно пробрасывать `tenantId/userId/chatId` в фоновые jobs/cron/subagents.
3. Добавить тест: tool без session context → отказ, owner-data не читается и не пишется.

### TL-07 — P1/High: память раздроблена и не имеет owner scope

Где:
- `apps/agent/.pi/extensions/sqlite-rag-memory/index.ts` (`memory_add/search/delete`)
- `apps/agent/.pi/extensions/sqlite-rag-memory/MemoryService.ts`
- `apps/agent/src/services/memory/GroupMemoryService.ts`
- PWA `packages/secretary-data` `memory_items` / `secretary.sqlite`

Факт:
- `memory_add` не принимает `ctx`, `userId`, `chatId`; факт пишется в общую `facts` таблицу. `memory_search` не требует user-scope; `memory_delete` удаляет по id без владельца.
- `memory_add` использует `projectId`/`botId` из параметров модели, а не из контекста; их можно подделать/не передать.
- Group memory — отдельная `group-memory.sqlite` с `chat_id`; PWA — третья `memory_items` в `secretary.sqlite`; у Telegram-инструментов и PWA разные «запомни», нет единого поиска и синхронизации.
- `findNearDuplicate` проверяет `projectId/botId` только если они переданы, поэтому без них дедупликация смешивает все проекты/чаты.

Что исправить:
1. Единый `MemoryService` с обязательными `tenantId`, `userId`, `scope` (`personal`, `chat:{id}`, `group:{id}`), `source`, `visibility`; все инструменты идут только через него.
2. Миграция: `memory.sqlite` → scoped records; `group-memory.sqlite` → тот же store или явный адаптер; PWA memory → тот же API.
3. `memory_search` и `memory_delete` фильтруют по owner/scope; `memory_delete` только owner/admin или владелец факта.
4. `memory_add` применяет `detectSecret` и PII-фильтр на всех входах (уже есть для secrets, добавить для карт/паспортов/телефонов).
5. Тесты: пользователь A не видит/не удаляет факты B; group memory не попадает в personal; один и тот же факт доступен из Telegram и PWA.

### TL-08 — P1/Medium: конкурирующие механизмы напоминаний и задач

Где:
- `group_reminder_*` (`group-memory/index.ts`, `GroupReminderService.ts`)
- `commitment_*` (`commitment-tracking/CommitmentService.ts`)
- `cron_*` (`cron/index.ts`, `CronService.ts`)
- `detectExplicitReminder` в Telegram-боте
- `proactive-assistant` календарь/брифинги

Факт:
- `GroupReminderService` — per-chat; `CommitmentService` — per-user; `CronService` — глобальный (в `CronJob` нет `userId`/`tenantId`), но cron tools доступны из любого Telegram-чата. `cron_list`/`cron_enable`/`cron_disable`/`cron_run_now`/`cron_update_notepad` работают с глобальным списком: любой пользователь с доступом к инструментам видит и меняет чужие cron-задачи.
- `GroupReminderService.add` не имеет уникального ключа по `(chat_id, source_message_id, text, due_at)`; повторная обработка сообщения/ретрай создаёт дубль.
- `group_reminder_confirm` проверяет только `canManage` (глобально), но не членство актора в чате записи.
- В Telegram нет единого личного `reminder_create` (как в PWA); личные задачи/напоминания живут в PWA/secretary, групповые — в `group-reminders`, обязательства — в `commitments`, cron — отдельно. Пользователь говорит «напомни» в разных каналах и получает разные механизмы.

Что исправить:
1. Единый `TaskReminderService` с `scope: personal | group | workspace`, `ownerUserId`, `chatId/threadId`, `dedupeKey`, `sourceMessageId`, `status`, `dueAt` + timezone.
2. Перевести `group_reminder_*`, `commitment_*`, PWA `reminders`/`tasks`, а `cron_*` оставить только для automation jobs с обязательным owner/chat и отдельным capability.
3. Добавить уникальный индекс дедупликации; `group_reminder_confirm` проверять ACL чата; `cron_*` ограничить owner/admin и owner-specific фильтром.
4. Тесты: повторное сообщение не создаёт дубль; член группы не может подтвердить/удалить чужое; cron одного пользователя не виден другому.

### TL-09 — P1/Medium: каталог tool'ов не управляется и перегружен дублями

Где:
- все `apps/agent/.pi/extensions/*/index.ts`
- `apps/agent/src/services/governance/GovernanceService.ts`
- `apps/agent/.pi/extensions/governance/index.ts`

Факт:
- `DEFAULT_TOOLS` содержит только 5 записей; подавляющее большинство инструментов не зарегистрировано в governance.
- `ToolRegistryService.authorize()` не вызывается в tool-execution gateway; `tool_authorize` — самостоятельный tool, который модель может не вызвать.
- Дублирующие контракты: `expense_add` vs `secretary_record_expense`, `expenses_sum` vs `finance_summary`, `commitment_*` vs `cron_*` vs `group_reminder_*`, `contact_*` vs memory notes. LLM выбирает tool по описанию, без детерминированного правила.
- `group-memory/index.ts` регистрирует часть tools только при `isGroupMemoryV2Enabled()`; каталог зависит от env, и тесты/модель могут не видеть tool.

Что исправить:
1. Сгенерировать/поддерживать tool manifest из единого реестра: `name`, `domain`, `risk`, `scopes`, `requiresApproval`, `ownerScope`, `idempotency`.
2. Gateway должен вызывать `authorize` автоматически до `execute`; неизвестный tool — deny, а не allow (`authorize` сейчас для unknown возвращает allow).
3. Дублирующие tools удалить или сделать явными alias с deprecation; добавить deterministic intent router для финансов/напоминаний/памяти.
4. Snapshot-тест каталога: все `pi.registerTool` имеют metadata; нет дублей по смыслу; условные tools отражены в manifest.

### TL-10 — P2/Medium: отчёты и лимиты могут давать неполную сумму

Где:
- `apps/agent/.pi/extensions/documents/index.ts:365-405` (`generate_expense_report`, `limit: 200`)
- `apps/agent/src/services/documents/DocumentsRepository.ts:940` (`limit` clamp 200)
- `apps/agent/src/services/documents/reportDataAdapter.ts`

Факт:
- `generate_expense_report` запрашивает `limit: 200` и строит отчёт по выборке; при >200 документов отчёт/суммы могут быть неполными без явного предупреждения.
- `expenses_list` ограничен 50 строками и печатает `count = docs.length`, но не сообщает, что это страница, кроме `totalCount/truncated` в details (в тексте нет).
- `report_data_expenses` использует default limit 5000; это лучше, но тоже нужен `truncated` в ответе.

Что исправить:
1. Для отчётов запрашивать агрегаты без LIMIT или пагинацию; в ответе всегда отдавать `truncated`, `totalCount`, `returned`.
2. Текстовый формат отчёта должен явно писать «показаны первые N из M», если есть усечение.
3. Тест: 250 документов → итог равен SQL SUM, а не сумме первых 200.

---

## 3. Что уже сделано правильно (не ломать)

- `group-memory` ACL (`assertCanReadChat`) и `resolveMemoryChat` для большинства group tools.
- `report_data_*` используют единый `resolveReportDataChat` с ACL и `groupQuery`.
- `secretary_record_expense` проверяет `assertCanReadChat`.
- `expense_policy_set`/`expense_reconcile_import` проверяют `canManage` (но policy не применяется — см. TL-05).
- ApprovalService имеет actor-bound `approve/reject` и hash-binding `verifyAction/consumeAction` — правильный фундамент; проблема в том, что tools его обходят.
- `memory_add` проверяет `detectSecret` перед записью (нужно сохранить).

---

## 4. План исправлений по этапам

### P0 — блокирующие корректность (сначала)
1. **TL-01**: закрыть approval bypass; убрать `approval_grant/deny/consume` из model-visible tools; `policy_set` только через явное подтверждение; сделать `approval_required` → пользовательские кнопки → `applyApprovalDecision` → сервисный `verifyAction+consumeAction`.
2. **TL-03**: ownership/ACL во всех сервисах и tools:
   - `FinanceService.getInvoice/setInvoiceStatus(id, userId)`;
   - `CommitmentService.update(id, userId, patch)`;
   - `CalendarService.cancel(id, userId)`;
   - `generate_expense_report` → `resolveReportDataChat`/ACL;
   - `handoff_*` → ACL;
   - `memory_*` → scoped identity;
   - `group_reminder_confirm` → ACL чата.
3. **TL-04**: денежные единицы/валюты/даты + state machine счёта; запретить отрицательные суммы; `summarizeExpenses` по валютам; исправить `draft`/`overdue` и `finance_summary` refresh.
4. **TL-02**: выбрать канонический finance ledger; алиасы старых tools; миграция данных; единый summary.
5. **TL-05**: policy enforcement в сервисном слое; перевести policy в minor units; подключить `ToolRegistryService.authorize` в gateway; unknown tools deny.

### P1 — единый секретарь
6. **TL-06**: убрать fallback `"owner"`; fail-closed identity; прокинуть identity в cron/subagents/jobs.
7. **TL-07**: единая MemoryService с `tenant/user/chat/scope`; миграция трёх хранилищ; ACL delete/search.
8. **TL-08**: единый TaskReminderService; scoped cron; dedupe `sourceMessageId`; ACL confirm/cancel.
9. **TL-09**: manifest/tool governance, удалить/алиасить дубли, deterministic intent router.

### P2 — качество и масштаб
10. **TL-10**: отчёты без скрытого усечения; `truncated/totalCount`; пагинация.
11. Единый timezone/период helper; тесты DST.
12. Метрики/аудит tool-вызовов по домену; регулярный contract review.

---

## 5. Матрица приёмочных тестов

| ID | Сценарий | Ожидание |
|---|---|---|
| T-01 | модель вызывает `approval_grant` для своего request | tool недоступен/отказ; запрос остаётся pending до пользовательского callback |
| T-02 | `invoice_set_status(paid)` без approval | `approval_required`, статус не меняется |
| T-03 | `invoice_set_status(paid)` после approval | mutation один раз; повторный вызов/consume → отказ |
| T-04 | пользователь A меняет invoice/commitment/event пользователя B по id | 404/deny, данные B не меняются |
| T-05 | пользователь A в DM запрашивает `generate_expense_report(chatId=B)` | deny ACL |
| T-06 | `expense_add` с `amount=-1` / валютой `rub` | validation error / нормализация; нет записи |
| T-07 | RUB 100 + USD 100 в `finance_summary` | `byCurrency`, без total=200 |
| T-08 | `expense_policy_set(requireApproval=true)` + `document_fill` | policy enforced / approval required |
| T-09 | `memory_add` A и `memory_search` B | B не видит данные A; `memory_delete` чужого → deny |
| T-10 | одна и та же фраза «запиши расход» в Telegram/PWA | один ledger, одна сумма |
| T-11 | 250 документов | отчёт/лист показывают `truncated/totalCount` и полную сумму |
| T-12 | cron job пользователя A | B не видит и не может disable/run |
| T-13 | повторный `group_reminder_add` с тем же sourceMessageId | один reminder (idempotency) |

---

## 6. Первый технический шаг

Начать с **TL-01 + TL-03**: это небольшие по объёму, но закрывают реальные обходы и IDOR. После этого — **TL-04 + TL-05** (деньги/policy), затем миграция **TL-02** и объединение памяти **TL-07**.

Без доступа к модели/Telegram-сети это можно закрыть code-tests: unit/service tests + fixture-тесты tool-execute; end-to-end Telegram smoke — после деплоя.
