# Задание на разработку: «Календарь и задачи v2»

**Кому:** стороннему агенту-разработчику. **Что сделать:** реализовать функцию «Календарь и задачи» целиком по этому документу.
**Основа:** `docs/CALENDAR-TASKS-V2.md` (описание простыми словами) — читать первым. Здесь — точные требования, решения по всем спорным вопросам приняты, **вопросов к заказчику остаться не должно**.
**База:** текущий `main` (после отката дизайна 2027, дерево `69649fb`). Никакого «Дизайна 2027» в этой задаче нет: интерфейс встраивается в существующий (`apps/secretary`), каркас не переписывается.

---

## 0. Итог одной таблицей

| Что | Где |
|---|---|
| Новые сущности | `events` (события), поля у `tasks` (комната/исполнитель), настройки расписания пользователя |
| Новые/изменённые API | `/api/app/tasks*`, `/api/app/events*`, `/api/app/calendar`, `/api/app/reminders*`, `/api/app/schedule-prefs`, `/api/app/proposals*` |
| Инструменты Гриши | `task_*`, `event_*`, `agenda_list`, `reminder_*` (расширить существующие); `calendar_list` — внешний через connectors |
| Будильник | тихие часы, одно «повторное» напоминание, «за N до срока», повторяемость |
| Экраны | новый экран **Календарь** (`screen=calendar`), обновлённый экран **Задачи**, блок поручений в комнате |
| Флаг | `calendarTasksV2` (по умолчанию **false**) — включает всю новую функцию |
| Тесты | unit + API + e2e (список в §9), старые e2e обязаны остаться зелёными |

**Решения по ранее открытым вопросам (обязательны, не переспрашивать):**

| № | Вопрос | Решение |
|---|---|---|
| 1 | События | **Да**, отдельная сущность `events` со `startsAt`/`endsAt`/`allDay` |
| 2 | Тихие часы | **23:00–08:00 по часовому поясу пользователя**, настраиваются в `/api/app/schedule-prefs` |
| 3 | Кто видит задачи комнаты | **Все участники комнаты** (через существующий `conversationAccessSql`/членство) |
| 4 | Кто может поручать | Любой участник комнаты с ролью `owner`/`editor`; закрыть поручение может исполнитель, поручивший или владелец |
| 5 | Повторы | `daily`, `weekdays` (пн–пт), `weekly` (набор дней), `monthly` (число месяца), `monthly_last` (последний день месяца) |
| 6 | Сводка дня | **08:00 локального времени пользователя**, канал = канал его напоминаний (`telegram`/`webpush`/`both`, по умолчанию `both`) |
| 7 | Внешние календари | **Не в этой задаче** (Google/Яндекс/.ics — отдельная задача, см. §11) |

---

## 1. Термины (для кода и для интерфейса)

| Слово | В коде | Смысл |
|---|---|---|
| Задача | `tasks` | Дело со сроком и статусом |
| Событие | `events` | Запись «когда что-то происходит»: начало, конец, возможно весь день |
| Напоминание | `reminders` | Будильник: когда звонить, куда звонить |
| Поручение | `tasks` с `roomId` + `assigneeUserId` | Задача в комнате, у которой есть исполнитель и поручивший |
| Комната | `conversations` (существующая) | Место, где дела общие |
| Будильник | `dispatchDueReminders()` в `apps/api/src/app/turns/worker.ts` | Цикл, который раз в 5 минут ищет наступившие сроки |

Статусы задачи: `open`, `in_progress`, `done`, `cancelled`. **Просрочка — не статус**, а вычисляемое состояние: `dueAt < now && status in (open, in_progress)`.
Статусы события: `scheduled`, `cancelled`.
Статусы напоминания: `active`, `paused`, `done`, `cancelled` (уже есть).

---

## 2. Модель данных

### 2.1. `tasks` — добавить колонки

```sql
ALTER TABLE tasks ADD COLUMN room_id TEXT;                -- NULL = личная задача, иначе = комната (совпадает с conversation_id комнаты)
ALTER TABLE tasks ADD COLUMN assignee_user_id TEXT;       -- NULL = без исполнителя (личная); иначе кто делает
ALTER TABLE tasks ADD COLUMN assigned_by_user_id TEXT;    -- кто поручил (для поручений)
ALTER TABLE tasks ADD COLUMN accepted_at TEXT;            -- когда исполнитель принял
ALTER TABLE tasks ADD COLUMN decline_reason TEXT;         -- почему отклонил
ALTER TABLE tasks ADD COLUMN idempotency_key TEXT;        -- ключ дедупликации (см. §5.3)
CREATE UNIQUE INDEX IF NOT EXISTS idx_tasks_idem ON tasks(tenant_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_tasks_due ON tasks(tenant_id, due_at);
CREATE INDEX IF NOT EXISTS idx_tasks_room ON tasks(tenant_id, room_id, status);
```

