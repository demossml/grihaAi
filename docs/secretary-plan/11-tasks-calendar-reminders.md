# 11. Задачи, напоминания и календарь

## 1. Цель
Секретарь помнит задачи и напоминает о них в нужное время/канал (Telegram, Web Push), умеет работать с календарём (v2) и не спамит.

## 2. Текущее состояние
- `apps/agent/src/services/reminders/GroupReminderService.ts`, `detect-reminder.ts` — групповые напоминания (regex).
- `apps/agent/src/cron/deterministic-tasks.ts` — детерминированные cron-задачи.
- `apps/agent/src/runtime/proactive/*` — проактивные nudge/decision.
- `apps/agent/src/runtime/notifications/policy.ts` — политика уведомлений.
- `apps/agent/src/providers/providers.ts` — `noopCalendarProvider` (точка интеграции).
- `GRIHA_TZ` (по умолчанию `Europe/Moscow`).

## 3. Модель
### 3.1. Task
```ts
export interface TaskRecord {
  id: string; tenantId: string; userId: string;
  title: string; details?: string;
  status: "open" | "in_progress" | "done" | "cancelled";
  priority?: "low" | "normal" | "high";
  dueAt?: string;             // ISO UTC
  timezone: string;           // IANA
  source: "chat" | "pwa" | "reminder" | "calendar";
  conversationId?: string;
  createdAt: string; updatedAt: string; completedAt?: string;
}
```
### 3.2. Reminder
```ts
export interface ReminderRecord {
  id: string; tenantId: string; userId: string; taskId?: string;
  text: string;
  schedule: { kind: "once"; at: string } | { kind: "rrule"; rrule: string; dtstart: string };
  timezone: string;
  channel: "telegram" | "webpush" | "both";
  status: "active" | "paused" | "done" | "cancelled";
  nextRunAt?: string; lastRunAt?: string;
  createdAt: string; updatedAt: string;
}
```
- Recurrence: `rrule` (пакет `rrule` или собственная реализация для daily/weekly/monthly) + `Intl.DateTimeFormat` для TZ; DST-корректность (rrule в UTC/локальном времени с tz).
- Одноразовые: `at` ISO; при создании вычислять `next_run_at`.

## 4. Семантика
- Естественный язык: «напомни завтра в 10 позвонить Ивану» → tool `reminder_create` парсит дату/время (фраза + `now` + TZ) → `reminder` + опционально `task`.
- Уточнение при неоднозначности: если дата/время не распознаны — спросить, не создавать наугад.
- Напоминание доставляется: `notification` запись → dispatcher → Telegram/WebPush; после успешной доставки `lastRunAt`, `nextRunAt` = следующее срабатывание (или status done).
- Просрочка: если бот был выключен и `next_run_at` прошёл > N часов (например, 24 ч) — для одноразовых можно пометить `missed`/отправить с пометкой «просрочено» (настройка), не спамить пачкой.
- Snooze: сдвиг `next_run_at` на N минут; сохранить исходное правило.

## 5. Scheduler
```text
loop every 15–30s (или cron-триггер):
  SELECT reminders WHERE status='active' AND next_run_at <= now ORDER BY next_run_at LIMIT 50
  for each: enqueue notification (idempotency key reminderId+next_run_at)
  trigger dispatcher (Telegram/WebPush)
  update next_run_at / status
```
- В v1 — в процессе `apps/agent` (рядом с cron worker) или `apps/api`? Лучше в agent worker (у него доступ к Telegram bot sender); WebPush может отправлять API. Единый dispatcher в API/agent через `notifications` таблицу; выбирает тот, кто может доставить (Telegram — agent, WebPush — API).
- Блокировка: `UPDATE ... WHERE next_run_at = ?`/lease, чтобы два процесса не отправили дважды.
- Идемпотентность уведомления: `UNIQUE(reminder_id, scheduled_for, channel)`.

## 6. Календарь (v2)
- `CalendarProvider` (существующий интерфейс в `apps/agent/src/providers/providers.ts`):
  - `readEvents(userId, range)` / `writeEvent` / `deleteEvent` (добавить методы);
  - реализации: Google Calendar API (OAuth2), Microsoft Graph (OAuth2); токены шифруются в vault.
