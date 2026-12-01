# U03 — Memory isolation

## Цель
Запретить утечку контекста между workspace/topic; cross-workspace — только owner/admin.

## Зависимости
U01

## Зона
- `apps/agent/src/services/workspace/scope.ts` — scope key + allow.
- Guard в cross-chat tools (`group_history`, `groups_compare`, digest).
- Тесты `tests/unit/workspace/scope.test.ts`.

## Сделать
1. `buildScopeKey({workspaceId, chatId, threadId})`.
2. `scopeAllows(requested, record)` — workspace обязателен, chat/thread optional.
3. `assertWorkspaceAccess(userId, workspaceId, deps)` — canManage ИЛИ chat-scope.
4. Использовать в owner_digest (U05) и group tools.
5. Docs: память Telegram-субсессий не подключена; full memory migration — backlog.

## Не делать
- Читать память чужого workspace.
- Менять схему `memory.sqlite` в этом шаге.
- Ослаблять `assertCanReadChat`.

## Тесты
`scope.test.ts`: same workspace ok, другой — deny, thread mismatch — deny, owner/admin — allow.

## Критерий готово
Guard покрыт тестами; cross-chat tools не регрессируют.

## Стоп
Требуется миграция memory.sqlite → отложить, зафиксировать в NOTES.