Правила:
- `room_id` — только для комнаты (`conversations.kind='group'`) и всегда равен `conversation_id` той же задачи в этом случае. `conversation_id` — provenance, в т.ч. личный чат (тогда `room_id` = `NULL`).
- У личной задачи `room_id IS NULL`, `assignee_user_id IS NULL`.
- Для поручения: `room_id` = комната, `assignee_user_id` = исполнитель, `assigned_by_user_id` = поручивший.
- Статус при создании поручения — `open` (`accepted_at` пустой). Принятие → `in_progress` + `accepted_at`. Отклонение → `cancelled` + `decline_reason`.
- `priority`: `low | normal | high` (уже есть).
- `timezone`: IANA-зона, в которой **сказали** срок (по умолчанию — зона пользователя из `users.timezone`, иначе `Europe/Moscow`).
- `source`: `chat | pwa | room | grisha | api` (уже есть строковое поле).

### 2.2. `events` — новая таблица

```sql
CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,          -- владелец/создатель
  room_id TEXT,                   -- NULL = личное событие; иначе = комната (== conversation_id)
  conversation_id TEXT,
  title TEXT NOT NULL,
  details TEXT,
  starts_at TEXT NOT NULL,        -- ISO 8601 UTC
  ends_at TEXT NOT NULL,          -- ISO 8601 UTC, >= starts_at
  all_day INTEGER NOT NULL DEFAULT 0,
  timezone TEXT NOT NULL,
  location TEXT,
  status TEXT NOT NULL DEFAULT 'scheduled',  -- scheduled | cancelled
  source TEXT NOT NULL DEFAULT 'chat',
  idempotency_key TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_range ON events(tenant_id, starts_at, ends_at);
CREATE INDEX IF NOT EXISTS idx_events_room ON events(tenant_id, room_id, starts_at);
```

Правила:
- `endsAt >= startsAt`, иначе `400 validation_error`.
- `all_day = 1`: `startsAt` = 00:00 локальной зоны, `endsAt` = 23:59:59 той же зоны (или 00:00 следующего дня — выбери одно и зафиксируй тестом).
- Событие не «выполняется»: только `scheduled` → `cancelled` (и обратно `cancelled` → `scheduled` по явному запросу).

### 2.3. Настройки расписания пользователя (колонки в `user_settings`)

> Поправка v2: отдельная таблица `schedule_prefs` не создаётся — колонки живут в `user_settings` (§4.4 плана), API `GET/PATCH /api/app/schedule-prefs` сохраняется.

```sql
CREATE TABLE IF NOT EXISTS schedule_prefs (
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  quiet_start TEXT NOT NULL DEFAULT '23:00',   -- HH:MM локального времени
  quiet_end TEXT NOT NULL DEFAULT '08:00',
  digest_at TEXT NOT NULL DEFAULT '08:00',
  default_channel TEXT NOT NULL DEFAULT 'both', -- telegram | webpush | both
  followup_after_min INTEGER NOT NULL DEFAULT 180,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, user_id)
);
```

### 2.4. `reminders` — расширить

```sql
ALTER TABLE reminders ADD COLUMN kind TEXT NOT NULL DEFAULT 'absolute';  -- absolute | relative
ALTER TABLE reminders ADD COLUMN before_json TEXT;   -- для kind=relative: {"days":1,"hours":0,"minutes":0}
```

Правило `kind='relative'`: напоминание привязано к задаче (`task_id NOT NULL`) и звонит в момент `задача.dueAt − before`. **Если срок задачи перенесли — `next_run_at` пересчитывается автоматически** (это требование карточки №5 «перенёс срок — будильник переставлен»).

### 2.5. Миграции

- Миграции — в том же стиле, что уже есть в `packages/secretary-data/src/store.ts` (`CREATE TABLE IF NOT EXISTS`, `ALTER TABLE` с проверкой существования колонки через `PRAGMA table_info`).
- **Существующие данные не теряются**: старые задачи комнат получают `room_id = conversation_id`; у задач из личных чатов `room_id` остаётся `NULL`; `assignee_user_id = NULL`, `kind='absolute'` у напоминаний.
- Тест миграции обязателен: поднять старую БД (только старые таблицы + строки) → мигрировать → старые задачи и напоминания читаются.

---

## 3. Права и видимость

Проверки — **на сервере**, в маршрутах API. Все маршруты `/api/app/tasks*`, `/api/app/events*`, `/api/app/calendar`, `/api/app/reminders*`, `/api/app/schedule-prefs` требуют capability `tasks` (как сейчас у `/tasks` и `/reminders` — добавить те же правила в `apps/api/src/app/auth/permissions.ts`).

