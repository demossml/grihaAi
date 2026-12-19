# F-04. Approvals и permission modes не применяются в агентном worker

**Severity:** High  
**Статус:** open  
**Компоненты:** `apps/api/src/app/turns/worker.ts`, `packages/secretary-core/src/mode-limit.ts`, `packages/secretary-data/src/store.ts`, `apps/api/src/routes/app/approvals.ts`, `apps/secretary/src/app.ts`.

## 1. Проблема
UI/API approvals и permission modes существуют, но при выполнении инструментов агентом:
- `TurnWorker.executeTool` не проверяет `getPermissionMode(user.id)`;
- не вызывает `toolApprovalDecision(mode, risk)`;
- не создаёт `app_approvals` и не останавливает turn в `waiting_approval`;
- не проверяет/не consume-ит approval перед выполнением.

Итог:
- `readonly` не блокирует write-инструменты (`task_create`, `reminder_create`, `memory_save`);
- `strict` не спрашивает подтверждение;
- центр «Подтверждения» в PWA не получает реальных запросов от агента; `action_hash`/`consumeApproval` не участвуют в tool-loop.

## 2. Доказательство
- `apps/api/src/app/turns/worker.ts`: `executeTool` напрямую вызывает `store.createTask/createReminder/addMemory`.
- `rg "getPermissionMode|toolApprovalDecision|createApproval|consumeApproval"`: вне store/API/tests нет вызовов в worker.
- Approvals API `POST /api/app/approvals/:id/decide` работает только с записями, созданными вручную/из тестов; worker их не создаёт.

## 3. Затронутые файлы
- `apps/api/src/app/turns/worker.ts` - tool-loop, executeTool, состояние turn.
- `packages/secretary-core/src/mode-limit.ts` - `toolApprovalDecision`, risk/capability.
- `packages/secretary-data/src/store.ts` - `createApproval`, `consumeApproval`, `waiting_approval`, grant-таблицы если нужны.
- `apps/api/src/routes/app/approvals.ts` - список/решение; событие approval в SSE.
- `apps/secretary/src/app.ts` - экран approvals (уже есть).
- `packages/secretary-core/src/index.ts` - типы `ToolRisk`, `ToolDescriptor`.

## 4. Причина
Permission/approval реализованы как отдельный API-слой поверх БД, но не встроены в точку исполнения инструментов. `TurnWorker` остался «прямым» исполнителем.

## 5. План исправления

### Шаг 1. Tool Registry с risk/capability
В `apps/api/src/app/turns/worker.ts` (позже вынести в `@griha/tools`) описать:
```ts
type ToolSpec = {
  name: string;
  risk: "low" | "medium" | "high";
  write: boolean;
  handler: (turn: Turn, args: Record<string, unknown>) => unknown;
};
const TOOLS_META: Record<string, ToolSpec> = {
  task_list: { risk: "low", write: false, ... },
  memory_search: { risk: "low", write: false, ... },
  task_create: { risk: "medium", write: true, ... },
  reminder_create: { risk: "medium", write: true, ... },
  memory_save: { risk: "medium", write: true, ... },
};
```
- `TOOLS` (JSON schema для модели) строится из `TOOLS_META`.
- Неизвестный tool -> `{ok:false,error:"unknown_tool"}` (уже есть).

### Шаг 2. Проверка режима до выполнения
Перед каждым tool call:
```ts
const mode = this.store.getPermissionMode(turn.userId);
const decision = toolApprovalDecision(mode, spec.risk);
if (decision === "deny") {
  // tool.finished с ok:false, error:"permission_denied"
  // сообщение агенту: инструмент запрещён в readonly
  continue;
}
```
- `readonly`: `write` запрещён (medium/high -> deny); low read разрешён.
- `strict`: medium/high -> `require_approval`.
- `default`: high -> `require_approval`, medium/low -> allow.
- `auto_safe`: high -> `require_approval`, medium/low -> allow.
- Для `write`-tools в `readonly` дополнительно `write === true => deny` даже при risk low (уточнить правило в `toolApprovalDecision`).

