# Календарь и задачи v2 — отчёт о реализации

Реализовано по `docs/CALENDAR-TASKS-V2-PLAN.md` (редакция 3.0), `docs/CALENDAR-TASKS-V2-SPEC.md` и `docs/CALENDAR-TASKS-V2.md` на базе `origin/main` = `ffe8179a`. UI — только существующий старый PWA (`apps/secretary`), без «Дизайна 2027».

## Что сделано (W0–W6)

- **Документы (W0):** внесены поправки §13 в `CALENDAR-TASKS-V2-SPEC.md`, `CALENDAR-TASKS-V2.md`, `CALENDAR-TASKS-V2-PROMPT.md`; добавлены `CALENDAR-TASKS-V2-PLAN.md`, `COMPETITOR-CALENDAR-TASKS.md`, обновлён `COMPETITOR-ADOPTION.md`.
- **Данные (W1):** миграции `tasks` (room/assignee/assigner/accepted/decline/idempotency/version), `reminders` (kind/before/lease/followup/attempts), `events`, `pending_proposals`, колонки настроек расписания в `user_settings`; backfill `room_id` только для групповых комнат; события — `createCalendarEvent/list/get/update/cancel`; `applyTaskAction`; lease-claim и requeue; `createNotification(nextAttemptAt)`.
- **API (W2):** расширены `/api/app/tasks*` (accept/decline/complete/reopen/snooze, мягкая отмена, ACL комнат, проверки исполнителя, `version` → 409), `/api/app/reminders*` (relative/before, done, snooze, recalc при переносе срока), новые `/api/app/events*`, `/api/app/calendar`, `/api/app/schedule-prefs`, `/api/app/proposals*`; capability `tasks` расширена.
- **Будильник (W3):** `nextOccurrence` (daily/weekdays/weekly/monthly/last day, BYDAY/BYMONTHDAY), crash-safe claim с `attempts`, сброс attempts при успешной финализации, пауза после 5 сорванных подряд, тихие часы персонально через `nextAttemptAt`, ровно один follow-up (в т.ч. для once), одно уведомление о просрочке, утренняя сводка по `digest_at` с `digest_sent_on` при создании уведомления.
- **Гриша (W4):** 8 новых инструментов (`task_update`, `task_complete`, `task_accept`, `task_decline`, `event_create`, `event_update`, `agenda_list`, `reminder_update`) и 3 изменённых (`task_create`, `task_list`, `reminder_create`); `calendar_list` остался внешним; общий валидирующий слой `executeCalendarTaskTool` используется инструментами и `pending_proposals`; подтверждение «да/нет» в чате исполняет/отклоняет предложение; `pending_proposals` с TTL 1 час, ACL и аудитом.
- **Уведомления (W5):** Telegram `reply_markup` с кнопками `tt:done/tt:snooze` и обработчик callback в боте через `getUserByTelegramId` + `applyTaskAction`; PWA web push с подписанным одноразовым `x-griha-action-token` и ветка service worker для задач/напоминаний; существующий approve/reject не изменён.
- **Интерфейс (W6):** экран «Календарь» включён всегда: Неделя/День/Месяц, навигация, «Сегодня», «+ Добавить», создание задач/событий/напоминаний (включая «за N дней до срока»), карточка дела, действия; экран «Задачи»: фильтры (все/мои/комнаты/просрочено/готово/отменённые), блок просроченных, поручения (принять/отклонить/готово/вернуть), связанные напоминания.
- **Флаги:** все клиентские фича-флаги (33, файл `apps/secretary/src/lib/flags.ts`) удалены, поведение включено безусловно; серверный выключатель `GRIHA_CALENDAR_TASKS_DISABLED` также удалён.

## Как проверить руками