| Действие | Кто может |
|---|---|
| Читать личные задачи/события | Только владелец (`user_id == user.id`) |
| Читать задачи/события комнаты | Все участники комнаты (`conversationAccessSql`/`getConversationRole != null`) |
| Создать личную задачу/событие | Любой с capability `tasks` |
| Создать задачу/событие в комнате | Участник комнаты с ролью `owner` или `editor` |
| Изменить/закрыть свою задачу | Владелец |
| Изменить/закрыть чужую личную задачу | **Никто** (даже владелец тенанта) — `404 task_not_found` |
| Поручение: принять / отклонить | Только исполнитель (`assignee_user_id == user.id`) |
| Поручение: закрыть (`done`) | Исполнитель, поручивший (`assigned_by_user_id`), владелец комнаты |
| Поручение: переназначить исполнителя | Поручивший, владелец комнаты, админ/владелец тенанта |
| Удалить задачу/событие | Тот, кто может её изменять; удаление **мягкое** — ставим `cancelled` (см. §5.4) |
| Напоминания/настройки расписания | Только свои (`user_id == user.id`) |
| Комнату удалили | Задачи/события комнаты получают `status='cancelled'` и `room_id` (не теряются); видны владельцу тенанта |

Коды ошибок: `validation_error` (400), `capability_denied` (403), `task_not_found` / `event_not_found` / `reminder_not_found` / `room_not_found` (404), `forbidden` (403 — нет прав на действие в комнате). Формат ошибок — существующий `AppError`/`appErrorResponse`.

---

## 4. API (контракт)

Все ответы — JSON вида `{ ok: true, ... }` (как в существующих маршрутах). Все даты — ISO 8601 UTC. Ошибки — `{ ok: false, error: "<код>", details?: … }`.

### 4.1. Задачи

| Метод и путь | Тело / параметры | Ответ | Примечания |
|---|---|---|---|
| `GET /api/app/tasks` | `?status=open|in_progress|done|cancelled` (можно несколько через запятую), `?scope=mine|rooms|all` (по умолчанию `all` = своё + комнаты), `?from=&to=` (фильтр по `dueAt`) | `{ ok, tasks: Task[] }` | Порядок: сначала просроченные, потом по `dueAt` (пустые в конце), внутри — по приоритету `high>normal>low`, затем по `createdAt` desc |
| `POST /api/app/tasks` | `{ title, details?, priority?, dueAt?, timezone?, conversationId?, roomId?, assigneeUserId?, idempotencyKey? }` | `{ ok, task, deduplicated?: true }` | Если `roomId`/`conversationId` — задача комнаты; если `assigneeUserId` — поручение |
| `PATCH /api/app/tasks/:id` | любой из `{ title, details, priority, dueAt, status, assigneeUserId, version? }` | `{ ok, task }` | Смена `dueAt` пересчитывает `next_run_at` у связанных `relative`-напоминаний; `version` опционален, несовпадение → `409 version_conflict` |
| `POST /api/app/tasks/:id/accept` | — | `{ ok, task }` | Только исполнитель; `open → in_progress` |
| `POST /api/app/tasks/:id/decline` | `{ reason? }` | `{ ok, task }` | Только исполнитель; `open → cancelled`, `declineReason` |
| `POST /api/app/tasks/:id/complete` | — | `{ ok, task }` | Кто может закрывать (см. §3); `→ done`, `completedAt`, напоминания задачи → `done` |
| `POST /api/app/tasks/:id/reopen` | — | `{ ok, task }` | `done|cancelled → open`, `completedAt` очищается |
| `DELETE /api/app/tasks/:id` | — | `{ ok, task }` | Мягкое: маршрут вызывает `store.cancelTask` → `cancelled` (физическое удаление не делаем; `store.deleteTask` остаётся внутренним) |

`Task` (ответ):
```json
{ "id": "task_…", "title": "Купить воду", "details": null, "status": "open",
  "priority": "normal", "dueAt": "2027-01-03T15:00:00.000Z", "timezone": "Europe/Moscow",
  "roomId": null, "assigneeUserId": null, "assignedByUserId": null,
  "overdue": false, "source": "pwa", "createdAt": "…", "updatedAt": "…", "completedAt": null }
```

### 4.2. События

| Метод и путь | Тело / параметры | Ответ |
|---|---|---|
| `GET /api/app/events` | `?from=&to=` (пересечение с диапазоном), `?roomId=` | `{ ok, events: Event[] }` |
| `POST /api/app/events` | `{ title, details?, startsAt, endsAt, allDay?, timezone?, location?, roomId?, conversationId?, idempotencyKey? }` | `{ ok, event, deduplicated?: true }` |
| `PATCH /api/app/events/:id` | любой из полей | `{ ok, event }` |
| `POST /api/app/events/:id/cancel` | — | `{ ok, event }` (`status='cancelled'`) |
| `DELETE /api/app/events/:id` | — | `{ ok, event }` (мягкое: `cancelled`) |

### 4.3. Календарь (агрегированный ответ для экрана)

`GET /api/app/calendar?from=<ISO>&to=<ISO>&scope=all|mine|rooms`

