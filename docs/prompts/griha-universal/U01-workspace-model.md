# U01 — Workspace / ChatBinding

## Цель
Добавить Workspace (фирма) и привязку chat_id → workspace, не ломая существующие чаты.

## Зависимости
U00

## Зона
- `apps/agent/src/services/workspace/WorkspaceService.ts` — SQLite `~/.grish-ai/workspaces.sqlite`.
- Таблицы: `workspaces`, `chat_bindings`, `workspace_skills`.
- Тесты `tests/unit/workspace/*`.

## Сделать
1. `default` workspace + миграция: все chat-setup чаты биндятся в `default` (идемпотентно).
2. API: create/list/get/getByChat/bindChat/unbind/listBindings/setSkill/listSkills.
3. Session key НЕ менять.
4. События obs: `workspace.created`, `workspace.bound`.
5. Вызвать миграцию на старте telegram-bot (best-effort).

## Не делать
- Менять `session-key.ts`, chat-setup.json формат, существующие chat_id.
- Удалять данные при unbind (только статус/привязка).

## Тесты
`tests/unit/workspace/workspace-service.test.ts`: create/default/migrate/idempotent/bind/unbind.

## Критерий готово
Сервис зелёный; миграция не дублирует; `chat_id` не меняются.

## Стоп
Нужно менять формат chat-setup → стоп, обсудить аддитивную миграцию.