### Шаг 3. Approval flow в turn
При `require_approval`:
1. `const digest = actionHash({tool: tc.name, args, turnId: turn.id, toolCallId: tc.id})`.
2. `const approval = store.createApproval({tenantId, userId, conversationId, turnId, toolCallId, toolName, actionHash: digest, argsRedacted: redact(args), risk, expiresAt: now+10min})`.
3. `store.appendEvent(turn.id, "approval.required", {approvalId, toolCallId, toolName, risk, summary})`.
4. Сохранить незавершённый tool-call/сообщение и перевести turn в `waiting_approval` (добавить статус в `TurnStatus`/store; lease снять, `finishTurn` не complete).
5. `return` из executeTurn; worker освобождается.

При решении (`POST /approvals/:id/decide`):
- `approve`: `store.decideApproval(...)`; если turn `waiting_approval` -> вернуть в `queued` (с событием `approval.resolved`, `turn.resumed`).
- `reject`: событие `approval.resolved`; worker при возобновлении добавляет tool message `{ok:false,error:"approval_rejected"}` и продолжает диалог, чтобы агент сообщил пользователю.
- `expired`: worker/expireApprovals переводит в reject-ветку.
- `session grant` (опционально): `approval_grants(userId, tool, risk, scope, expiresAt)` и проверка перед созданием нового approval; actionHash всё равно проверяется.

### Шаг 4. Проверка при возобновлении
- Восстановить `pending_tool_call` (сохранить в событиях/turn metadata) и перед выполнением:
  - `approval.status === "approved"` и `approval.actionHash === digest`;
  - `store.consumeApproval(approval.id, digest)` атомарно;
  - только потом `executeTool`.
- Если args изменились -> hash не совпадает -> deny.

### Шаг 5. UI/Telegram
- PWA approvals уже показывает pending; добавить SSE-обновление или poll, ссылку на turn/диалог и кнопку «Разрешить на сессию» (если реализованы grants).
- В timeline показывать `approval.required`/`approval.resolved`.
- Telegram-бот: отправлять карточку approval владельцу (существующий ApprovalService формат или новый).

## 6. Усовершенствование
- Кэшировать permissionMode на время turn.
- Ограничить размер redacted args (summary + hash; не хранить секреты/PII).
- Rate limit на approve/reject; аудит каждого решения.
- Метрики: pending approvals, approval latency, rejected/expired.
- Не выполнять high-risk tools без явного подтверждения даже при auto_safe.

## 7. Тестирование
- Unit policy: режимы × risk × write -> allow/require_approval/deny.
- Integration:
  1. `readonly`: запрос «создай задачу» -> tool не выполнен, задача отсутствует, событие permission_denied.
  2. `strict`: `task_create` -> turn `waiting_approval`, approval pending; reject -> tool message rejected, агент отвечает; approve -> задача создана.
  3. `default`: `memory_save` low/medium -> выполняется; high-risk test tool -> approval.
  4. tampered args после approve -> hash mismatch -> deny.
  5. повторный approve/consume -> 409/false.
  6. expired approval -> turn не висит, агент получает отказ.
- E2E PWA: карточка approval в центре, approve -> задача появляется, события в timeline.
- Регрессия: mock provider text-only turn без tools проходит без approval.

## 8. Совместимость и миграция
- Новый статус `waiting_approval` уже используется в `chat.ts` activeTurn/queue; проверить `listTurns`, `claimNextTurn` (не должен брать waiting).
- Миграция: добавить колонки/таблицу grants при необходимости; существующие approvals совместимы.
- Если ломается старый turn без pending tool: обрабатывать как failed/continued.

## 9. Критерии приёмки
- [ ] Ни один write/high-risk tool не выполняется в обход mode/approval.
- [ ] `readonly` блокирует write; `strict` создаёт pending approval; approve/reject работают.
- [ ] Action hash привязан к аргументам и consume одноразовый.
- [ ] PWA/Telegram видят pending и получают событие решения.
- [ ] Все тесты зелёные.

## 10. Риски
- Не оставлять turn в `running` при ожидании approval; lease должен освобождаться.
- Не терять pending tool call при рестарте worker.
- Не хранить секреты в argsRedacted.