Ответ:
```json
{ "ok": true, "from": "2027-01-05T00:00:00.000Z", "to": "2027-01-11T23:59:59.999Z",
  "timezone": "Europe/Moscow",
  "days": [ { "date": "2027-01-05", "counts": { "meeting": 1, "task": 2, "reminder": 1 },
              "items": [ { "kind": "meeting|task|reminder", "id": "…", "title": "…",
                           "at": "2027-01-05T12:00:00.000Z", "endAt": null,
                           "status": "scheduled|open|in_progress|done|cancelled|active",
                           "overdue": false, "roomId": null, "assigneeUserId": null,
                           "taskId": null, "eventId": null, "reminderId": null } ] } ] }
```
Правила сборки:
- `from`/`to` — обязательны, максимум **62 дня** (`400 validation_error`, если больше).
- Дни группируются **по часовому поясу пользователя** (`?tz=` не принимается; берём `users.timezone`).
- В день попадают: события, пересекающиеся с днём; задачи с `dueAt` в этом дне; напоминания с `nextRunAt` в этом дне.
- `counts` — по видам; `items` внутри дня сортируются по `at` (пустые `at` — в конец).
- Всё, что видит пользователь: свои задачи/события + дела комнат, где он участник (`scope` сужает).
- Просроченные задачи из прошлых дней **не дублируются** в сегодняшний день (они видны в своём дне и в блоке «Просрочено» экрана «Задачи»).

### 4.4. Напоминания

Существующие `GET/POST/PATCH/DELETE /api/app/reminders` и `POST /api/app/reminders/:id/snooze` **расширяются**:

| Изменение | Детали |
|---|---|
| `POST /api/app/reminders` | принимает `kind: "absolute" \| "relative"`; для `relative` — `{ taskId, before: { days?: number, hours?: number, minutes?: number } }`, `schedule` не нужен; для `absolute` — как сейчас (`once`/`rrule`) |
| `PATCH /api/app/reminders/:id` | можно менять `text`, `schedule`/`before`, `channel`, `status` (`active`/`paused`/`cancelled`) |
| `POST /api/app/reminders/:id/snooze` | `{ minutes?: number }` по умолчанию `15`; допустимо 5…1440; ставит `next_run_at = now + minutes`, статус остаётся `active` |
| Новый `POST /api/app/reminders/:id/done` | закрывает напоминание (`status='done'`) |

Повторы (`schedule.kind === "rrule"`): поддержать 5 шаблонов из решения №5 — `FREQ=DAILY`, `FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR`, `FREQ=WEEKLY;BYDAY=…`, `FREQ=MONTHLY;BYMONTHDAY=1..31`, `FREQ=MONTHLY;BYMONTHDAY=-1`. Расчёт следующего срабатывания — **в локальной зоне напоминания** (см. `nextRecurrence` в `worker.ts`; расширить его и покрыть тестами, включая переход через полночь и через месяц с 31-м числом).

### 4.5. Настройки расписания

| Метод | Тело | Ответ |
|---|---|---|
| `GET /api/app/schedule-prefs` | — | `{ ok, prefs: { quietStart, quietEnd, digestAt, defaultChannel, followupAfterMin } }` |
| `PATCH /api/app/schedule-prefs` | любые из полей; `quietStart`/`quietEnd`/`digestAt` — `HH:MM`; `followupAfterMin` — 0…1440 (`0` = выключить повтор) | `{ ok, prefs }` |

---

## 5. Поведение (бизнес-правила, обязательны к исполнению)

### 5.1. Время и часовой пояс
- Срок/время всегда хранится как UTC-момент; рядом — `timezone` (IANA), в которой человек это сказал.
- «Завтра в 18:00» без указанной зоны = зона пользователя (`users.timezone`, иначе `Europe/Moscow`).
- Если пользователь просит срок **в прошлом** и это не явно («напомни вчера»), Гриша **переспрашивает** и не создаёт запись (см. §6).

### 5.2. Статусы
- `open → in_progress` — принять/взять в работу.
- `open|in_progress → done` — выполнено (`completedAt` = сейчас, связанные напоминания → `done`).
- `open|in_progress → cancelled` — отменил/отклонил/удалил.
- `done|cancelled → open` — вернуть (reopen); `completedAt` очищается.
- `overdue` — вычисляемое: `dueAt < now && status ∈ {open, in_progress}`.

### 5.3. Дедупликация (идемпотентность)
- `POST /tasks`, `POST /events`, `POST /reminders` принимают `idempotencyKey` (строка ≤120 символов). Одинаковый ключ в рамках тенанта → возвращается **существующая** запись + `deduplicated: true`, дубль не создаётся.
- Если ключ не передан: ищем существующую **активную** запись с тем же `title` (нормализованным: trim + lower + схлопнутые пробелы), тем же `dueAt`/`startsAt` и тем же владельцем/комнатой, созданную за последние 24 часа → возвращаем её с `deduplicated: true`.

### 5.4. Удаление
- Пользовательское «удалить» = `status='cancelled'` (мягкое). Физического удаления из БД в API нет.
- Отменённые записи не показываются в календаре и в активном списке задач (видны при фильтре «Отменённые»).