- Tools: `calendar_list_events` (диапазон), `calendar_create_event` (approval), `calendar_find_free_slots` (по рабочим часам из настроек).
- Синхронизация: OAuth callback в `/api/app/integrations/calendar/callback`; хранить refresh_token зашифрованным; периодический sync (incremental) для сводки дня.
- Утренний дайджест: cron 08:00 local → собрать календарь + задачи + напоминания → отправить в Telegram/PWA (настройка).

## 7. API
| Метод | Путь | Описание |
|---|---|---|
| GET/POST | `/api/app/tasks` | список/создание; `?status=open&due=...` |
| PATCH/DELETE | `/api/app/tasks/:id` | изменение/удаление |
| GET/POST | `/api/app/reminders` | список/создание |
| PATCH/DELETE | `/api/app/reminders/:id` | изменение/пауза/удаление |
| POST | `/api/app/reminders/:id/snooze` | `{minutes}` |
| GET | `/api/app/reminders/upcoming?limit=10` | ближайшие |
| GET/POST | `/api/app/integrations/calendar/*` | OAuth/статус (v2) |

Все операции проверяют `tenant_id/user_id`; создание напоминания валидирует TZ и дату.

## 8. Где код
```text
packages/secretary-core/src/tasks.ts
packages/secretary-data/src/repos/task-repo.ts
packages/secretary-data/src/repos/reminder-repo.ts
apps/agent/src/services/reminders/secretary-reminders.ts  # CRUD + parse + schedule
apps/agent/src/services/app-turns/tools/reminders.ts      # tools reminder_create/list/snooze
apps/agent/src/cron/reminder-dispatcher.ts                # poll + enqueue notifications
apps/agent/src/utils/time.ts                              # TZ/rrule helpers
apps/agent/src/providers/calendar/*                       # Google/MS implementations (v2)
apps/api/src/app/tasks/service.ts
apps/api/src/routes/app/tasks.ts
apps/secretary/src/routes/tasks.tsx
```

## 9. Оптимизация
- Индекс `(status, next_run_at)`; poll раз в 15–30 с; не чаще.
- Уведомления батчить: несколько напоминаний одному user в одну минуту → одно сообщение-список (опционально).
- Кэшировать события календаря на 5–15 минут; incremental sync (syncToken).
- Не будить LLM для простого напоминания: парсинг даты детерминированный (chrono/собственный парсер) + tool; LLM только для сложных формулировок.
- Метрики: reminder_delay_seconds, missed_count, notification_delivery_failures.

## 10. Тестирование
- Unit: парсинг «завтра в 10», TZ/DST (Москва/Европа), rrule daily/weekly, snooze, next_run_at.
- Integration: создать напоминание через чат → scheduler с fake clock → notification создано → доставка (mock Telegram/WebPush) ровно один раз; рестарт не дублирует.
- Edge: просрочка, несколько напоминаний, смена TZ, удаление task с reminder.
- API: CRUD, IDOR (чужой reminder → 404), валидация.
- E2E PWA: создать задачу/напоминание, увидеть в списке, получить Web Push (mock/тест).

## 11. Критерии приёмки
- [ ] Напоминания создаются из чата/PWA и доставляются в Telegram/WebPush без дублей.
- [ ] Время учитывает TZ и DST; snooze/пауза/удаление работают.
- [ ] Задачи CRUD и связь с разговором; просроченные не спамят.
- [ ] Есть тест «бот лежал → после старта одно уведомление/пометка missed».
- [ ] Календарный контракт готов; при отсутствии OAuth — честный «не подключено».

## 12. Риски
- Неточный парсинг дат → переспрашивать, показывать подтверждение «Напомню 19 декабря в 10:00».
- Дубли при нескольких worker → lease/идемпотентность.
- Часовые пояса пользователя и группы различаются → хранить TZ у задачи/напоминания, не только глобальный.
- Web Push на iOS — только установленная PWA; fallback Telegram.
