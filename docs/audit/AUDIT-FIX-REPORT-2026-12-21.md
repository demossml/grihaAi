# Отчёт о выполнении исправлений по аудиту — 2026-12-21

**База:** `72d956b` (audit report) = `main` до этого PR.
**Статус:** P0/P1-исправления внедрены; P2-инфраструктурные волны требуют миграций/внешних сервисов.

## Что исправлено

### A-01. Approval счёта привязан к invoice + status + user
- `apps/api/src/routes/app/finance.ts`: добавлен `financeInvoiceStatusActionHash`, проверка `consumeApproval(approval.id, expectedHash)`.
- Негативный тест: approval для `paid` нельзя использовать для `cancelled`; затем тот же approval с правильным действием consumется один раз.
- `apps/api/src/finance.test.ts` переведён на реальный hash вместо заглушки `"hash-finance-1"`.

### A-02. Scope финансов изолирован
- `packages/secretary-data/src/store.ts`: `listFinanceExpenses` / `summarizeFinanceExpenses` принимают `scope`, `conversationId`; для `chat/workspace` требуется conversationId; дата нормализуется и проверяется как календарная.
- `apps/api/src/routes/app/finance.ts`: `resolveFinanceScope` проверяет `canAccessConversation`; personal/chat нельзя смешать.
- `apps/api/src/app/turns/worker.ts`: `finance_summary`, `expense_list`, `invoice_add`, `invoice_list` передают scope текущего conversation.
- `apps/agent/.pi/extensions/finance/index.ts` + `SharedFinanceService`: Telegram-инструменты передают `scope/conversationId` в canonical ledger.
- Тест: personal/chat expenses не смешиваются; невалидная дата и sub-cent сумма отклоняются.

### A-04. Gateway блокирует tools вне manifest
- `apps/agent/.pi/extensions/gateway/index.ts`: при enforce-режиме неизвестный tool получает `block` с reason `not registered in decision manifest`.
- Тест в `apps/agent/tests/unit/audit-telegram-fixes.test.ts`.

### A-05. `invoice.create` больше не выдаёт `invoice_set_status`
- `packages/decision-core/src/index.ts`: `invoice.create` -> только `invoice_add`; `invoice_set_status` остаётся для `invoice.pay`.
- Обновлён parity fixture и тесты `@griha/decision-core`.

### A-06 / A-10. Строгая финансовая валидация и идемпотентность
- `secretary-data` и `FinanceService`: календарная проверка дат (`2026-02-31` -> ошибка), нормализация ISO timestamp к `YYYY-MM-DD`, проверка `amount >= 0.01`, идемпотентный `sourceKey` с проверкой конфликта payload.
- Финансовые списки/счета фильтруются по `scope/conversationId`.

### A-08. Telegram shared memory получил embeddings/RAG
- `SecretaryMemoryBridge`: `addSharedMemoryWithEmbedding`, `searchSharedMemoryHybrid` (vector search с lexical fallback).
- `sqlite-rag-memory/index.ts`: personal memory добавляется с embedding и ищется через hybrid shared search.
- Модель embeddings согласуется с `GRIHA_EMBEDDINGS_DIM`/`hashing-384`; ошибки embeddings не ломают lexical memory.

### A-09. Identity fail-closed в оставшихся extensions
- `moderation`, `connector`, `coffee-timesheet`, `users-acl`: если session context существует, но `userId` отсутствует/равен `"owner"`, tool path завершается ошибкой `identity_required`.
- CLI/TUI bootstrap без session context сохраняет `owner`.

### A-11. Approval/риск для `invoice_set_status` выровнен
- `worker.ts`: `invoice_set_status` high-risk только для `paid/cancelled`; `sent/due/overdue` - medium, как в Telegram/PWA API.
- `manifest.honesty.test.ts`: PWA tool list теперь читается из реального `worker.ts`, а не из захардкоженного списка.

## Переоценённые находки
- **A-03**: fallback `allowedToolNames` срабатывает только для employee assignment allowlist, не для owner/admin; сохранён с тестом `security-allowlist.test.ts`.
- **A-07**: `formatSkillsForPrompt()` формирует компактный индекс (name + description), а не полный `SKILL.md`; отдельного бага нет.

## Осталось (P2/инфраструктура)
- Единый canonical approval store и миграция `approvals.sqlite` -> `secretary.sqlite`.
- Миграция legacy `memory.sqlite`/`group-memory`/`finance.sqlite`/`documents.sqlite`.
- Полный PWA parity для Telegram-специфичных tools (CRM/travel/documents/moderation/coffee и др.).
- Load/chaos-тесты и production smoke на реальном Telegram/iPhone.
- Единый policy enforcement во всех document-flow (`document_fill`, `expenses_match`, reconcile).