### 5.5. Будильник (напоминания)
Правила при отправке (`dispatchDueReminders`; поправка v2: тик 200 мс + throttle 5 с, crash-safe lease-claim `claimed_at`/`claim_token`/`attempts`, `attempts` сбрасывается успешной финализацией, пауза после 5 сорванных подряд, тихие часы — персональным `next_attempt_at` уведомления):
1. **Не дважды.** Ключ идемпотентности уведомления — `reminder:<id>:<runAt>` (для остальных получателей — `:userId`), как сейчас. Повторный тик не создаёт второе уведомление.
2. **Тихие часы.** Если `now` в зоне получателя попадает в `[quietStart, quietEnd)` (интервал через полночь — нормальный случай), напоминание **переносится на `quietEnd`** того же/следующего дня; в уведомлении ничего не отправляется сейчас. Перенос — не более 12 часов.
3. **Одно «повторное».** Если напоминание доставлено и через `followupAfterMin` минут задача всё ещё не `done` и напоминание не `paused/done`, отправляем **ровно одно** повторное уведомление (`idempotencyKey: reminder:<id>:<runAt>:followup`). Больше — никогда.
4. **Просроченные задачи.** Отдельное напоминание не создаём; при тике по задаче с `dueAt < now` и `status=open` — **одно** уведомление «срок прошёл» (`idempotencyKey: overdue:<taskId>:<dueDate>`).
5. **Поручения.** Исполнителю — при создании поручения (`assignment:<taskId>:<assigneeUserId>`); поручившему — когда поручение закрыто или отклонено (`assignment:<taskId>:<status>`).
6. **Напоминание привязано к задаче** (`task_id`): закрытие задачи (`done`/`cancelled`) переводит связанные напоминания в `done`.
7. **Комнатные напоминания** (`scope='chat'`): уведомления получают все участники комнаты (существующий fan-out `GRIHA_REMINDER_FANOUT` сохранить).
8. **Каналы**: `telegram`, `webpush`, `both` — как сейчас; по умолчанию — `schedule_prefs.default_channel`.

### 5.6. Сводка дня
- Утренняя сводка (`/api/app/digest`) дополняется: «сегодня» (события+задачи на сегодня по локальной зоне), «просрочено» (список), «ближайшее напоминание».
- Время отправки — `digest_at` из `user_settings` (по умолчанию 08:00 локального времени). Планировщик сводки добавлен в `dispatchDueReminders`; `digest_sent_on` ставится в момент успешного создания уведомления (idempotency key не даёт отправить дважды за день).
- В UI/уведомлениях: Telegram `reply_markup` + `tt:`-callback, PWA service worker + подписанный одноразовый `x-griha-action-token` (§10 плана).

---

## 6. Гриша (инструменты и правила поведения)

Расширить существующие инструменты (реестр — `apps/api/src/app/turns/worker.ts`, `tool-packs.ts`, `context-builder.ts`). Точные схемы аргументов:

| Инструмент | Аргументы | Что делает |
|---|---|---|
| `task_create` | `{ title, details?, dueAt?, timezone?, priority?, roomId?, assigneeUserId?, idempotencyKey? }` | Создаёт задачу/поручение; возвращает `{ task, deduplicated }`; `version` не принимает |
| `task_update` | `{ id, title?, details?, dueAt?, priority?, status?, assigneeUserId? }` | Меняет; перенос срока пересчитывает `relative`-напоминания |
| `task_complete` | `{ id, version? }` | Закрывает (`done`) |
| `task_accept` | `{ id, version? }` | Принимает поручение (`open → in_progress`, только исполнитель) |
| `task_decline` | `{ id, reason?, version? }` | Отклоняет поручение (`open → cancelled`, только исполнитель) |
| `task_list` | `{ status?, scope?, from?, to? }` | Список (как `GET /tasks`) |
| `event_create` | `{ title, startsAt, endsAt, allDay?, timezone?, location?, roomId?, details? }` | Создаёт событие |
| `event_update` | `{ id, …поля }` | Меняет событие |
| `agenda_list` | `{ from, to, scope? }` | Внутренний агрегат как `GET /api/app/calendar` (сжато: дни + элементы) |
| `calendar_list` | — | **Внешний** календарь через connectors (не изменяется) |
| `reminder_create` | `{ text, at?\|kind+schedule/before, taskId?, timezone?, channel? }` | Создаёт напоминание; `at` — legacy-совместимость |
| `reminder_update` | `{ id, text?, before?, schedule?, status? }` | Меняет |
| `reminder_cancel` | `{ id }` | `status='cancelled'` |