1. Сборка: `npm run build`, затем `npm test -w apps/secretary`, `npm test -w packages/secretary-data`, `HOME=/tmp/griha-home-api npm test -w apps/api`.
2. Запустить стенд: `node e2e/fixture-server.mjs`, открыть `http://127.0.0.1:8795/app/`, войти dev-login.
3. Открыть «Календарь»: переключить Неделя/День/Месяц, нажать «Сегодня», создать задачу и событие; проверить, что задача появилась в нужном дне и в «Задачах».
4. В «Задачах» создать напоминание «за 1 день до срока» и перенести срок — напоминание переедет; проверить фильтры и блок «Просрочено».
5. Открыть `http://127.0.0.1:8795/app/` — «Календарь» в меню доступен сразу, старый экран «Задачи» работает.

## Отчёт об итерациях (аудит → 3 чистые итерации → пуш)

- **Аудит (до итерации 1):** найдены и исправлены: ACL `applyTaskAction` для чужой личной задачи (должен быть `task_not_found`), проверка `consumePushActionNonce` по инжектируемому времени, 500 вместо 404 у выключателя календаря, валидация `HH:MM`, селектор открытия формы добавления, поддержка relative-напоминания в UI и карточке задачи.
- **Итерация 1:** найдено: в `DEFAULT_TOOL_MANIFEST` (`packages/decision-core`) не было новых инструментов (и 6 evolution-инструментов из расширений), падал `decision-core`/parity-тест; недетерминированный порядок сообщений с одинаковым `created_at` в контексте комнаты. Исправлено: манифест дополнен, сортировка/курсор в `listSecretaryRoomMessages` переведены на `rowid`; все гейты зелёные. `[не чистая → счётчик сброшен]`
- **Итерация 2:** найдено: диапазон snooze расходился со SPEC (1…10080 вместо 5…1440), выключатель не покрывал `/proposals`. Исправлено; гейты зелёные. `[не чистая → счётчик сброшен]`
- **Итерация 3 (чистая):** `build`, `lint`, `apps/secretary` 195/195, `packages/secretary-data` 74/74, `apps/api` 797/797, `reminders.test.ts` 5/5, `decision-core` 85/85, `tool-catalog` 3/3, `agent` 2095/2095, `test:scripts` 12/12, `size:pwa` в лимитах; e2e 61 passed (новые `calendar-tasks` 4/4), 3 старых падения — известные baseline-расхождения `main` (`.rooms-page` в a11y, `maximum-scale=1` в viewport, `griha-secretary-v36` в ожидании SW; файлы этих экранов/ожиданий не менялись).
- **Итерация 4 (чистая):** тот же полный набор команд — все показатели совпали, новых дефектов/регрессий нет.
- **Итерация 5 (чистая):** тот же полный набор команд — все показатели совпали, новых дефектов/регрессий нет. → **три чистые итерации подряд (3–5), пуш разрешён.**

## Baseline

Эталон §1.2.1 плана: `apps/secretary` 195, `packages/secretary-data` 68, `apps/api` 789 (782 pass / 2 fail `approval-push` / 5 skipped), e2e 60. Факт после изменений: `apps/secretary` 199/199, `packages/secretary-data` 74/74, `apps/api` 797/797 (0 fail, 0 skipped), e2e 61 passed + 3 известных baseline-падения старых тестов; бюджеты PWA: app.js 57.5 KB ≤ 70, runtime 3.9 KB ≤ 8, styles.css 24.8 KB ≤ 35.


## Объединение «Календаря» и «Задач»

- Отдельный экран `screens/tasks.ts` удалён; задачи и напоминания теперь живут внутри экрана «Календарь» в режиме `Задачи` (четвёртый вид рядом с «Неделя/День/Месяц»), с фильтрами, блоком «Просрочено», «Без срока», поручениями и списком напоминаний.
- Создание задач/событий/напоминаний — только через форму «+ Добавить» в Календаре; старые формы и обработчики `create-task`/`create-reminder` удалены.
- Пункт «Задачи» убран из «Ещё»; старый адрес `?screen=tasks` и ссылки из сводки ведут в Календарь в режиме `Задачи`.
