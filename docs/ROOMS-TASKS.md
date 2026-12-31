# Поручения в комнатах (room tasks)

Участник комнаты ставит задачу другому участнику: «@Боря закажи воду на завтра».

## Поток

1. Агент комнаты вызывает инструмент `room_task_create` (каталог `@griha/tool-catalog`) → `POST /api/app/rooms/:id/tasks` с `title`, `assigneeId`, `dueDate|dueAt`, `sourceMessageId`.
2. Сервер проверяет: пользователь — участник комнаты и не `viewer`; `assigneeId` — участник комнаты (иначе `409 assignee_not_in_room`); дубль по `sourceMessageId` возвращает существующую задачу.
3. Создаётся `tasks(kind='order', room_id, assigner_id, assignee_id, visibility='room', due_date|due_at, source_message_id)` + `task_events: created, assigned`.
4. Исполнитель действует через `POST /api/app/tasks/:id/accept|decline` (отказ — с причиной), завершение — `POST /api/app/tasks/:id/status {status:'done'}`.
5. Каждое действие пишет `task_events` и `audit_events` (`task.<action>`, `room_task.create`).

## Права (`taskPermissions`, `@griha/secretary-core`)

- принять/отклонить — только `assignee_id` и только из `open`;
- завершить/переоткрыть — исполнитель, автор, владелец/редактор комнаты;
- изменить — автор, исполнитель, владелец/редактор комнаты;
- отменить — автор, владелец/редактор комнаты;
- комментарий — автор, исполнитель, владелец/редактор комнаты.

## Уведомления (план)

Ключи идемпотентности: `task:<id>:assigned`, `task:<id>:<status>`, `task:<id>:due_soon`, `task:<id>:overdue:<date>`. Отправка идёт через существующую таблицу `notifications` и воркер push.

## Дизайн

Карточка поручения (`taskCardHtml`, `ui/calendar-view.ts`): статус-пилюля, строка «Аватар → Исполнитель · срок», кнопки «Принять / Отклонить / Готово» по `permissionFlags` из API.