**Обязательные правила поведения Гриши:**
1. **Сначала понять, потом создать.** Если дата/время неоднозначны («в пятницу», «вечером») — задать **один** уточняющий вопрос, ничего не создавая. Если время в прошлом — уточнить.
2. **Никогда не действовать за другого человека без его просьбы**: поручение создаётся только по явной просьбе участника комнаты; массовые рассылки запрещены.
3. **Предложение вместо действия** — для «догадок» (повторяющиеся просьбы, «может, напомнить?»): сначала спросить, создать только после «да». Предложение хранится в `pending_proposals` (§4.6 плана): живёт 1 час (`expires_at`), подтверждение исполняет `payload_json` через тот же валидирующий слой, что и прямой инструмент; одноразово, чужое нельзя, просроченное гаснет; аудит `proposal.created/accepted/declined/expired`.
4. **Каждое действие — сообщением в чат** (текст-шаблон ниже). Никаких «тихих» изменений.
5. **Не создавать дубли**: если такой же активный объект уже есть — ответить «уже есть: <…>» и показать существующий.
6. **Чужое — нельзя**: попытка изменить чужую задачу/комнату → вежливый отказ с причиной (`forbidden`).

Шаблоны ответов (русский, коротко):
- создание задачи: `Записал: «Купить воду» — завтра 18:00.`
- создание напоминания: `Напомню завтра в 18:00: купить воду.`
- перенос: `Перенёс «Купить воду» на понедельник, 12:00.`
- поручение: `Поручил Ане: «Заказать воду» — до пятницы.`
- закрытие: `Готово: «Купить воду».`
- уточнение: `Во сколько напомнить — в 18:00 завтра?`
- отказ по правам: `Не могу: нет доступа к комнате «Склад».`

---

## 7. Интерфейс (apps/secretary)

Всё — за флагом `calendarTasksV2` (добавить в `src/lib/flags.ts`, дефолт `false`; при `false` — ровно текущее поведение, ни один существующий экран не меняется).

### 7.1. Экран «Календарь» (`screen = "calendar"`)

- Добавить `"calendar"` в `Screen` (`src/types.ts`), в пункт меню (`NAV` в `src/app.ts`, иконка из `icon()`), в маршрутизацию `screenHtml()`.
- **Три вида**: `Неделя` (по умолчанию), `День`, `Месяц` — переключатель `[data-action="calendar-view"]` с `data-view="week|day|month"`.
- **Навигация по датам**: `[data-action="calendar-prev"]`, `[data-action="calendar-next"]`, `[data-action="calendar-today"]`.
- **Сетка**: 7 столбиков (неделя) / 7×N (месяц) / один список (день). В каждой ячейке — число, отметка «сегодня», **точки** по видам (встреча/задача/напоминание) и до 2 названий первых дел.
- **Список дня** (под сеткой или в колонке): элементы дня по времени: `время · название · вид · статус`; клик по элементу — карточка дела.
- **Карточка дела** (`[data-action="calendar-item-open"] data-kind data-id`): что, когда, кто (для поручений), статус, кнопки: «Готово» (`task-complete`), «Перенести» (`task-reschedule` → поле даты/времени), «Открыть чат», «Удалить» (мягко).
- **Кнопка «Добавить»** (`[data-action="calendar-new"]`): выбор «Задача / Событие / Напоминание», затем форма (название, дата/время, для события — конец, для напоминания — «за сколько до» или «когда»).
- **Пустое состояние дня**: «На этот день ничего нет» + кнопка «Добавить».
- Данные берутся из `GET /api/app/calendar?from=&to=` — **не** склеивать из `/tasks` и `/events` на клиенте.

### 7.2. Экран «Задачи» (обновить существующий `src/screens/tasks.ts`)

- **Фильтры** (`[data-action="tasks-filter"] data-filter=…`): `all` (по умолчанию), `mine`, `rooms`, `overdue`, `done`, `cancelled`.
- Просроченные — **первым блоком**, красным («Просрочено», с числом).
- В карточке задачи: название, срок (по локальному времени), приоритет, комната/исполнитель (если есть), кнопки: «Готово», «Перенести», «Удалить».
- Кнопка «Новая задача» открывает форму (уже есть `#task-title`, `#task-due` — сохранить существующие id и `data-action`, чтобы не сломать старый e2e).
- Сохранить существующие `data-action="task-done"`, `task-delete`, `reminder-snooze`, `reminder-delete`.

### 7.3. Поручения в комнате

- В треде комнаты карточка задачи (`task_card` ui_json / карточка в сообщении) показывает: «Поручил: Иван», «Делает: Аня», срок, статус; кнопки для исполнителя: «Принять», «Отклонить»; для остальных — «Готово» (если можно).
- `data-action`: `task-accept`, `task-decline`, `task-complete` (уже есть), с `data-task-id`.

### 7.4. Уведомления в приложении

- Входящее напоминание (через существующий механизм уведомлений) — показывает заголовок, текст, кнопки «Готово» / «+15 минут», ссылку «Открыть задачу».

### 7.5. Обязательные требования к интерфейсу
- `<h1>` на каждом экране (включая мобильный).
- Все иконочные кнопки с `aria-label` (и `title`), иконки — через `icon()`.
- Тач-цели ≥ 44×44 px; поля ввода на мобильном `font-size: 16px`.
- Нет горизонтального скролла на 320/390/1440 px.
- Даты/время показываются в локальном часовом поясе пользователя.
- Проверки состояний: `loading` (скелет), `empty`, `error` с кнопкой «Повторить».
- Никаких `undefined`/`NaN` в тексте.

