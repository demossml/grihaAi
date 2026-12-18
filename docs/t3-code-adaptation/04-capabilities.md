# 04. Scoped capabilities и policy enforcement

## Цель
Ограничить агента и токены по правам: инструмент/клиент/удалённое окружение получает только те capability, которые разрешены, а права можно только сужать. Взять модель T3 Code (scoped tokens/permission ceiling) и существующие capabilities Гриши.

## Текущее состояние
- `packages/secretary-core/src/index.ts`: роли и `ROLE_CAPABILITIES`, `hasCapability`.
- `apps/agent/src/capabilities/*` - capability scopes/approval action binding (из Griha 3.0).
- `apps/api/src/auth.ts` / `routes/auth.ts` - OAuth/PKCE, scopes, `X-Griha-Mode-Limit`.
- `apps/api/src/peer-links.ts` - scoped peer tokens.

## Подпункты и решения

### 4.1. Каталог capabilities
Единый список в `@griha/secretary-core`:
```ts
type Capability =
  | "chat"
  | "voice.read" | "voice.write"
  | "memory.read" | "memory.write"
  | "tasks.read" | "tasks.write"
  | "providers.manage"
  | "tools.read" | "tools.write"
  | "tools.external_send"
  | "approvals.read" | "approvals.decide"
  | "remote.control"
  | "admin";
```
- Роли: owner - все; admin - всё кроме admin/manage providers? (уточнить); member - chat/voice/memory/tasks read/write; viewer - read-only.
- Capability для каждого tool - в его регистрации (`meta.capabilities`).

### 4.2. Token/session scoping
- PWA session cookie получает `capabilities` (из роли) и `modeLimit` (максимальный scope).
- OAuth/peer/widget tokens: `scopes` + `modeLimit`; нельзя выдать больше, чем у издателя (ceiling).
- Проверка на каждом middleware/route: `requireCapability(cap)` в Hono + проверка в worker перед tool.

### 4.3. Tool enforcement
- `ToolRegistry` хранит `{name, capabilities, risk, handler}`.
- Worker перед вызовом: `policy.canExecute(user, tool)` -> `allow | require_approval | deny`.
- Deny возвращает tool-result с понятной причиной, не бросает весь turn.
- MCP/OpenAPI tools наследуют capability `tools.external_send`/`tools.write` в зависимости от аннотации.

### 4.4. Сужение прав
- Если запрос пришёл с `X-Griha-Mode-Limit: readonly` (или аналог), все операции write блокируются даже у owner.
- Дочерние сессии/subagents/ACP получают пересечение `parent.capabilities ∩ requested`.
- Revoke токена/сессии немедленно блокирует действия (проверка статуса).

### 4.5. Аудит и отказ
- Каждый deny/approval пишется в audit: `capability`, `tool`, `reason`.
- Ошибки 403 с кодом `capability_denied` и списком требуемых capability (без внутренних деталей).

## Файлы
- `packages/secretary-core/src/capabilities.ts` + тесты.
- `packages/providers` / `apps/api/src/app/turns/worker.ts` - проверка перед tool.
- `apps/api/src/app/auth/middleware.ts` - `requireCapability`.
- `apps/agent/src/capabilities/*` - синхронизация с новым каталогом.
- `apps/api/src/routes/auth.ts`, `peers.ts` - scopes/ceiling.

## Оптимизация
- Проверять capability до тяжёлых операций/вызовов модели.
- Кэшировать роль/capabilities в контексте запроса.
- Не делать лишних DB-запросов на каждый токен сообщения (кэш в turn).

## Тестирование
- Unit: роль -> ожидаемый набор capabilities; пересечение scope.
- Integration: member не может `providers.manage`; viewer не может write; owner с `modeLimit=readonly` блокируется.
- Tool: tool с `tools.external_send` уходит в approval в strict, проходит в auto_safe только если разрешено.
- Token: нельзя расширить scope дочернего токена; revoke -> 401/403.
- Аудит содержит причину отказа.

## Критерии приёмки
- Нет пути выполнить tool без проверки capability.
- Все токены/сессии имеют явный scope; сужение работает.
- Есть единый каталог и тесты соответствия ролей.
