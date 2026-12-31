# Календарь и задачи 2027

Календарь — это **проекция** (read-model) поверх `tasks`, `calendar_events` и `reminders`. Собственного хранилища задач в календаре нет.

## Источники

| Тип (`CalendarItem.kind`) | Источник | Когда попадает в календарь |
|---|---|---|
| `meeting` | `calendar_events` | пересечение со диапазоном дат; `status != 'cancelled'`; пользователь — владелец или участник |
| `task` | `tasks.kind = 'task'` | есть `due_at` или `due_date` в диапазоне |
| `order` | `tasks.kind = 'order'` (поручение в комнате) | то же, плюс видимость по комнате |
| `reminder` | `reminders` | `next_run_at` в диапазоне; **напоминания с `task_id` не выводятся отдельно** (не дублируем задачу) |

## API

- `GET /api/app/calendar?from=YYYY-MM-DD&to=YYYY-MM-DD&tz=Europe/Moscow` → `{ from, to, tz, days: CalendarDay[] }`
- `GET /api/app/calendar/day?date=&tz=` → `{ day }`
- `POST /api/app/calendar/events`, `PATCH|DELETE /calendar/events/:id`, `POST /calendar/events/:id/rsvp`
- `GET /api/app/calendar/sources` → `grisha (connected), google (false), caldav (false)`
- `GET /api/app/calendar/export.ics` → iCalendar (all-day задачи и события с датой → `VEVENT`, задачи с `dueAt` → `VEVENT` 30 минут)

## Задачи и поручения

`tasks` расширена колонками: `kind` (`task|order`), `space_id`, `room_id`, `assignee_id`, `assigner_id`, `visibility` (`private|room`), `source_message_id`, `due_date`, `all_day`, `accepted_at`, `declined_at`, `decline_reason`, `recurrence_json`.

Миграция: `SecretaryStore.migrateCalendarTasksV1()` (идемпотентна, маркер `schema_meta['migration.calendar_tasks_v1']`).

Статусы: `open → accepted → in_progress → done | declined | cancelled`; `overdue` вычисляется (см. `isOverdue` в `@griha/secretary-core`). Правки статусов — через `applyTaskAction` (`@griha/secretary-core`), а не напрямую.

### Эндпоинты

| Метод | Путь | Назначение |
|---|---|---|
| POST | `/api/app/tasks/:id/accept` | принять поручение (только исполнитель) |
| POST | `/api/app/tasks/:id/decline` | отклонить (`{ reason }` обязателен) |
| POST | `/api/app/tasks/:id/status` | `in_progress \| done \| open \| cancelled` |
| POST | `/api/app/tasks/:id/comments` | комментарий |
| GET/POST | `/api/app/rooms/:id/tasks` | задачи комнаты / создать поручение (`title, assigneeId, dueDate?, dueAt?, sourceMessageId?`) |

Идемпотентность поручения: уникальный индекс `idx_tasks_source_msg (tenant_id, room_id, source_message_id)`; повторный `POST /rooms/:id/tasks` с тем же `sourceMessageId` возвращает существующую задачу (`deduplicated: true`).

## Квитанции прочтения

- `POST /api/app/messages/:id/read` — отметить прочтение (`message_receipts`).
- `GET /api/app/conversations/:id/receipts` — квитанции по последним 50 сообщениям.

## Дизайн 2027 (UI)

- Токены: `apps/secretary/src/styles/tokens.css` (палитра `--g-*`, включается `data-design="2027"` при флаге `design2027`).
- Компоненты: `apps/secretary/src/styles/design-2027.css` (только `var(--g-*)`).
- Рендеры: `apps/secretary/src/ui/calendar-view.ts` — `calendarDockHtml`, `dayStripHtml`, `agendaHtml`, `chatListHtml`, `mobileNavHtml`, `ticksHtml`, `taskCardHtml`, `newMessagesPillHtml`.
- Экран: `apps/secretary/src/screens/calendar.ts` (маршрут `calendar`).
- Плавность: `ThreadScrollController`-функции в `apps/secretary/src/lib/thread-scroll.ts` — `isPinnedToBottom`, `planScrollAfterMutation`, `shouldShowNewMessagesPill`, `createStreamBuffer` (флаг `smoothScroll2027`).

## Флаги

`design2027`, `chatHub`, `roomsMobileTab`, `calendarScreen`, `calendarDock`, `roomTasks`, `smoothScroll2027`, `virtualTranscript` — все по умолчанию `false` (кроме ранее включённых). URL-override: `?ff=design2027:1,calendarDock:1`.