---

## 8. Флаг и совместимость

- `calendarTasksV2: false` по умолчанию. Включение: `?ff=calendarTasksV2:1` или localStorage.
- Старые тесты и старые сценарии обязаны работать **как раньше** при `false`.
- API-эндпоинты работают независимо от флага (флаг — только про UI), но новые поля в ответах существующих `/tasks` и `/reminders` — **аддитивные** (`roomId`, `assigneeUserId`, `overdue`, `version`), старые поля не переименовывать и не удалять.
- Выключатель API: `GRIHA_CALENDAR_TASKS_DISABLED=1` отключает новые маршруты `/events`, `/calendar`, `/schedule-prefs`, `/proposals` (404 `feature_disabled`).

---

## 9. Тесты (обязательный минимум)

### 9.1. Unit (packages/secretary-data, packages/secretary-core)
1. Миграция старой БД → новые колонки/таблицы, старые строки читаются.
2. `createTask` личная / в комнате / поручение (поля, статус, `acceptedAt`).
3. `listTasks`: видимость (своё + комнаты), фильтры `status`/`scope`/`from`/`to`, порядок (просроченные → срок → приоритет).
4. Дедупликация: один `idempotencyKey` → одна запись, `deduplicated: true`; авто-дедуп по title+dueAt+owner в пределах 24 часов; после 24 часов — новая запись.
5. `events`: валидация `endsAt >= startsAt`, `allDay`, пересечение с диапазоном для `GET /calendar`.
6. `calendar`: границы дня по зоне пользователя, `counts`, сортировка, лимит 62 дня → `validation_error`.
7. Повторы: 5 шаблонов + переход через полночь, через 31-е число, через 29 февраля, DST-переход (Europe/Berlin).
8. `relative`-напоминание: `next_run_at = dueAt − before`; после `PATCH dueAt` — пересчитано; после `done` задачи — `done`.
9. Тихие часы: `now` внутри `[quietStart, quietEnd)` → перенос на `quietEnd`; интервал через полночь; ровно одно повторное уведомление (`followupAfterMin`); `0` — отключено.
10. Просрочка: ровно одно уведомление `overdue:<taskId>:<dueDate>` на задачу в сутки.
11. Права: чужую личную задачу изменить нельзя (404); участник комнаты видит её задачи; `viewer` не может создавать; принять/отклонить может только исполнитель.
12. Инструменты: `task_create`/`event_create`/`reminder_create` с неоднозначной датой → уточняющий вопрос (без создания); с прошедшей датой → уточнение; с дублем → «уже есть» (без создания).

### 9.2. API-тесты (`apps/api`, по образцу существующих тестов маршрутов)
- Все коды ответов из §4 (200/400/403/404) и форма ответа.
- Идемпотентность на `POST`.
- `overdue` и порядок в `GET /tasks`.
- `PATCH /tasks/:id` со сменой `dueAt` → `next_run_at` relative-напоминания изменился.

### 9.3. e2e (Playwright, `e2e/calendar-tasks.spec.ts`; фикстуру `e2e/fixture-server.mjs` расширить)
При `?ff=calendarTasksV2:1`:
1. Открыть «Календарь» из меню → виден `<h1>Календарь</h1>`, 7 ячеек недели, переключение неделя/день/месяц, «Сегодня».
2. Создать задачу с сроком на завтра → она появляется в нужном дне календаря и в «Задачах».
3. Создать событие (начало/конец) → видно в календаре; попытка конца раньше начала → сообщение об ошибке, событие не создано.
4. Создать напоминание «за 1 день до срока» → в карточке задачи видно напоминание; перенести срок → напоминание переехало.
5. Фильтры «Задачи»: просроченные видны первым блоком с числом; фильтр `mine`/`rooms` работает.
6. Поручение в комнате: владелец поручает → исполнитель видит кнопки «Принять/Отклонить» → «Принять» → «Готово» → статус виден обоим.
7. Чужое нельзя: у участника нет кнопки/получает 403 на изменение чужой личной задачи.
8. При `calendarTasksV2:0` меню «Календарь» отсутствует, старый экран «Задачи» работает как раньше (регресс-проверка).

### 9.4. Что обязано остаться зелёным (без правок тестов!)
- Эталонный baseline — §1.2.1 плана `docs/CALENDAR-TASKS-V2-PLAN.md`: `apps/secretary` 195, `packages/secretary-data` 68, `apps/api` 789 (782 pass / 2 известных fail `approval-push` / 5 skipped), e2e 60 (кроме известных 2 `media-notes`). Песочные отклонения — §1.3.1 плана.
- `npm test -w apps/secretary`, `npm test -w packages/secretary-data`, `npm test -w apps/api` — не хуже baseline + новые тесты; `reminders.test.ts` без правок.
- `npm run build -w apps/secretary`, `node scripts/size-budget.mjs` — в лимитах (app.js ≤ 70 KB gzip, styles.css ≤ 35 KB gzip, runtime ≤ 8 KB).

---

## 10. План работ (этапы; каждый — отдельный PR, можно параллелить там, где нет зависимостей)

| Этап | Содержание | Готово, когда |
|---|---|---|
| **1. Данные** | Миграции (§2), методы `SecretaryStore` для tasks/events/reminders/schedule_prefs, unit-тесты 1–6 | `npm test -w packages/secretary-data` зелёный, миграция старой БД проверена |
| **2. API** | Маршруты §4, права §3, расширение `permissions.ts`, API-тесты | все контракты и коды ответов покрыты тестами |
| **3. Будильник** | §5.5: тихие часы, повторное, просрочка, `relative`, пересчёт при переносе, 5 шаблонов повторов; unit-тесты 7–10 | тесты будильника зелёные, дублей нет |
| **4. Гриша** | §6: расширить инструменты и правила, обновить `context-builder` (подсказки инструментов), unit-тесты 12 + eval-кейсы | инструменты вызываются при «напомни/запиши/перенеси/поручи», уточняющие вопросы работают |
| **5. Интерфейс** | §7: экран «Календарь», обновлённый «Задачи», поручения в комнате, уведомления, флаг `calendarTasksV2` | e2e §9.3 зелёные; старые e2e зелёные при `false` |
| **6. Приёмка** | Прогон §9.4 + ручная проверка сценариев из `docs/CALENDAR-TASKS-V2.md` §5 | все проверки зелёные, отчёт приложен к PR |

**Порядок коммитов/PR:** 1 → 2 → 3 → 4 → 5 → 6. Флаг включается по умолчанию **только после** этапа 6 и отдельным PR.

---

## 11. Не входит в задачу (не делать)

- Внешние календари (Google/Яндекс/CalDAV/.ics) — отдельная задача.
- Дизайн 2027 / новый каркас / переписывание `app.ts`-рендера — **не трогать** (был откат, см. `docs/DESIGN-2027-ARCHIVE.md`).
- Повторяющиеся **события** (RRULE у событий) — только у напоминаний.
- Совместное редактирование события, приглашения участников на событие (attendees) — не сейчас.
- Часовые пояса «на лету» (смена зоны в настройках) — берём `users.timezone`, смена — отдельная задача.
- Голосовой ввод и офлайн-очередь — уже есть, менять не нужно; новые действия должны просто работать через существующий механизм.
- Не менять дефолты существующих фича-флагов; не добавлять новых зависимостей без необходимости.

---

## 12. Definition of Done (чек-лист для PR)

- [ ] Все пункты §2–§8 реализованы; новых открытых вопросов нет.
- [ ] `npm test` по затронутым пакетам и `npm test -w apps/secretary` — зелёные.
- [ ] `npm run build -w apps/secretary` — успешно; `node scripts/size-budget.mjs` — в лимитах.
- [ ] e2e §9.3 (новые) и §9.4 (старые, **без правки их ожиданий**) — зелёные.
- [ ] Флаг `calendarTasksV2` по умолчанию `false`; при выключенном флаге интерфейс не изменился.
- [ ] В консоли браузера — нет ошибок на новых экранах.
- [ ] В PR — короткое описание: что сделано, какие решения приняты, как проверить руками (3–5 шагов).
- [ ] Обновлён `docs/CALENDAR-TASKS-V2.md` только в части «что уже есть в коде» (не переписывать описание).

---

## 13. Подсказки по коду (где что лежит сейчас)

| Что | Файл |
|---|---|
| Задачи/напоминания в хранилище | `packages/secretary-data/src/store.ts` (таблицы `tasks` ~стр. 651, `reminders` ~668, методы ~7592–7760) |
| Маршруты задач/напоминаний | `apps/api/src/routes/app/tasks.ts` |
| Права (capability `tasks`) | `apps/api/src/app/auth/permissions.ts` (~стр. 110) |
| Будильник и инструменты Гриши | `apps/api/src/app/turns/worker.ts` (`dispatchDueReminders` ~1003, `nextRecurrence` ~241, `task_create` ~2117, `reminder_create` ~2230) |
| Наборы инструментов/подсказки | `apps/api/src/app/turns/tool-packs.ts`, `context-builder.ts` |
| Уведомления и сводка | `apps/api/src/app/notifications/`, `apps/api/src/routes/app/digest.ts` |
| Экран «Задачи» | `apps/secretary/src/screens/tasks.ts`, действия — `src/events/workspace.ts` (`task-done`, `task-delete`, `reminder-snooze`) |
| Меню/экраны/маршрутизация | `apps/secretary/src/app.ts` (`Screen`, `NAV`, `screenHtml`), `src/types.ts` |
| Флаги | `apps/secretary/src/lib/flags.ts` |
| Фикстура для e2e | `e2e/fixture-server.mjs` |
