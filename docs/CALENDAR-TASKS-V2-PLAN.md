# План внедрения «Календарь и задачи v2» — редакция 3.0 (финальная)

**Статус:** финальная редакция плана (3.0). Код не менялся — только `docs/`. Изменения 3.0 относительно 2.0 — §2.1.
**База:** `main` = `ffe8179a` (после отката «Дизайна 2027 (v1)», дерево `69649fb`); `git fetch && git pull --ff-only` — «Already up to date». Всё сверено с кодом `main` 2027-01-02.
**Ограничение:** работаем в **старом** интерфейсе `apps/secretary`. Ничего из design-2027 (`p27`/`proto-2027`, новые каркасы, арт-дирекшн, архивы дизайна) не возвращаем и не упоминаем как опору.

**Документы:**
- `docs/CALENDAR-TASKS-V2-PROMPT.md` — промт исполнителю (только описание);
- `docs/CALENDAR-TASKS-V2.md` — описание простыми словами (истории, инварианты);
- `docs/CALENDAR-TASKS-V2-SPEC.md` — исходное ТЗ (контракт, модель, правила, тесты);
- `docs/COMPETITOR-CALENDAR-TASKS.md` — **новый файл этой поставки**: обзор 22 похожих продуктов (источник Части II); в `main` его ещё нет;
- `docs/COMPETITOR-ADOPTION.md` — общий реестр заимствований (про агентские проекты); в эту поставку добавлено дополнение §10 с нашими календарно-задачными заимствованиями.

**Главное правило объёма (исправление ред. 1.1):** обязательный **v2 = ровно SPEC + исправления §4–§13 этого плана**. Всё, что мы увидели у конкурентов сверх SPEC, вынесено в **v2.1 (опционально, §18)** и **бэклог (§19)** и **не входит** в критерии приёмки v2 (§17). SPEC §11 прямо говорит «повторяющиеся события — не в этой задаче» — этот запрет сохраняется для v2.

---

## 0. Цель, ограничения, объём, архитектура и карта документа

**Цель.** Довести до внедрения «Календарь и задачи v2» в **старом** PWA `apps/secretary`: события и календарь, задачи со сроком, напоминания-«будильники» (повторы, тихие часы, follow-up, просрочка), поручения в комнате («кто поручил → кто делает → готово»), инструменты Гриши, уведомления Telegram/PWA с кнопками, утренняя сводка. Источник требований — `SPEC`; этот план уточняет контракт, модель, порядок работ, процесс и гейты.

**Ограничения (обязательные, проверяются на каждом PR):**

| Ограничение | Что это значит в работе |
|---|---|
| «Дизайн 2027 (v1)» откатан (`9388ba8d`, дерево `69649fb`) | UI делаем **только** в существующем старом PWA (`apps/secretary`: `Screen`/`NAV`/`screenHtml`). Ничего из design-2027 (`p27`/`proto-2027`, новые каркасы, арт-дирекшн, архивные ветки и файлы дизайна) не возвращаем, не используем как основу и не упоминаем в PR |
| Этот PR — только `docs/` | Код не меняется; реализация — этапами §14, отдельными PR |
| Всё сверяется с кодом `main` (`ffe8179a`), а не с README и старыми коммитами | Номера строк — по `ffe8179a`; при расхождении верить коду и поправлять план в том же PR |
| Процесс | Каждый этап/PR проходит **аудит → три чистые итерации → пуш в GitHub** (§14.0); без этого пуша нет |
| `reminders.test.ts` | Существующие 5 тестов не правятся и остаются зелёными (§9.1) |
| Объём | v2 = SPEC + поправки §4–§13; всё из обзора конкурентов — только v2.1 (§18) и бэклог (§19), вне критериев §17 |

**Scope / non-goals:**

| В v2 (обязательно, §17) | v2.1 (опционально, §18) | Бэклог (§19) | Не берём (§20) |
|---|---|---|---|
| события + календарь, задачи со сроком, фильтры, поручения в комнате, напоминания (повторы, тихие часы, follow-up, просрочка), кнопки Telegram/PWA, сводка дня, 8 новых + 3 изменённых инструмента Гриши, экран «Календарь», флаг/выключатель | «Сегодня», напоминание по умолчанию, кнопки-ссылки в сводке, напоминание к событию, повторяющиеся **события** | «дата делать», автотайм-блокинг, командный планировщик, OOO, задача из сообщения, внешние календари, «на проверке», выбор времени отсрочки, одно вхождение повтора | гантт, подзадачи, наблюдатели, привычки, карма, автоназначение ИИ, гео, «входящие без исполнителя» |

**Архитектура и границы (что где живёт):**

| Слой | Где | Что меняем в v2 |
|---|---|---|
| Хранилище | `packages/secretary-data/src/store.ts` | миграции §4, `claimDueReminders`/`requeueStaleReminderClaims`, `applyTaskAction`, `version`-UPDATE, `createNotification(nextAttemptAt)`, `pending_proposals` (W4) |
| Чистая логика | `packages/secretary-core` | `nextOccurrence`, `quietDeferUntil`, ACL-помощники, маппинг `NotificationPreferences` |
| Каталог инструментов | `packages/tool-catalog` | 8 новых записей, 3 правки |
| API | `apps/api/src/app/*` (роуты, `appErrorResponse`), `permissions.ts` | маршруты §7.2, коды ошибок, `version`-контракт, capability `tasks` |
| Агент | `apps/api/src/agent/worker.ts`, `context-builder.ts`, промпты | инструменты §8, `pending_proposals` (§4.6), правила/шаблоны |
| Будильник | `worker.ts` (`TurnWorker.tick`, `dispatchDueReminders`), `dispatcher.ts` | sweep §9.2–9.5, сводка §11 |
| Telegram-бот | `apps/agent/.pi/extensions/telegram-bot/` | `tt:`-callback → `applyTaskAction` (§10.1) |
| PWA/SW | `apps/secretary/src` (экраны, `sw.js`, `pwa/outbox.ts`) | экран «Календарь», фильтры, SW-ветка задач, `flags.ts` |
| Внешние календари | `calendar_list` + connectors | не трогаем |

**Карта документа:** §1 репозиторий и baseline · §2 changelog (2.0 и 2.1→3.0) · §3 что есть/меняем · §4 модель данных · §5 права · §6 флаг · §7 API и `version` · §8 инструменты Гриши · §9 будильник · §10 уведомления · §11 сводка · §12 офлайн · §13 поправки к SPEC/V2/PROMPT · §14 этапы, PR, гейты и процесс §14.0 · §15 риски · §16 решения · §17 приёмка · §18 v2.1 · §19 бэклог · §20 не берём · §21 источники · §22 наблюдаемость · §23 rollout и kill switch.

---

## 1. Состояние репозитория и baseline

### 1.1. Проверка репозитория

| Что | Как проверено | Результат |
|---|---|---|
| HEAD | `git fetch origin && git log --oneline -3` | `ffe8179a` = `origin/main`, `git pull --ff-only` → Already up to date |
| Откат редизайна на месте | `git log --oneline -5` | `9388ba8 revert: откат UI «Дизайн 2027 (v1)»…`, `a738da7 docs: вернуть архив дизайна 2027…` |
| `docs/CALENDAR-TASKS-V2-PLAN.md` | `git ls-files docs \| grep CALENDAR` | **в main нет** — файл добавляется этой поставкой |
| `docs/COMPETITOR-CALENDAR-TASKS.md` | `git ls-files docs \| grep -i compet` | **в main нет**; есть только `docs/COMPETITOR-ADOPTION.md`. Файл обзора добавлен в поставку; см. §21 про реестр |

### 1.2. Baseline (замерено 2027-01-02, `node v24.22.1`, `Linux 6.12.122-fly`)

#### 1.2.1. Эталонный CI-baseline (с ним сравнивается каждый PR)

Окружение эталона: чистый Linux-контейнер, `node v24.22.1`, `npm ci` из lock-файла, `$HOME` доступен на запись. Цифры относятся **только** к этому окружению и к `ffe8179a`:

```bash
git fetch origin && git switch main && git pull --ff-only
npm ci                                  # node_modules из lock-файла
npm run build -w apps/mini-app          # БЕЗ этого mini-app.test.ts падает (нет apps/mini-app/dist)
npm test -w apps/secretary              # 195 / 195 pass
npm test -w packages/secretary-data     # 68 / 68 pass
npm test -w apps/api                    # 789 тестов: 782 pass, 2 fail, 5 skipped (~82 c)
npx tsx --test apps/api/src/reminders.test.ts   # 5 / 5 pass
npx playwright test                     # 9 файлов, 60 тестов (в CI с браузерами)
```

| Набор | Эталон | Примечание |
|---|---|---|
| `apps/secretary` unit | **195 / 195** | стабильно |
| `packages/secretary-data` unit | **68 / 68** | стабильно |
| `apps/api` unit | **789: 782 pass, 2 fail, 5 skipped** | 2 падения — **известные**, не наши (§1.3) |
| `apps/api/src/reminders.test.ts` | **5 / 5** | его правки запрещены (§9.1) |
| e2e Playwright | 9 файлов / 60 тестов | `secretary.spec.ts` — 36 тестов, `media-notes.spec.ts` — 2 теста (исторически падали, см. §1.3) |

**Гейт для всех PR v2 (эталон):** «не хуже baseline» = 782 pass / те же 2 известных fail (approval-push) / 5 skipped; новые тесты зелёные; `reminders.test.ts` без изменений и зелёный; e2e — все файлы, кроме известных `media-notes` (2 теста). Перед W1 — отдельным PR (не входящим в v2) чинятся оба approval-push-теста (или переносятся в `test.skip` со ссылкой на issue) — **решение владельца D8**.

### 1.3. Известные падения baseline (общие для любого окружения)

| Тест | Причина (по коду) | Статус |
|---|---|---|
| `apps/api/src/approval-push.test.ts:83` «consumes push action nonces once and ignores expired nonces» | Тест фиксирует `NOW_MS = Date.UTC(2026, 11, 30, 12, 0, 0)` (`approval-push.test.ts:17`), а `store.consumePushActionNonce` чистит старые nonce по **реальному** `Date.now()` (`store.ts:8189–8192`). С 30.12.2026 12:01 UTC nonce удаляется сразу → повторный вызов снова «успешен» | baseline-fail, **не регрессия**. Причина — зависимость теста от даты; лечится отдельным PR (в `consumePushActionNonce` использовать `this.now`, а не `Date.now`) |
| `apps/api/src/approval-push.test.ts:268` «accepts a valid signed push decision once and rejects replay/forgery» | Та же причина: повторный `decide` вместо `approval_token_reused` (409) получает `approval_not_pending`, т.к. nonce не распознан как повтор | baseline-fail, **не регрессия**, тот же PR |
| `apps/api/src/mini-app.test.ts:511` (в исходной формулировке) | `/pult/app.js` → 404, пока не собраны ассеты: `apps/mini-app/package.json:7` (`build`), `apps/mini-app/dist` отсутствует | **не воспроизводится** после `npm run build -w apps/mini-app` (проверено: 16/16 pass). Сборка добавлена в команды §1.2.1 |
| e2e `media-notes.spec.ts` (2 теста) | `.note-stage.voice` / `[data-action="record-video-note"]` отсутствуют — исторически падали | baseline-fail; e2e-прогон — в CI с браузерами |

#### 1.3.1. Локальный/песочный baseline (отклонения и обходы; не эталон)

| Симптом | Причина | Обход |
|---|---|---|
| `EPERM ~/.grish-ai/auth.json` / `config.json` | Конфиг пишется в `~/.grish-ai/` (`packages/config/src/index.ts:7`); `$HOME` недоступен на запись | `export GRISH_AI_HOME=/tmp/grish-home` — переопределяет каталог конфига (`packages/config/src/index.ts:21`; устаревшее имя `GRIHA_HOME` тоже принимается), либо `HOME=/tmp`. Права на `~/.grish-ai` давать не нужно |
| `mini-app.test.ts` 404 на `/pult/app.js` | не собран `apps/mini-app/dist` | `npm run build -w apps/mini-app` |
| e2e не запускается | в песочнице нет браузеров Playwright | `npx playwright install chromium` или прогон только в CI |
| `approval-push.test.ts` 2 fail | дата-зависимость теста (§1.3) | окружением не лечится; отдельный PR (D8) |

Песочные цифры эталоном не являются. В отчёте и PR указывать, в каком окружении сняты цифры (эталон §1.2.1 или песочница с перечисленными обходами) — иначе «не хуже baseline» не проверить.

---

## 2. Changelog редакции 2.0 (что исправлено относительно ред. 1.1)

| № | Что было в 1.1 | Что исправлено в 2.0 | Чем подтверждено (код/документ) |
|---|---|---|---|
| 1 | Ссылка на `docs/COMPETITOR-CALENDAR-TASKS.md`, которого нет в `main` | Файл обзора добавлен в поставку как реальный документ; ссылки на него корректны; в §21 описан реестр `COMPETITOR-ADOPTION.md` и добавленное туда дополнение | `git ls-files docs` — в main он отсутствовал; `docs/COMPETITOR-ADOPTION.md` есть |
| 2 | Часть II раздувала объём v2 (повторы событий, напоминания к событиям, «Сегодня», напоминание по умолчанию, кнопки в сводке) и включала W6a в приёмку | Разделено жёстко: **v2 = SPEC + исправления**; всё новое — **v2.1 (§18)** и **бэклог (§19)**; приёмка v2 (§17) не содержит ни одного пункта без ответа владельца | SPEC §11 («повторяющиеся события — не в этой задаче»), PROMPT «Границы: что НЕ делать» |
| 3 | Claim напоминаний: `UPDATE reminders SET next_run_at = NULL …` — при падении процесса напоминание терялось | Lease-claim по образцу уведомлений: `claimed_at`/`claim_token`/`attempts`/`last_error`, `next_run_at` **не обнуляется**, requeue по истечении лизы, идемпотентность уведомлений по ключу | `store.ts:7911–7929` (`claimDueNotifications`, lease 120 с), `store.ts:8150–8155` (`requeueStaleNotifications`) |
| 4 | Follow-up искался при `reminder.status='active'`, но одноразовое напоминание после срабатывания получает `status='done'` → follow-up не срабатывал | Явная state machine: follow-up — отдельное поле `followup_at`/`followup_sent_at`, выбирается **независимо от status** (кроме `cancelled`); описано, как закрывается/отменяется; учтено, что `updateReminder` не умеет очищать `next_run_at` | `worker.ts:1044–1053` (сейчас ставит `status: "done"` для once), `store.ts:7744–7766` (`patch.nextRunAt ?? cur.nextRunAt ?? null` — очистить нельзя) |
| 5 | Тихие часы для комнатных напоминаний: оставался без ответа вопрос о том, отправит ли следующий sweep остальным получателям | Зафиксировано одно правило: **перенос на уровне уведомления, персонально каждому получателю** (`notifications.next_attempt_at = quietEnd` в TZ получателя). Вопросов «?» в проектных местах не осталось | `notifications.next_attempt_at` и `claimDueNotifications` уже учитывают `next_attempt_at <= now` (`store.ts:7916`); `dispatcher.dispatchDue` зовёт `requeueStaleNotifications` (`dispatcher.ts:186–189`) |
| 6 | `version`: в одном месте «обязательное», в другом «необязательное в PATCH» | Один контракт (§7.1): в ответах `Task`/`Event` — всегда; в `PATCH`/переходах — опционален; при переданном несовпадающем — `409 version_conflict`; инструменты Гриши `version` **не передают** (last-write-wins) | — (проектное правило, §7.1) |
| 7 | Не проверялось, что исполнитель поручения — участник комнаты | Добавлена проверка: `assigneeUserId` обязан быть действующим участником комнаты и не `viewer`; иначе `400 assignee_not_room_member` / `assignee_is_viewer`; то же при смене исполнителя. Ошибка понятна Грише | `store.ts:5214–5240` (`getConversationRole`), `core:63` (`"owner"\|"editor"\|"viewer"`), `core:259–274` (`resolveEffectiveRoomRole`) |
| 8 | Telegram-кнопки: «внутренний endpoint + сервисный токен» — без описания, как определяется нажавший | Описаны два варианта; **рекомендация изменена**: бот уже открывает хранилище в процессе (`openSecretaryStore()`) и решает approval-кнопки по `telegram_id` → рекомендуем тот же путь: `tt:`-callback → `getUserByTelegramId(ctx.from.id)` → общий `applyTaskAction(store, actorUserId, …)` с ACL. Внутренний endpoint — запасной вариант, с привязкой токена к тенанту | `apps/agent/.pi/extensions/telegram-bot/index.ts:106, 1148–1154`; `TelegramBotController.ts:997, 1118` (`approve:<id>`); `store.ts:4027` (`getUserByTelegramId`); образец сервисного токена — `apps/api/src/app/index.ts:470–490` |
| 9 | Мелочи: W0-гейт «D1–D7»; «6 новых инструментов» против 8 в §8; не сказано про `conversationId` личного чата; не сказано про `digest_sent_on` при ошибке доставки | W0 требует ответов на **D1–D9** (все блокирующие v2); «8 новых инструментов + 3 изменённых»; `conversation_id` личного чата — допустимый provenance; `digest_sent_on` ставится при создании уведомления, а не при доставке | `worker.ts:2117–2131`, `app.ts:1513, 3765`; инструменты — §8 |
| 10 | Baseline 781/3 «на веру», без окружения | Замерено заново с командами и окружением: **782 pass / 2 fail / 5 skipped** после `npm run build -w apps/mini-app`; оба падения объяснены (зависимость теста от даты), mini-app-падение снято сборкой; описан EPERM `~/.grish-ai/auth.json` | §1.2–1.3 |

### 2.1. Changelog редакции 3.0 (что исправлено относительно 2.0)

| № | Замечание к 2.0 | Что сделано в 3.0 | Где в документе |
|---|---|---|---|
| 1 | `attempts = attempts + 1` на каждом захвате не сбрасывался → повторяющееся напоминание уходило в паузу после 5 успешных срабатываний | `attempts` — счётчик захватов **подряд без успешной финализации**; финализация сбрасывает `attempts = 0`; захват идёт только при `attempts < 5`; пауза — после 5 сорванных подряд; тест «5+ успешных срабатываний не паузят правило» | §4.5, §9.2 (п. 2–5, 8, 9), §13.1, §14 (W1/W3) |
| 2 | `pending_proposals` упоминалась в §8, но отсутствовала в §4 и в миграциях | DDL + правила + индексы в §4.6; создаётся в **W4 / PR-5** (не в W1), с тестом и гейтом | §4.6, §8, §14 (W1, W4) |
| 3 | Один слот `followup_at` на всё напоминание: не описано, что при новом срабатывании `rrule`; правило «только если `created === true` … иначе всё равно» противоречило само себе | Таблица ситуаций для слота (перевзвод на новом срабатывании, замена недоставленного follow-up, сброс `followup_sent_at`); одно правило: follow-up отправлен, когда уведомление с ключом гарантированно существует (`created` любой), затем `followup_sent_at = now`; пауза гасит слот; 6 тестов | §9.3, §13.1, §14 (W3) |
| 4 | `version`-UPDATE с `AND user_id = ?` ломал редактирование комнатной задачи исполнителем/поручителем/`owner` комнаты | Явно: сначала ACL по §5, затем `UPDATE … WHERE id=? AND tenant_id=? AND version=?` без `user_id`; тест на исполнителя, поручителя, `owner` комнаты и 409 | §7.1 |
| 5 | Мелочи | (а) в шапке обзора «20 проектов» → «22 продукта» (в файле 22 карточки); (б) §1.2 разделён на «эталонный CI-baseline» и «локальный/песочный baseline» с обходом `EPERM` через `GRISH_AI_HOME`; (в) W0/PR-1 явно включает `COMPETITOR-CALENDAR-TASKS.md` и §10 `COMPETITOR-ADOPTION.md`; (г) проверено: открытых «?» в проектных разделах нет, D1–D9 закрываются до W1, D10–D11 — только v2.1 | §1.2, §14 (W0), §16, §21 |
| 6 | Не было процесса «аудит → три итерации → пуш» | Новый §14.0 (процесс этапа), ссылки в гейтах §14, §17 (п. 10), §23 | §14.0, §14, §17, §23 |
| 7 | Не было разделов о наблюдаемости и rollout/kill switch; не было §0 (цель/ограничения/архитектура) | Добавлены §0, §22 (наблюдаемость), §23 (rollout и kill switch) | §0, §22, §23 |

---

## 3. Что уже есть / что меняем / что решаем (v2)

| Область | Уже есть в коде `main` | Меняем / добавляем (v2) | Решает владелец |
|---|---|---|---|
| Задачи | `tasks` (`store.ts:651–666`), `createTask/listTasks/updateTask/deleteTask`, `/api/app/tasks` (zod), аудит `task.create`, capability `tasks` (`permissions.ts:110`) | Колонки `room_id`, `assignee_user_id`, `assigned_by_user_id`, `accepted_at`, `decline_reason`, `idempotency_key`, `version`; фильтры/сортировка `GET /tasks`; `accept/decline/complete/reopen`; мягкое удаление | D2 (DELETE), D9 (accept/decline) |
| Kanban-задачи | `routes/app/kanban.ts` — отдельная таблица `workspace_tasks`, статусы `todo/…/cancelled` | **Не трогаем**; в UI и документах — «задачи агента» | — |
| События | Нет | Таблица `events` + `/api/app/events` + `GET /api/app/calendar` | — |
| Напоминания | `reminders` (`store.ts:668–682`), `dueReminders`, `nextRecurrence` (`worker.ts:241–252`), `dispatchDueReminders` (`worker.ts:1003–1053`), `POST /reminders/:id/snooze` (тело `{minutes}` 1…10080), `updateReminder` (не умеет очищать `nextRunAt`) | `kind`/`before_json`, `claimed_at`/`claim_token`/`attempts`/`last_error`, `followup_at`/`followup_sent_at`; throttle+lease-claim; новые шаблоны повторов; тихие часы (через `notifications.next_attempt_at`); `POST /reminders/:id/done`; `minutes` в snooze — необязателен (15) | — |
| Настройки расписания | `user_settings.notify_*` + `NotificationPreferences` (`core:105–117`, `store.ts:8217–8260`) | Колонки `quiet_start`, `quiet_end`, `digest_at`, `digest_sent_on`, `default_channel`, `followup_after_min` в `user_settings`; `GET/PATCH /api/app/schedule-prefs` | — |
| Гриша | `task_create` (`worker.ts:2117`), `task_list`, `reminder_create/list/cancel`, `calendar_list` (**внешний**, `worker.ts:2730–2748`), `TOOL_CATALOG`, `context-builder`, `allowedToolsForUser` | 8 новых инструментов + 3 изменённых (§8); `pending_proposals`; правила «переспросить/предложить/отчитаться» | — |
| Уведомления | `NotificationDispatcher` (`dispatcher.ts`), `claimDueNotifications`/`requeueStaleNotifications`, `createNotification`/`createNotifications`, webpush `actions` до 2 (`dispatcher.ts:162`), SW approval-клик (`sw.js:271–330`) | Telegram `reply_markup`; `tt:`-callback в боте; SW-ветка для задач + action-token; `createNotification` получает `nextAttemptAt` | D3 (актор кнопок) |
| Сводка | `GET /api/app/digest` (on-demand, `digest.ts:7–33`), job `digest` — метрики (`worker.ts:1690–1701`) | Планировщик рассылки по `digest_at` (§11) | D4 (время/канал) |
| Флаг | Только клиентские флаги (`apps/secretary/src/lib/flags.ts`) | `calendarTasksV2` (default `false`) | D1 (нужен ли серверный выключатель) |
| Фронтенд | `Screen`, `NAV`, `screenHtml`, экран «Задачи» (`screens/tasks.ts`), `events/workspace.ts` | Экран «Календарь», фильтры задач, карточки поручений, a11y | — |
| e2e | 9 файлов / 60 тестов, `e2e/fixture-server.mjs` (эндпоинтов `/tasks` нет) | `calendar-tasks.spec.ts` + фикстура | D7 |
| Офлайн | `pwa/outbox.ts` — только тексты/вложения сообщений (`outbox.ts:1–22`) | Ничего: офлайн-создание задач — вне scope | D6 |

---

## 4. Модель данных (v2)

Все изменения — через `ensureColumn` + `CREATE TABLE IF NOT EXISTS` (`store.ts:2032–2051` как образец). Никаких колонок «на будущее» (v2.1/бэклог) в миграциях v2 нет — их добавляют свои PR.

### 4.1. `tasks`

```sql
ALTER TABLE tasks ADD COLUMN room_id TEXT;                -- NULL = личная; иначе id комнаты (conversations.kind='group')
ALTER TABLE tasks ADD COLUMN assignee_user_id TEXT;
ALTER TABLE tasks ADD COLUMN assigned_by_user_id TEXT;
ALTER TABLE tasks ADD COLUMN accepted_at TEXT;
ALTER TABLE tasks ADD COLUMN decline_reason TEXT;
ALTER TABLE tasks ADD COLUMN idempotency_key TEXT;
ALTER TABLE tasks ADD COLUMN version INTEGER NOT NULL DEFAULT 1;   -- оптимистичная блокировка (см. §7.1)
CREATE UNIQUE INDEX IF NOT EXISTS idx_tasks_idem ON tasks(tenant_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_tasks_due ON tasks(tenant_id, due_at);
CREATE INDEX IF NOT EXISTS idx_tasks_room ON tasks(tenant_id, room_id, status);
CREATE INDEX IF NOT EXISTS idx_tasks_assignee ON tasks(tenant_id, assignee_user_id, status);
```

Правила:
- `room_id` заполняется **только** для комнаты (`conversations.kind='group'`, включая `room_type='direct'`).
- `conversation_id` остаётся как «откуда пришла»: **личный чат с Гришей — допустимый provenance** (`conversationId` в `POST /tasks`, `task_create` в worker — `worker.ts:2117–2131`; PWA передаёт текущий чат — `app.ts:1513, 3765`). При этом `room_id` у такой задачи — `NULL`.
- `version` — см. §7.1.

### 4.2. `events` (новая)

```sql
CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  room_id TEXT,                 -- NULL = личное событие; иначе комната (kind='group')
  conversation_id TEXT,         -- provenance (может быть личный чат)
  title TEXT NOT NULL,
  details TEXT,
  starts_at TEXT NOT NULL,      -- ISO UTC
  ends_at TEXT NOT NULL,        -- ISO UTC, >= starts_at
  all_day INTEGER NOT NULL DEFAULT 0,
  timezone TEXT NOT NULL,
  location TEXT,
  status TEXT NOT NULL DEFAULT 'scheduled',  -- scheduled | cancelled
  source TEXT NOT NULL DEFAULT 'chat',
  idempotency_key TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_range ON events(tenant_id, starts_at, ends_at);
CREATE INDEX IF NOT EXISTS idx_events_room ON events(tenant_id, room_id, starts_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_events_idem ON events(tenant_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
```

Повторов событий в v2 **нет** (SPEC §11; `rrule` — v2.1, §18).

### 4.3. Миграция и бэкфилл

```sql
UPDATE tasks SET room_id = conversation_id
 WHERE room_id IS NULL AND conversation_id IS NOT NULL
   AND conversation_id IN (SELECT id FROM conversations WHERE kind = 'group');
```

Тесты миграции (обязательны):
1. `kind='personal'` + `tasks.conversation_id = conv.id` → `room_id IS NULL` (регресс-тест от ошибки исходного плана; сценарий «попросил Гришу в личном чате»).
2. `kind='group'` (включая `room_type='direct'`) → `room_id = conv.id`.
3. `conversation_id IS NULL` → `room_id IS NULL`.
4. Задача комнаты не видна в `scope=mine`, личная — не видна в `scope=rooms`.
5. Повторный запуск миграции идемпотентен.

### 4.4. Настройки расписания — колонки `user_settings`

```sql
ALTER TABLE user_settings ADD COLUMN quiet_start TEXT NOT NULL DEFAULT '23:00';
ALTER TABLE user_settings ADD COLUMN quiet_end TEXT NOT NULL DEFAULT '08:00';
ALTER TABLE user_settings ADD COLUMN digest_at TEXT NOT NULL DEFAULT '08:00';
ALTER TABLE user_settings ADD COLUMN digest_sent_on TEXT;          -- YYYY-MM-DD в TZ пользователя
ALTER TABLE user_settings ADD COLUMN default_channel TEXT NOT NULL DEFAULT 'both'; -- telegram|webpush|both
ALTER TABLE user_settings ADD COLUMN followup_after_min INTEGER NOT NULL DEFAULT 180; -- 0 = выключено
```

Маппинг на `NotificationPreferences` (не дублируем):
- `notify_reminders=false` → напоминания не создают уведомлений (но `next_run_at` двигается как обычно);
- `notify_tasks=false` → нет уведомлений о поручениях и просрочке;
- `notify_digests=false` → сводка не отправляется (`digest_sent_on` не трогаем);
- `default_channel` → используется, если у напоминания `channel` не задан (сейчас `createReminder` ставит `'both'`, `store.ts:7722`);
- `repeatImportant` **не** переиспользуем под follow-up (это про непрочитанные пуши).

### 4.5. `reminders`

```sql
ALTER TABLE reminders ADD COLUMN kind TEXT NOT NULL DEFAULT 'absolute'; -- absolute | relative
ALTER TABLE reminders ADD COLUMN before_json TEXT;     -- {"days":1,"hours":0,"minutes":0} для relative
ALTER TABLE reminders ADD COLUMN claimed_at TEXT;      -- lease-claim (см. §9.2)
ALTER TABLE reminders ADD COLUMN claim_token TEXT;
ALTER TABLE reminders ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0; -- захватов ПОДРЯД без успешной финализации; успешная финализация сбрасывает в 0 (§9.2)
ALTER TABLE reminders ADD COLUMN last_error TEXT;
ALTER TABLE reminders ADD COLUMN followup_at TEXT;     -- когда отправить единственное «напоминаю ещё раз» (§9.3)
ALTER TABLE reminders ADD COLUMN followup_sent_at TEXT;
CREATE INDEX IF NOT EXISTS idx_reminders_followup ON reminders(followup_at) WHERE followup_at IS NOT NULL;
```

Правила:
- `kind='relative'` требует `task_id NOT NULL` и `before ≥ 0` и ≤ 30 дней; при `PATCH due_at` задачи `next_run_at` пересчитывается; закрытие/отмена задачи (`done`/`cancelled`) переводит связанные напоминания в `done`, гасит `next_run_at` и `followup_at`.
- `attempts` — не «сколько раз сработало», а «сколько захватов подряд не дошли до финализации» (сорванный lease, падение, ошибка). Успешная финализация сбрасывает `attempts = 0` (§9.2), поэтому долгоживущее повторяющееся напоминание в паузу не уходит; в `paused` попадает только после 5 сорванных подряд.
- `followup_at`/`followup_sent_at` — один слот на напоминание, всегда для **последнего** срабатывания (`last_run_at`); семантика перевзвода — §9.3.
- Относительное напоминание к **событию** — v2.1 (§18), в v2 `event_id` нет.

### 4.6. `pending_proposals` — создаётся в W4 / PR-5 (НЕ в W1)

Хранилище «предложений» Гриши для правила «сначала предложить — потом сделать» (SPEC §6, §8). W1–W3 её не используют, поэтому DDL едет в **PR-5 (W4)** вместе с кодом и тестами; в миграции W1 (PR-2) таблицы нет.

```sql
CREATE TABLE IF NOT EXISTS pending_proposals (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,                  -- кому предложено (кто может подтвердить)
  conversation_id TEXT NOT NULL,          -- где предложено
  room_id TEXT,                           -- комната, если предложение комнатное
  kind TEXT NOT NULL,                     -- "task" | "event" | "reminder" | "assignment"
  payload_json TEXT NOT NULL,             -- аргументы инструмента; при подтверждении валидируются заново
  status TEXT NOT NULL DEFAULT 'pending', -- pending | accepted | declined | expired
  expires_at TEXT NOT NULL,               -- created_at + 1 час
  created_at TEXT NOT NULL,
  resolved_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_pending_proposals_lookup
  ON pending_proposals(tenant_id, user_id, conversation_id, status, expires_at);
```

Правила: живёт 1 час (`expires_at = created_at + 1 час`); подтверждение («да»/кнопка) исполняет `payload_json` **через тот же валидирующий слой, что и прямой вызов инструмента** (ACL §5, `version`-контракт §7.1, идемпотентность), затем `status='accepted'` и `resolved_at`; отказ → `declined`; просроченное не исполняется (`expired`), чистится тем же sweep, что и остальное; чужое предложение подтвердить нельзя (`user_id` не совпал → `404`); одно предложение исполняется один раз (`status='pending'` в `UPDATE … WHERE id=? AND status='pending'`). Аудит: `proposal.created`, `proposal.accepted`, `proposal.declined`, `proposal.expired`.

Тесты W4 (PR-5): подтверждение своего предложения → действие выполнено; повторное подтверждение → `404`/`409` (не исполняется дважды); чужое → `404`; просроченное → не исполняется; предложение комнатного поручения с исполнителем не из комнаты → при подтверждении та же ошибка `assignee_not_room_member`, предложение остаётся `pending`/`declined`.

---

## 5. Права и видимость

Роли комнаты: `ConversationMemberRole = "owner" | "editor" | "viewer"` (`packages/secretary-core/src/index.ts:63`), эффективная роль — `resolveEffectiveRoomRole` (`:259–274`), `store.getConversationRole` (`store.ts:5214–5240`). Capability `tasks` — правило `permissions.ts:110` расширяется на `/events`, `/calendar`, `/schedule-prefs`.

| Действие | Кто может |
|---|---|
| Читать личные задачи/события | только владелец (`user_id == user.id`) |
| Читать задачи/события комнаты | все участники комнаты (`getConversationRole(...) !== null`) |
| Создать личное | любой с capability `tasks` |
| Создать в комнате (задача/событие/поручение) | роль `owner` или `editor`; `viewer` → `403 conversation_read_only` (как сейчас `tasks.ts:60`) |
| **Назначить исполнителя поручения** | поручитель — `owner`/`editor` комнаты; **исполнитель обязан быть действующим участником комнаты и не `viewer`** |
| Принять / отклонить поручение | только исполнитель (`assignee_user_id == user.id`) |
| Закрыть поручение (`done`), переназначить | исполнитель · поручивший · `owner` комнаты |
| Изменить/закрыть чужую личную задачу | никто → `404 task_not_found` |
| Удалить (`DELETE`) | тот, кто может изменять → мягкая отмена |
| Свои напоминания и настройки расписания | только владелец |
| Комнату удалили/архивировали | задачи и события комнаты → `cancelled`, `room_id` сохраняется |

**Проверка исполнителя (`POST /tasks`, `PATCH /tasks/:id` с `assigneeUserId`) — новое (п. 7 ревью):**
1. Без комнаты (`room_id IS NULL`) `assigneeUserId` запрещён → `400 validation_error` (`details.reason = "assignee_requires_room"`).
2. `store.getConversationRole(roomId, assigneeUserId) === null` → `400 assignee_not_room_member` (`details: { roomId, assigneeUserId }`).
3. Роль исполнителя `viewer` → `400 assignee_is_viewer`.
4. Назначить самого себя может `owner`/`editor` (обычный случай «беру на себя»).
5. Тот же набор проверок — в инструменте `task_create`/`task_update`: Гриша получает `{ ok:false, error:"assignee_not_room_member", message:"Аня не в комнате «Склад»" }` и отвечает человеку.

Коды ошибок: `400 validation_error`, `400 assignee_not_room_member`, `400 assignee_is_viewer`, `403 capability_denied`, `403 conversation_read_only`, `403 forbidden`, `404 task_not_found` / `event_not_found` / `reminder_not_found` / `conversation_not_found`, `409 version_conflict`. Формат — существующий `AppError`/`appErrorResponse`.

---

## 6. Фича-флаг (решение владельца D1)

Серверных фича-флагов в коде нет — только клиентские (`apps/secretary/src/lib/flags.ts`: `FeatureFlag`, `FLAG_NAMES`, `?ff=`, localStorage). SPEC §8: API работает независимо от флага.

| Вариант | Как | Плюсы | Минусы |
|---|---|---|---|
| **A** (рекомендуется) | клиентский флаг `calendarTasksV2` (default `false`); API/инструменты активны всегда под capability `tasks` | нет нового серверного механизма; нет расхождений клиент/сервер; старые клиенты не ломаются (поля аддитивны) | нет «выключателя» на сервере |
| **A+** | A + env `GRIHA_CALENDAR_TASKS_DISABLED=1`: скрывает новые инструменты из `TOOL_CATALOG` и отдаёт `404 feature_disabled` на `/events`, `/calendar`, `/schedule-prefs` | аварийный выключатель за ~30 строк | одна env на каждый инстанс; +тесты на два состояния |
| **B** | полноценный серверный флаг (env) на все новые маршруты и инструменты | явный контроль | два места правды; +тесты; рассинхрон с `?ff=` |
| **C** | per-tenant/per-user настройка в `user_settings` | точечный пилот | лишняя сущность, дольше |

**Рекомендация:** A+ (клиентский флаг + аварийный env-выключатель). Флаг включается по умолчанию **только после** приёмки v2 (§17) отдельным PR.

---

## 7. API: контракт v2

### 7.1. Контракт `version` (исправление п. 6 ревью) — однозначно

| Где | Правило |
|---|---|
| `Task`, `Event` в **любом** ответе | `version` — целое ≥ 1, **обязательное** поле ответа (создаётся как `1`) |
| `POST /tasks`, `POST /events` | `version` в теле не принимается (игнорируется) |
| `PATCH /tasks/:id`, `PATCH /events/:id`, `POST /tasks/:id/{accept,decline,complete,reopen}`, `POST /events/:id/cancel` | `version` в теле **опционален**. Не передан → проверка не выполняется (last-write-wins, обратная совместимость со старыми клиентами и тестами). Передан и равен текущему → операция выполняется, `version` увеличивается на 1. Передан и не равен → **`409 version_conflict`**, тело `{ ok:false, error:"version_conflict", details:{ currentVersion } }`, запись не меняется |
| Успешный `PATCH`/переход | 1) **сначала ACL** по §5: личная задача — владелец; комнатная — исполнитель, поручивший или `owner` комнаты (`viewer` комнаты — никогда); иначе `403`/`404`. 2) Затем один `UPDATE … SET version = version + 1, … WHERE id=? AND tenant_id=? AND version=?` — **без условия `user_id = ?`**: право уже проверено на шаге 1, а `user_id` — создатель записи, не единственный, кто вправе её менять (иначе исполнитель/поручитель/`owner` комнаты не смог бы сохранить комнатную задачу). При переданном `version` и `changes === 0` → перечитать: записи нет → `404`, версия другая → `409 version_conflict` (`details.currentVersion`) |
| Инструменты Гриши (`task_update`, `task_complete`, `event_update`, `task_accept`, `task_decline`) | `version` в схеме есть, но по умолчанию **не передаётся**: модель работает по последнему прочитанному состоянию, конфликт разрешается последним действием человека; если модель явно передала `version` — действует общее правило (409 → Гриша отвечает «задача уже изменилась, перечитать?» и вызывает `task_list`) |
| UI PWA | рекомендовано передавать `version`, полученный при рендере; на 409 — перезагрузить карточку и показать «дело уже изменилось» |

Проверка ACL и запись `version` — в одной транзакции (один `UPDATE` с `AND version=?`), поэтому окна «права проверили → права отозвали → записали» нет.

**Тесты `version` (W2/PR-3):** (1) владелец личной задачи: верная версия → 200 и `version+1`; (2) устаревшая → 409, запись не изменилась; (3) **комнатная задача: исполнитель**, **поручивший** и **`owner` комнаты** (не создатель записи `user_id`) — каждый успешно обновляет с верной версией и получает 409 со старой; (4) `viewer` комнаты и посторонний → `403`/`404` независимо от версии; (5) без `version` → last-write-wins; (6) инструмент Гриши без `version` → 200; (7) `accept`/`decline`/`complete`/`reopen` с версией — то же правило.

### 7.2. Маршруты

| Маршрут | Сейчас в коде | v2 |
|---|---|---|
| `GET /api/app/tasks` | `?status=` (одно значение), `listTasks(tenantId, userId, status)` — только свои | `?status=a,b`, `?scope=mine\|rooms\|all` (default `all`), `?from=&to=`; порядок: просроченные → `due_at` → приоритет → `created_at desc`; в ответе `overdue`, `roomId`, `assigneeUserId`, `assignedByUserId`, `acceptedAt`, `declineReason`, `version` |
| `POST /api/app/tasks` | `TaskCreate{title, details?, priority?, dueAt?, timezone?, conversationId?}` | + `roomId?`, `assigneeUserId?`, `idempotencyKey?`; проверки §5 (роль в комнате, исполнитель — участник); `assigneeUserId` → поручение (`assigned_by_user_id=user.id`, `status='open'`); ответ `{ ok, task, deduplicated? }` |
| `PATCH /api/app/tasks/:id` | `TaskPatch` (title, details, status, priority, dueAt), `updateTask` только по `user_id` | + `assigneeUserId?`, `version?`; права §5 (комнатные — по роли, свои — владелец); пересчёт `relative`-напоминаний при смене `dueAt`; аудит `task.update` |
| `POST /api/app/tasks/:id/{accept,decline,complete,reopen}` | нет | по SPEC §4.1 + `version?`; аудит `task.<action>` |
| `DELETE /api/app/tasks/:id` | `store.deleteTask` — физическое удаление (`tasks.ts:97`, `store.ts:7678`) | **мягкая отмена**: `cancelTask` → `status='cancelled'`, `version+1`; ответ `{ ok:true, task }`; аудит `task.cancel`. `store.deleteTask` остаётся (его использует `store-edge.test.ts:322–323`), маршрут его не вызывает |
| `GET/POST/PATCH/…` `/api/app/events` | нет | SPEC §4.2 (+ `version`), `POST /events/:id/cancel`, `DELETE` — мягкая отмена |
| `GET /api/app/calendar` | нет | SPEC §4.3 (лимит 62 дня, группировка по TZ пользователя) |
| `POST /api/app/reminders` | `ReminderCreate{text, schedule, timezone?, channel?, taskId?}` | + `kind:"relative"` с `{ taskId, before }`; `schedule` — для absolute; relative требует `task.dueAt`, иначе `400 validation_error`; `before` 0…30 дней |
| `PATCH /api/app/reminders/:id` | есть | + `before?`, `kind?` (смена типа только с валидными полями) |
| `POST /api/app/reminders/:id/snooze` | тело `{ minutes }` обязательно, 1…10080 | `minutes` **необязателен** (по умолчанию 15), диапазон 1…1440 (верх 10080 оставить допустимым для совместимости) |
| `POST /api/app/reminders/:id/done` | нет | новый: `status='done'`, `next_run_at=NULL`, `followup_at=NULL` |
| `GET/PATCH /api/app/schedule-prefs` | нет | SPEC §4.5, хранение в `user_settings` |
---

## 8. Инструменты Гриши (v2)

**Итого: 3 изменённых + 8 новых** (в ред. 1.1 было ошибочно «6 новых»). Имена — как в SPEC §6. `schedule_rule_*` не вводим: повторы живут в `reminders.schedule` (`{kind:"rrule", rrule, dtstart}`), относительные — `reminders.kind="relative"` + `before`.

| Инструмент | Статус | Изменение | `TOOL_CATALOG` domain/toolset/availability |
|---|---|---|---|
| `task_create` | изменён (`worker.ts:2117`) | + `dueAt`, `timezone`, `roomId`, `assigneeUserId`, `idempotencyKey`; `conversationId` **не** определяет `room_id` (только provenance); поручение — лишь при `turn.conversationId` c `kind='group'` и роли `editor/owner`, исполнитель — участник комнаты (§5); `version` не принимает | `task/tasks/always` |
| `task_list` | изменён (`:2133`) | + `scope`, `from`, `to`; возвращает задачи комнат, где пользователь участник | `task/tasks/always` |
| `reminder_create` | изменён (`:2230`) | принимает `at` (совместимость) **или** `kind`+`schedule`/`before` (+`taskId`); + `channel`, `timezone`; `isChatRequest` («в этом чате/сюда») сохраняется | `reminder/reminder/always` |
| `task_update` | **новый** | `{id, title?, details?, dueAt?, priority?, status?, assigneeUserId?, version?}` | `task/tasks/always` |
| `task_complete` | **новый** | `{id, version?}` → `done` | `task/tasks/always` |
| `task_accept` | **новый** | `{id, version?}` → `in_progress` (только исполнитель) | `task/tasks/always` |
| `task_decline` | **новый** | `{id, reason?, version?}` → `cancelled` | `task/tasks/always` |
| `event_create` | **новый** | `{title, startsAt, endsAt, allDay?, timezone?, location?, roomId?, details?, idempotencyKey?}` | `calendar/calendar/always` |
| `event_update` | **новый** | `{id, title?, details?, startsAt?, endsAt?, allDay?, location?, status?, version?}` | `calendar/calendar/always` |
| `agenda_list` | **новый** | `{from, to, scope?}` → компактный агрегат как `GET /api/app/calendar` | `calendar/calendar/always` |
| `reminder_update` | **новый** | `{id, text?, before?, schedule?, channel?, status?}` | `reminder/reminder/always` |
| `calendar_list` | **не изменяется** — внешний календарь через connectors (`worker.ts:2730–2748`) | — | `calendar/calendar/connectors` |
| `reminder_cancel` | без изменений | — | `reminder/reminder/always` |

Дополнительно: `packages/tool-catalog/src/index.ts` (записи с `domain/toolset/risk/write/channels/availability` + тест каталога), `context-builder.ts:136–147` (ключевые слова: «событ/встреч/календар» → `agenda_list`, `event_create`; «поруч/сделай/назначь» → `task_create` с `assigneeUserId`), список `availableTools` (`:387`). Для `employee` действует `allowedToolsForUser` — новые инструменты в назначения по умолчанию не попадают. «Предложение вместо действия» хранится в таблице `pending_proposals` — DDL и правила в §4.6; создаётся она в **W4 / PR-5** (не в W1, не в PR-2), там же тест и гейт W4.

Правила поведения (SPEC §6) — в промпт + валидатор: уточняющий вопрос при неоднозначности/прошлом; предложение → подтверждение; отчёт в чат; не создавать дубль; чужое — отказ с причиной.

---

## 9. Будильник: рекуррентность, crash-safe claim, follow-up, тихие часы

### 9.1. Матрица повторов и политика 29/30/31

| RRULE | Поддержка | Следующее срабатывание |
|---|---|---|
| `FREQ=DAILY[;INTERVAL=n]` | есть | +n дней в TZ напоминания (`addTimeInTimeZone`, DST-safe) |
| `FREQ=WEEKLY[;INTERVAL=n]` | есть | +7n дней |
| `FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR` (любой набор) | **новая** | ближайший день из набора после текущего; неделя отсчитывается от `dtstart` с учётом `INTERVAL` |
| `FREQ=MONTHLY[;INTERVAL=n]` (без `BYMONTHDAY`) | есть, клампит | число = число `dtstart`, клампится к последнему дню месяца (31 янв → 28/29 фев) |
| `FREQ=MONTHLY;BYMONTHDAY=d` (1..31) | **новая** | нет дня `d` в месяце → **клампим** к последнему дню (политика clamp, согласована с существующим тестом) |
| `FREQ=MONTHLY;BYMONTHDAY=-1` | **новая** | последний день месяца |

Реализация: новая функция `nextOccurrence(schedule, fromIso, timeZone)`; если в `rrule` есть `BYDAY`/`BYMONTHDAY` — новый путь, иначе **старая ветка `nextRecurrence` без изменений**. Тесты `apps/api/src/reminders.test.ts:111–127` остаются зелёными без правок. Новые тесты: 5 шаблонов SPEC §4.4, 29.02 (2028), 31-е в 30-дневном месяце, DST (Europe/Berlin, America/New_York), `BYDAY` с `INTERVAL=2`.

### 9.2. Sweep и crash-safe claim (исправление п. 3 ревью)

Факты кода: `TurnWorker.start(intervalMs = 200)` (`worker.ts:405–416`); `tick()` защищён `this.running` (`worker.ts:487`); `dispatchDueReminders()` вызывается на каждом тике (`worker.ts:528`) **и** из `executeJob("reminder_dispatch")` (`worker.ts:1685`), причём несколько job’ов идут параллельно в `Promise.allSettled(work)` — гонка вызовов реальна; `updateReminder` не умеет очистить `nextRunAt` (`store.ts:7744–7766`: `patch.nextRunAt ?? cur.nextRunAt ?? null`).

**Модель (по образцу `notifications`: `claimDueNotifications` lease 120 с, `requeueStaleNotifications` — `store.ts:7911–7929, 8150–8155`):**

1. **Throttle.** `dispatchDueReminders` не чаще раза в `GRIHA_REMINDER_SWEEP_MS` (default 5 000 мс); при `due.length === limit` (50) следующий проход не ждёт throttle.
2. **Lease-claim.** `next_run_at` **не обнуляется** — он остаётся маркером «пора». Захват:

```sql
UPDATE reminders
   SET claimed_at = ?, claim_token = ?, attempts = attempts + 1
 WHERE id = ? AND status = 'active' AND next_run_at = ?
   AND attempts < 5
   AND (claimed_at IS NULL OR claimed_at <= ?)   -- ? = now - lease
```

`changes === 1` → напоминание наше. `0` → либо его уже взял другой тик/процесс, либо `attempts >= 5` (разбирается в п. 5). `claim_token` = случайный id (hex), `lease` = `GRIHA_REMINDER_LEASE_MS` (default 60 000 мс).

**Семантика `attempts` (исправление ред. 2.0):** `attempts` — число захватов **подряд, не завершившихся успешной финализацией** (сорванный lease, падение процесса, исключение при создании уведомлений), а не число срабатываний. Успешная финализация (п. 3) **сбрасывает `attempts = 0`**. Поэтому правило, сработавшее 5, 30, 300 раз, всегда имеет `attempts = 0` и в паузу не уходит; `paused` — только после 5 сорванных подряд.
3. **Работа под claim.** Создаём уведомления (идемпотентные ключи — §9.4), пишем сообщение в чат для `scope='chat'`, затем **финализируем в одной транзакции**:

```sql
UPDATE reminders
   SET claimed_at = NULL, claim_token = NULL, last_error = NULL, attempts = 0,
       last_run_at = ?, status = ?, next_run_at = ?, followup_at = ?, followup_sent_at = ?, updated_at = ?
 WHERE id = ? AND claim_token = ?
```

- `schedule.kind='once'`: `status='done'`, `next_run_at = NULL` (явный SQL, т.к. `updateReminder` очищать `next_run_at` не умеет), `followup_at = now + followup_after_min`, `followup_sent_at = NULL` (§9.3).
- `schedule.kind='rrule'`: `status='active'`, `next_run_at = nextOccurrence(...)`; если следующего нет — `status='done'`, `next_run_at = NULL`; `followup_at` и `followup_sent_at = NULL` — по §9.3 (слот перевзводится на новое срабатывание).
- `followup_at` не взводится, если `followup_after_min = 0` или задача уже `done`/`cancelled` (§9.3).
4. **Crash-safety.** Если процесс упал между claim и финализацией: `claimed_at` остался, `next_run_at` тоже — напоминание **не потеряно**. Каждый sweep начинается с `requeueStaleReminderClaims(nowIso)`:

```sql
UPDATE reminders SET claimed_at = NULL, claim_token = NULL
 WHERE claimed_at IS NOT NULL AND claimed_at <= ?   -- now - lease
```

`requeue` не трогает `attempts` (он уже увеличен захватом и считает сорванную попытку). После requeue следующий проход захватит напоминание снова и **не создаст дублей**: ключи уведомлений детерминированы (`reminder:<id>:<runAt>[:<userId>]`), `createNotification` при существующем ключе возвращает `{ created: false }` (`store.ts:7830–7841`), а сообщение в чат уже идемпотентно (`idempotencyKey: reminder:<id>:<runAt>` — `worker.ts:1022`). Успешная финализация на этом повторном проходе сбросит `attempts = 0`.
5. **Пауза после 5 сорванных подряд.** В том же sweep: `SELECT id FROM reminders WHERE status='active' AND claimed_at IS NULL AND attempts >= 5 AND next_run_at IS NOT NULL AND next_run_at <= ?` → для каждой `status='paused'`, `last_error='claim_lease_expired'`, `followup_at = NULL`, аудит `reminder.paused`, лог `[reminder] paused`. Владелец видит напоминание в «Задачах» как приостановленное; `PATCH status='active'` возвращает его в работу и сбрасывает `attempts = 0`.
6. **Несколько процессов.** Атомарность даёт один `UPDATE` (SQLite, `changes`), поэтому два API-процесса на одном файле БД тоже безопасны.
7. **Порядок sweep:** (a) `requeueStaleReminderClaims`; (b) пауза по `attempts >= 5` (п. 5); (c) due-напоминания (§9.2); (d) follow-up (§9.3); (e) просрочка (§9.5); (f) сводка (§11).
8. **Ошибка при создании уведомлений** (исключение): `last_error = <текст>`, `claimed_at = NULL`, `claim_token = NULL`; `attempts` уже увеличен захватом и означает сорванную попытку → 5 подряд ошибок → пауза (п. 5); успешная финализация → `attempts = 0`.
9. **Тесты W3 (PR-4):** (a) **«5+ успешных срабатываний не паузят правило»** — `rrule DAILY`, 7 финализаций подряд → `status='active'`, `attempts=0`, `next_run_at` сдвинут 7 раз, паузы нет; (b) 5 сорванных захватов подряд (claim → сымитированное падение без финализации, ×5) → `status='paused'`, аудит `reminder.paused`, `followup_at IS NULL`; (c) 4 сорванных + успешная финализация → `attempts=0`, паузы нет; (d) два одновременных sweep → одно уведомление; (e) падение после claim → requeue → повторный захват без дубля уведомления; (f) `PATCH status='active'` из `paused` сбрасывает `attempts`.

### 9.3. State machine follow-up и одноразовых напоминаний (исправление п. 4 ревью)

Проблема ред. 1.1: follow-up выбирался при `reminder.status='active'`, но нынешний `dispatchDueReminders` после срабатывания ставит одноразовому напоминанию `status='done'` (`worker.ts:1044–1053`) → follow-up никогда не сработал бы.

**Правило:** follow-up — это **отдельное состояние напоминания** (`followup_at`), а не свойство «напоминание ещё активно».

| Событие | `status` | `next_run_at` | `followup_at` | `followup_sent_at` |
|---|---|---|---|---|
| Создано `once` | `active` | `at` | `NULL` | `NULL` |
| Создано `rrule` | `active` | первое срабатывание | `NULL` | `NULL` |
| **Сработало `once`** (финализация) | `done` | `NULL` | `now + followup_after_min` (если `>0` и напоминание «поддерживает follow-up») | **`NULL`** |
| **Сработало `rrule`** | `active` | следующее | **перевзвод**: `now + followup_after_min` (то же условие); недоставленный follow-up прошлого срабатывания заменяется | **`NULL`** (слот принадлежит новому срабатыванию) |
| **Follow-up отправлен** | не меняется (`done` у once / `active` у rrule) | не меняется | **`NULL`** | `now` |
| `snooze` (`minutes`) | `active` | `now + minutes` | **`NULL`** (взведётся заново при следующем срабатывании) | `NULL` |
| `POST /reminders/:id/done` (пользователь) | `done` | `NULL` | **`NULL`** | не меняется |
| `PATCH` → `status='cancelled'` / `DELETE` | `cancelled` | `NULL` | **`NULL`** | — |
| Связанная задача → `done`/`cancelled` | `done` | `NULL` | **`NULL`** | — |
| Задача закрыта к моменту follow-up | не меняется | — | `NULL` (гасим) | — |
| Пауза (`attempts >= 5`, §9.2 п. 5) | `paused` | не меняется | **`NULL`** | не меняется |
| Возврат из паузы (`PATCH status='active'`) | `active` | не меняется | `NULL` | `NULL` |

**«Поддерживает follow-up»** = `followup_after_min > 0` И выполнено одно из: (a) `task_id IS NOT NULL` и `task.status IN ('open','in_progress')` к моменту срабатывания; (b) `task_id IS NULL` (личное напоминание без задачи — «ты просил, вот оно»). Если задача уже `done`/`cancelled` — `followup_at = NULL` сразу при финализации.

**Слот `followup_at` — один на напоминание (семантика для `rrule`, исправление ред. 2.0).** Слот всегда относится к **последнему срабатыванию** (`last_run_at`):

| Ситуация | Что происходит |
|---|---|
| Новое срабатывание `rrule` | Слот **перевзводится** от нового `last_run_at`: `followup_at = now + followup_after_min`, `followup_sent_at = NULL`. Если предыдущий follow-up ещё не отправлен — он **заменяется** новым (старое срабатывание уже неактуально, отдельного уведомления о нём не будет) |
| Предыдущий follow-up уже отправлен, случилось новое срабатывание | Новое срабатывание = новый слот: `followup_at` взведён, `followup_sent_at = NULL` → у нового срабатывания будет свой ровно один follow-up |
| `snooze` | `followup_at = NULL`, `followup_sent_at = NULL`; слот взведётся при следующем срабатывании |
| Отмена (`cancelled`), ручное «готово» (`POST /done`), пауза (`paused`), закрытие/отмена задачи | `followup_at = NULL` — follow-up не уходит |
| Задача закрыта к моменту наступления `followup_at` | В проходе follow-up условие перепроверяется: задача `done`/`cancelled` → `followup_at = NULL`, уведомление не создаётся |

**Запрос follow-up** (не зависит от `status`, кроме исключённых):

```sql
SELECT * FROM reminders
 WHERE followup_at IS NOT NULL AND followup_sent_at IS NULL
   AND followup_at <= ? AND status NOT IN ('cancelled', 'paused')
 ORDER BY followup_at ASC LIMIT 50
```

`done` не исключается: у одноразового напоминания `done` — нормальное состояние после срабатывания, и follow-up нужен именно ему; ручное `POST /reminders/:id/done` и закрытие задачи сами обнуляют `followup_at`, поэтому ложных отправок нет.

**Правило отправки — одно.** Follow-up считается отправленным, когда уведомление с ключом `reminder:<id>:<runAt>:followup` (`runAt = last_run_at`) **гарантированно существует** в `notifications` — независимо от того, создано ли оно этим проходом (`created === true`) или уже было создано прошлым, прерванным падением (`created === false`). Сразу после этого, в том же проходе: `followup_sent_at = now, followup_at = NULL`. Дубля быть не может: ключ уникален (`notifications` UNIQUE), второй `INSERT` невозможен. Других правил («только если создано нами», «иначе всё равно выставить») нет.

**Итог:** один follow-up на одно срабатывание; новое срабатывание `rrule` перевзводит слот; отмена/пауза/закрытие задачи гасят слот.

**Тесты W3 (PR-4) по follow-up:** (1) `once`: сработало → follow-up ровно один, повторный sweep ничего не шлёт; (2) `rrule DAILY`: сработало дважды до наступления `followup_at` → уходит один follow-up (за текущее срабатывание), второго нет; (3) `rrule`: follow-up первого срабатывания ещё не отправлен, наступает новое срабатывание → слот перевзведён от нового `last_run_at`, отправлен один follow-up; (4) `rrule`: follow-up отправлен → новое срабатывание → снова ровно один follow-up; (5) закрытие задачи, `POST /done`, `status='cancelled'`, `paused` → `followup_at = NULL`, follow-up не уходит; (6) падение после создания уведомления, но до `followup_sent_at` → следующий проход выставляет `followup_sent_at`, второго уведомления нет.

### 9.4. Тихие часы — персонально на уровне уведомления (исправление п. 5 ревью)

**Единое правило v2 (без открытых вопросов):** тихие часы применяются **к моменту доставки уведомления каждому получателю персонально**, а не к напоминанию целиком. Напоминание срабатывает штатно (`next_run_at` двигается, сообщение в чат пишется), а уведомление получателя, у которого сейчас тихие часы, создаётся `status='pending'` с `next_attempt_at = quietEnd` в TZ этого получателя.

- Нужно расширить `store.createNotification` и `createNotifications`: необязательный параметр `nextAttemptAt?: string` (сейчас его нет — `store.ts:7830–7851`), в `INSERT` подставлять в `next_attempt_at`.
- Диспетчер уже уважает `next_attempt_at`: выборка `(next_attempt_at IS NULL OR next_attempt_at <= ?)` (`store.ts:7916`), `requeueStaleNotifications` возвращает «зависшие» `sending` (`store.ts:8150–8155`), `dispatchDue` вызывает его (`dispatcher.ts:186–189`).
- Функция `quietDeferUntil(userId, desiredAtIso): string | undefined` в `packages/secretary-core`: если локальное `HH:MM` получателя в `[quiet_start, quiet_end)` → вернуть ближайший `quiet_end` (интервал через полночь — нормальный случай); перенос не более 12 ч (если тихие часы ≥ 12 ч — переносим на `quiet_end`).
- **Комнатное напоминание** (`scope='chat'`): сообщение в чат-лог — сразу; каждому участнику своё уведомление с `next_attempt_at` по **его** TZ. Если у одного сейчас тихо, а у другого нет — первый получит утром, второй сейчас. Никакого «переноса всего напоминания» — вопрос закрыт.
- Применяется одинаково к: напоминаниям, follow-up, просрочке, сводке.
- Тихие часы не влияют на: self-нажатия кнопок, `GET /digest` (on-demand), ручные действия.

### 9.5. Просрочка

Один раз на задачу на дату срока (`overdue:<taskId>:<dueDate>`), где `dueDate` = `due_at` в TZ задачи; для поручений — исполнителю (`…:<userId>`) и поручившему; учитывать `notify_tasks !== false`; уведомление создаётся с `quietDeferUntil`. Просрочка не создаёт follow-up.

---

## 10. Уведомления: Telegram и PWA (workstream W5)

Факты: Telegram-сендер отправляет только текст (`dispatcher.ts:66–80`); webpush режет `actions` до 2 (`dispatcher.ts:162`); SW обрабатывает клик только для approval (`sw.js:271–330`); Telegram-бот с `callback_query:data` — в `apps/agent/.pi/extensions/telegram-bot/TelegramBotController.ts:997`, формат данных кнопки — `approve:<id>` / `deny:<id>` (`:1118`); расширение бота **уже открывает хранилище в процессе** (`index.ts:106` `openSecretaryStore`) и решает approval-кнопки по `user = store.getUserByTelegramId(ctx.userId)` (`index.ts:1148–1154`).

### 10.1. Telegram «Готово» / «+15 минут» (исправление п. 8 ревью)

- `dispatcher.ts`: `TelegramNotificationSender.send(input: { telegramId, text, replyMarkup? })`; при `payload.actions` собирать `reply_markup.inline_keyboard` из кнопок `{text, callback_data:"tt:<action>:<id>"}` (лимит Telegram 64 байта на `callback_data` → `id` резать до 40 символов; id короткие — `shortId()`).
- `TelegramBotController.handleCallbackQuery`: добавить ветку `tt:` (рядом с `approve:`/`deny:`); ответ `answerCallbackQuery` + `editMessageReplyMarkup` (кнопки убрать/поменять на «Готово ✓»).
- **Кто нажал:** `ctx.from.id` из callback-апдейта Telegram. Бот делает `const user = store.getUserByTelegramId(String(ctx.from.id))`; если нет — «Нет доступа». Затем вызывает **общую** функцию `applyTaskAction(store, { actorUserId: user.id, tenantId: user.tenantId, taskId, action: "complete" | "snooze", minutes? })` из `packages/secretary-data` (её же используют HTTP-маршруты) — та проверяет ACL по §5: видимость задачи (личная — только своя; комнатная — участник комнаты), право закрыть (исполнитель / поручивший / `owner` комнаты), для поручения «Готово» — те же правила. Никакого «сервисный токен может закрыть что угодно»: решение принимается по конкретному `actorUserId`.
- **Запасной вариант (если бот не имеет доступа к БД в каком-то окружении):** `POST /api/internal/tasks/:id/complete` с `Authorization: Bearer <GRIHA_INTERNAL_TASK_TOKEN>` + `{ telegramId, action }` — по образцу `/usage/record` (`apps/api/src/app/index.ts:470–490`: сервисный токен привязан к тенанту, `timingSafeEqual`); API сам находит пользователя по `telegramId` (`store.ts:4027–4029`) и проверяет тот же ACL. **Решение владельца D3** (рекомендуется — прямой путь через бота).

### 10.2. PWA (web push + service worker)

- Пейлоад задачи: `data: { taskId, reminderId, actionToken }`, `actions: [{action:"done", title:"Готово"}, {action:"snooze", title:"+15 мин"}]` (2 — уже максимум).
- `sw.js`, ветка `notificationclick` для `data.taskId`: `POST /api/app/tasks/:id/complete` или `/api/app/reminders/:id/snooze` (body `{minutes:15}`) с заголовком `x-griha-action-token` — подписанный одноразовый токен (`taskId`/`reminderId`, `userId`, `exp`, `jti`), проверка по образцу `approval-push` (одноразовость через `consumePushActionNonce`); при успехе — закрыть уведомление, при ошибке — показать «Не получилось, откройте приложение».
- Тесты: unit SW по образцу `sw-approval-action.test.ts`; API-тест одноразовости `jti` и истечения срока (с инъекцией времени, а не `Date.now` — см. §1.3).

---

## 11. Сводка дня: планировщик и `digest_sent_on`

Сейчас: `GET /api/app/digest` — on-demand (`digest.ts:7–33`); job `digest` — только метрики (`worker.ts:1690–1701`).

1. В `TurnWorker.tick()` — раз в минуту (throttle `GRIHA_DIGEST_SWEEP_MS`, default 60 000) `dispatchDailyDigests(now)`.
2. Для пользователя с `notify_digests !== false`: локальное `HH:MM` в `users.timezone`; если `>= digest_at` и `digest_sent_on != сегодня` (в TZ) → собрать сводку функцией `buildDigest(store, tz, now)` (общей с `GET /digest`, который расширяется аддитивно: «сегодня», «просрочено», «ближайшее напоминание») → создать уведомление `kind='digest'`, ключ `digest:<userId>:<YYYY-MM-DD>`, каналы = `default_channel`, `payload: { title:"Сводка дня", body, url:"/?screen=tasks" }` (с `quietDeferUntil`, если `digest_at` попал в тихие часы).
3. **`digest_sent_on` (исправление п. 9 ревью):** ставится **в момент успешного создания уведомления** (`created === true` или `created === false`, т.е. ключ уже есть), а **не** по факту доставки. Причины: доставка ретраится диспетчером (`attempts`, `next_attempt_at`, `error`) — повторный запуск сводки не нужен; иначе цикл «каждый тик» при недоступном Telegram. Ошибки доставки видны в `notifications.error`.
4. Если каналов нет (нет `telegramId` и нет push-подписок) — уведомление не создаётся, `digest_sent_on` ставится, аудит `digest.skipped` (один раз за день).
5. Часовой пояс — `users.timezone`, fallback `Europe/Moscow`; граница даты для `digest_sent_on` — локальная дата получателя.

---

## 12. Офлайн (решение D6)

`apps/secretary/src/pwa/outbox.ts` — очередь только текстов/вложений сообщений (`OutboxItem { text, conversationId, activeRoomId, createdAt, replyTo?, attachments? }`, `outbox.ts:1–22`). Офлайн-создание задач/событий/напоминаний в v2 **не входит**; при желании — отдельный этап (generic outbox с клиентскими `idempotencyKey`, разбор в SW, обработка 409). Формулировки в `V2`/`PROMPT` про «очередь» трактуются как существующее поведение сообщений — поправка §13.

---

## 13. Поправки к `SPEC` / `V2` / `PROMPT` (v2, до старта W1 — PR W0)

### 13.1. `docs/CALENDAR-TASKS-V2-SPEC.md`

| § SPEC | Сейчас | Поправка |
|---|---|---|
| §2.1 | «`room_id` всегда равен `conversation_id`» | `room_id` — только для `conversations.kind='group'`; `conversation_id` — provenance, в т.ч. личный чат |
| §2.3 | новая таблица `schedule_prefs` | Колонки в `user_settings` (§4.4) с маппингом на `NotificationPreferences`; API `GET/PATCH /schedule-prefs` сохраняется |
| §2.5 | «старые задачи получают `room_id = conversation_id`» | Только `kind='group'`; личные — `NULL`; тесты §4.3 |
| §4.1 | `Task` без `version`; `PATCH` без версии | `version` обязателен в ответах; в `PATCH`/переходах опционален; несовпадение → `409 version_conflict` (§7.1) |
| §4.1 | `DELETE /tasks/:id` «мягкое» | Явно: маршрут вызывает `store.cancelTask`; `store.deleteTask` остаётся; ответ `{ok:true, task}` |
| §4.1 | `POST /tasks` с `assigneeUserId` | + проверки исполнителя: комната обязательна, исполнитель — участник и не `viewer`; коды `assignee_not_room_member` / `assignee_is_viewer` |
| §5.5 | «тик раз в 5 минут»; «перенести на quietEnd» | Тик 200 мс + throttle 5 с; lease-claim (`claimed_at`/`claim_token`/`attempts`), `next_run_at` не обнуляется; `attempts` — захваты подряд без финализации, сбрасывается успешной финализацией, пауза — после 5 сорванных подряд (§9.2); тихие часы — персонально на уведомлении (`next_attempt_at`) |
| §5.5 | follow-up «если напоминание доставлено и задача не done» | Follow-up — состояние `followup_at`/`followup_sent_at`; для `once` напоминание уже `done`, follow-up всё равно работает (§9.3); слот один, на последнее срабатывание: новый `rrule`-тик перевзводит его, недоставленный заменяется; ровно один раз на срабатывание; гасится snooze/закрытием задачи/отменой/паузой |
| §5.6 | «использовать существующий планировщик сводок» | Планировщика нет — добавить (§11); `digest_sent_on` ставится при создании уведомления |
| §6 | «предложение вместо действия» без хранилища | Таблица `pending_proposals` (§4.6): DDL, `expires_at` 1 час, подтверждение через тот же валидирующий слой, один раз; создаётся в W4/PR-5 |
| §6 | `calendar_list` в таблице инструментов — внутренний; нет `agenda_list`, `task_accept`, `task_decline` | `agenda_list` (внутренний), `calendar_list` — внешний/connectors; добавить `task_accept`, `task_decline`; `reminder_create` принимает `at` (legacy) или `schedule`/`before`; `task_create` — без `version`; 8 новых + 3 изменённых инструмента |
| §7.4 | «уведомления в приложении — кнопки» | Добавить §10 плана: Telegram `reply_markup` + `tt:`-callback в боте (`actorUserId` по `telegram_id`, ACL); PWA SW + `x-griha-action-token` |
| §8 | «API работает независимо от флага» | Оставить; при выборе D1=A+ добавить env-выключатель |
| §9.1 | тесты будильника | + тесты: crash между claim и финализацией → напоминание не потеряно и не продублировано; 5+ успешных срабатываний не паузят правило, 5 сорванных подряд → `paused`; follow-up у `once`-напоминания ровно один; новый `rrule`-тик перевзводит слот; тихие часы у одного из двух получателей комнаты |
| §4.1 | `PATCH` комнатной задачи «владелец записи» | Право — по §5 после ACL (исполнитель / поручивший / `owner` комнаты), `UPDATE` без `user_id = ?` (§7.1) |
| §9.4 | baseline 195 / 36/36 | Заменить на §1.2.1/§1.3 этого плана: эталон 195 / 68 / 789 (782 pass, 2 fail, 5 skipped) / e2e 60 тестов / сборка `apps/mini-app` перед тестами; песочные отклонения — §1.3.1 (эталон ≠ песочница) |
| §9.1 / DoD | нет процесса сдачи | Процесс §14.0 (аудит → три чистые итерации → пуш в GitHub, ветка+PR, без force-push) вписан в DoD/приёмку (§17 п. 10) |
| §13 (подсказки) | номера строк | Строки — по этому плану (проверены на `ffe8179a`) |

### 13.2. `docs/CALENDAR-TASKS-V2.md` (описание простыми словами)

- §6 п. 7 «Телефон без интернета не теряет данные. Задача, созданная без сети, лежит в очереди…» → «**Сообщения**, написанные без сети, не теряются (существующая очередь). Создание задач/событий без сети — не в v2».
- §5 карточка №2 «Через 3 часа — одно напоминание» → уточнить: follow-up приходит **и после одноразового** напоминания (оно уже «выполнено», но задача — нет); не более одного раза.
- §11 «Открытые вопросы» — заменить на решения (7 вопросов отвечены в SPEC §0) и добавить ссылку на этот план.

### 13.3. `docs/CALENDAR-TASKS-V2-PROMPT.md`

- «Границы: что НЕ делать» — добавить: «повторяющиеся события, напоминания к событиям, «дата делать», авто-расписание, внешние календари — **не в v2** (v2.1/бэклог, отдельные задачи)».
- «Правила, которые всегда верны» п. 7 — та же формулировка про офлайн, что в §13.2.
- «Результат работы» — гейты из §14/§17 этого плана (включая «не хуже эталонного baseline» с §1.2.1).
- «Правила работы» — добавить процесс §14.0: ветка от `main`, аудит, **три чистые итерации подряд**, затем пуш + PR (без force-push), отчёт об итерациях и строка о baseline в PR.
---

## 14. Этапы v2 (W0–W7), PR-разрез, гейты

### 14.0. Процесс каждого этапа: аудит → три итерации → пуш в GitHub

Ни один PR этапа не пушится, пока не выполнено всё ниже. Это правило — часть Definition of Done (§17 п. 10) и общий гейт для W0–W7.

1. **Ветка.** От свежего `main`: `git fetch origin && git switch main && git pull --ff-only && git switch -c feat/calendar-tasks-v2-w<N>-<тема>`. В `main` напрямую не пушим.
2. **Реализация этапа** — в объёме его строки в таблице ниже; ничего из §18–§20 и ничего из design-2027.
3. **Аудит (до первой итерации).** Проверить: (а) код — против SPEC и §4–§13 плана; (б) тесты — новые + «не хуже эталонного baseline» (§1.2.1); (в) ручной/браузерный прогон затронутых сценариев (API — curl/скрипт, UI — старый PWA в браузере); (г) границы — в диффе нет пунктов §18–§20 и файлов design-2027; (д) расхождения с SPEC/планом — поправка в §13/план тем же PR. Результат — список дефектов или «чисто».
4. **Три последовательные итерации «найти дефекты → исправить → перепроверить».** Каждая итерация фиксируется в отчёте (`waves/W<N>-REPORT.md` или описание PR): что искали, найденные проблемы (`файл:строка`), внесённые правки, команды проверки и их вывод. Итерация **чистая**, если не найдено новых блокеров/регрессий и все гейты этапа зелёные. Любая найденная проблема сбрасывает счётчик чистых итераций в 0 — цикл идёт, пока не наберутся **три чистые подряд**.
5. **Пуш и PR — только после трёх чистых подряд.** `git fetch origin && git rebase origin/main`, `git push -u origin <ветка>`, PR в `main` по правилам репозитория. **Без force-push** (`--force`/`--force-with-lease` запрещены; после ревью — новые коммиты в ту же ветку). В PR: что сделано, «как проверить» (3–5 шагов), доказательства (вывод команд), changelog, ссылки на §плана, отчёт о трёх итерациях и строка «baseline: эталон (§1.2.1) / песочница (§1.3.1) + цифры». Пуш в `main` напрямую — только если владелец явно разрешил; по умолчанию ветка + PR.
6. **После ревью.** Замечания ревью = новая итерация аудита: исправить → снова три чистые итерации подряд → новый пуш (без force-push).

Шаблон отчёта об итерациях (в PR):

```
Аудит: найдено N дефектов (список) / чисто
Итерация 1: найдено …; исправлено …; команды … → результат …   [не чистая: причина]
Итерация 2: чисто (0 новых дефектов, гейты зелёные)
Итерация 3: чисто
Итерация 4: чисто   → три чистые подряд → пуш
```

| Этап | Содержание | PR | Гейт (готово, когда) |
|---|---|---|---|
| **W0. Согласование** | Внести поправки §13 в SPEC/V2/PROMPT; зафиксировать baseline (§1.2–1.3); добавить в `main` `docs/CALENDAR-TASKS-V2-PLAN.md`, `docs/COMPETITOR-CALENDAR-TASKS.md` и дополнение §10 к `docs/COMPETITOR-ADOPTION.md`; получить ответы владельца на **D1–D9** (все блокирующие v2) | PR-1 (docs) | Документы не противоречат друг другу; **все ссылки плана ведут на существующие файлы** (`git ls-files docs` содержит все пять документов); решения D1–D9 записаны в §16; baseline воспроизведён по командам §1.2.1 |
| **W1. Данные** | Миграции §4.1–4.5 (`tasks`, `events`, `reminders`: kind/before/claim/followup, `user_settings`), `ensureColumn`, `cancelTask`, `listTasks` (scope/фильтры/сортировка), `createTask` (room/assignee/idempotency/version=1), `events` CRUD, `get/setSchedulePrefs`, `claimDueReminders` + `requeueStaleReminderClaims`, `createNotification(nextAttemptAt)`; флаг `calendarTasksV2` в `flags.ts` (default false). **`pending_proposals` сюда НЕ входит** — она в W4/PR-5 (§4.6) | PR-2 | `npm test -w packages/secretary-data` — все pass + новые; тесты миграции §4.3 (личный чат → `room_id NULL`); тест lease: claim → «падение» → requeue → повторный захват без дубля уведомления; миграции W1 не создают `pending_proposals` |
| **W2. API** | Маршруты §7.2, права §5 (включая проверку исполнителя), `version`-контракт §7.1, capability-паттерн на `/events`/`/calendar`/`/schedule-prefs`, `accept`/`decline`/`complete`/`reopen`, `POST /reminders/:id/done`, `snooze.minutes?`, `GET /calendar`, аудит; (если D1=A+) env-выключатель | PR-3 | `npm test -w apps/api` не хуже baseline (§1.3) + новые тесты 400/403/404/409; `reminders.test.ts` без правок |
| **W3. Будильник** | `nextOccurrence` (BYDAY/BYMONTHDAY/-1, clamp) при сохранении старой ветки; `dispatchDueReminders` v2 (throttle, lease-claim, лимиты, crash-safe), state machine follow-up (§9.3), тихие часы на `next_attempt_at` (§9.4), просрочка, пересчёт relative при переносе | PR-4 | Unit-тесты §9.1: 7 шаблонов, 29.02, 31-е, DST, `BYDAY+INTERVAL=2`; тесты §9.2 п. 9: 7 успешных срабатываний подряд → не `paused` (`attempts=0`), 5 сорванных подряд → `paused`, два одновременных sweep → одно уведомление, падение после claim → не потеряно и не продублировано; тесты §9.3: follow-up у `once` ровно один, новый `rrule`-тик перевзводит слот, закрытие задачи/отмена/пауза гасят follow-up; тихие часы в TZ получателя (два получателя комнаты — один спит, другой нет) |
| **W4. Гриша** | 3 изменённых + 8 новых инструментов (§8), `TOOL_CATALOG`, `context-builder`, **таблица `pending_proposals` (DDL §4.6 — здесь, не в W1)**, правила/шаблоны ответов, eval-кейсы | PR-5 | Тесты каталога; тесты `pending_proposals` (§4.6): своё подтверждение исполняет, повторное/чужое/просроченное — нет; unit: «неоднозначная дата → вопрос без создания», «прошлое → вопрос», «дубль → уже есть», «чужое → forbidden», «исполнитель не в комнате → assignee_not_room_member»; `calendar_list` по-прежнему требует connectors |
| **W5. Уведомления** | (a) Telegram `reply_markup` + `tt:`-callback в боте + `applyTaskAction` + ACL (§10.1, вариант по D3); (b) PWA actions + SW-ветка + `task-action-token` (§10.2); (c) планировщик сводки (§11) | PR-6 (a), PR-7 (b), PR-8 (c) | Тесты SW по образцу `sw-approval-action.test.ts`; одноразовость `jti` (с инъекцией времени); сводка: «не дважды за день», `digest_sent_on` ставится при создании уведомления, тихие часы → `next_attempt_at`; `approval-push.test.ts` не становится хуже baseline |
| **W6. Интерфейс** | Экран «Календарь» (`Screen`/`NAV`/`screenHtml`), фильтры «Задачи» (`all/mine/rooms/overdue/done/cancelled`), карточки поручений (принять/отклонить/готово), a11y, пустые/ошибочные состояния; флаг включён (через `?ff=`) | PR-9 (календарь), PR-10 (задачи/поручения) | `npm test -w apps/secretary` ≥195 pass; `npm run build -w apps/secretary`; `node scripts/size-budget.mjs` в лимитах (app.js ≤70 КБ gzip, styles.css ≤35 КБ, runtime ≤8 КБ); e2e §9.3 |
| **W7. Приёмка v2** | e2e-прогон, ручная проверка историй 1–7, отчёт; затем отдельным PR — включение флага по умолчанию | PR-11 (тесты/док), PR-12 (флаг) | Все e2e (кроме известных `media-notes`) + новые; критерии §17 закрыты |

Порядок обязателен: W1 → W2 → W3; W4 зависит от W2; W5 — от W3; W6 — от W2/W4; W7 — после W1–W6. Флаг `calendarTasksV2` включается по умолчанию только после W7.

**Ко всем гейтам W0–W7 добавляется процесс §14.0:** PR пушится только после аудита и **трёх чистых итераций подряд**; в PR — отчёт об итерациях и строка «baseline: эталон/песочница + цифры». Гейт этапа без этого отчёта не считается закрытым.

**Команды гейтов:**
```bash
npm ci && npm run build -w apps/mini-app
npm test -w apps/secretary
npm test -w packages/secretary-data
npm test -w apps/api
npx tsx --test apps/api/src/reminders.test.ts
npm run build -w apps/secretary && node scripts/size-budget.mjs
npx playwright test
npx playwright test e2e/calendar-tasks.spec.ts
```

---

## 15. Риски

| Риск | Вероятность | Митигация |
|---|---|---|
| Два вызова `dispatchDueReminders` на тике / несколько процессов → дубли | средняя | Lease-claim + идемпотентные ключи уведомлений + тест на два параллельных sweep (§9.2) |
| Падение процесса между claim и финализацией | средняя | `next_run_at` не обнуляется, requeue по lease, повторный проход без дублей (§9.2) |
| Follow-up не срабатывает или срабатывает дважды | средняя | Отдельные `followup_at`/`followup_sent_at`, не зависят от `status`; `created`-флаг уведомления как guard; тест на `once` (§9.3) |
| Тихие часы «съедают» срочное напоминание | низкая | Перенос ≤12 ч; тихие часы настраиваются (по умолчанию 23:00–08:00); self-действия не откладываются |
| `DELETE` стал мягким — клиент ждёт физического удаления | низкая | D2; changelog в PR; `store.deleteTask` сохранён |
| `updateReminder` не очищает `nextRunAt` — баги при финализации | высокая (если не учесть) | Финализация — отдельным явным SQL (§9.2), `updateReminder` не использовать для очистки |
| Границы `version`: 409 в UI | средняя | В PWA передавать `version` из рендера; на 409 — перечитать карточку; инструменты версию не передают (§7.1) |
| Рост `app.js`/`styles.css` | средняя | Отдельный модуль экрана; `size-budget.mjs` в каждом PR W6 |
| Большой список инструментов для модели | средняя | Новые инструменты в tool-pack `calendar`/`tasks`, подключаемый по ключевым словам (`context-builder.ts:136–147`) |
| Baseline-падения путают с регрессией | высокая | Зафиксированы в §1.3 с причиной; лечатся отдельным PR (D8) |
| Расхождение SPEC и кода растёт | средняя | W0 — PR-1 вносит все поправки §13; дальше PR ссылаются на этот план |

---

## 16. Открытые решения владельца

### 16.1. Блокируют v2 (ответы нужны до W1; W0-гейт требует все)

| ID | Вопрос | Варианты | Рекомендация |
|---|---|---|---|
| **D1** | Нужен ли серверный выключатель? | A — только клиентский флаг; **A+** — флаг + env `GRIHA_CALENDAR_TASKS_DISABLED`; B — полный серверный флаг; C — per-tenant в `user_settings` | **A+** |
| **D2** | `DELETE /api/app/tasks/:id` | мягкая отмена для всех (рекомендуется) · мягкая только с `?soft=1` | **мягкая для всех** |
| **D3** | Как Telegram-кнопки вызывают действие | **в процессе бота**: `getUserByTelegramId(ctx.from.id)` → `applyTaskAction(store, actorUserId, …)` + ACL (как approval-кнопки); альтернатива — внутренний endpoint + `GRIHA_INTERNAL_TASK_TOKEN` (привязка к тенанту) | **в процессе бота** |
| **D4** | Сводка: время и канал по умолчанию | 08:00 локально, `both` · 08:00 `webpush` · 09:00 `telegram` | **08:00, `both`, настраивается** |
| **D5** | `version` в API | опциональное поле `PATCH`, обязательное в ответах (рекомендуется) · без версий | **да, по §7.1** |
| **D6** | Офлайн-создание задач/событий | вне scope (рекомендуется) · отдельный этап | **вне scope** |
| **D7** | Объём e2e | 8 сценариев SPEC §9.3 + прогон старых (рекомендуется) · только unit/API | **8 сценариев + старые** |
| **D8** | 2 падающих теста `approval-push` на baseline | отдельный PR до W1 (починить `consumePushActionNonce` — `this.now` вместо `Date.now`) · `test.skip` с issue · оставить как есть | **отдельный PR до W1** |
| **D9** | Шаг «принять поручение» (у конкурентов его почти нет: назначил → в работе) | **(а)** оставить `accept/decline` как в SPEC; (б) упростить: назначил → `in_progress`, «Отклонить» остаётся; (в) `accept` необязателен — статус сразу `in_progress`, `accept` идемпотентен | **(а)**, при желании проще — **(в)** |

**D1–D9 — блокирующие v2:** без ответа хотя бы на один из них W0 не закрывается и W1 не стартует (ответы записываются в эту таблицу и в SPEC, §13). **D10–D11 — только для v2.1** (§18): на старт и приёмку v2 не влияют, решаются после приёмки v2.

### 16.2. Только для v2.1 (не блокируют v2; можно решить после приёмки)

| ID | Вопрос | Рекомендация |
|---|---|---|
| **D10** | Какие из V1–V5 (§18) делаем в v2.1 и в каком порядке | V3 (кнопки в сводке) → V1 («Сегодня») → V2 (напоминание по умолчанию) → V4 (напоминание к событию) → V5 (повторы событий) |
| **D11** | Если делаем V2: значение по умолчанию для автонапоминания | настройка выключена (0), владелец включает 30 минут |

---

## 17. Критерии приёмки v2

1. Получены ответы на **D1–D9**, внесены в §16 и в SPEC (§13).
2. W1–W6 пройдены, каждый PR — со своим гейтом (§14); W7 — приёмка.
3. Тесты: `apps/secretary` ≥195 pass; `packages/secretary-data` все pass; `apps/api` — не хуже baseline (§1.3: 782 pass / 2 известных fail / 5 skipped) + новые тесты; `reminders.test.ts` без правок; e2e — старые 60 (кроме известных `media-notes`) + новые 8.
4. Бюджеты: `app.js ≤ 70 КБ gzip`, `styles.css ≤ 35 КБ gzip`, `runtime ≤ 8 КБ`.
5. `calendarTasksV2: false` — интерфейс ведёт себя как раньше; API отличается только аддитивными полями, мягким `DELETE` (D2) и `version`-контрактом (D5).
6. Все 7 историй `CALENDAR-TASKS-V2.md` проходят руками на стенде; в PR — «как проверить» (3–5 шагов).
7. Будильник: напоминание не теряется при падении процесса, не дублируется при двух sweep, follow-up приходит один раз (в т.ч. у одноразового напоминания), тихие часы персональны для каждого получателя.
8. В коде v2 отсутствуют пункты §19 (бэклог) и §20 («не берём»), а также V1–V5 из §18.
9. Открытых вопросов у исполнителя не остаётся.
10. **Процесс §14.0 соблюдён на каждом этапе:** в каждом PR W0–W7 есть отчёт «аудит → три чистые итерации подряд → пуш», ветка + PR (без force-push), доказательства команд и строка о baseline; PR без этого отчёта к приёмке не принимается.
11. **Эталонный baseline не ухудшен** по цифрам §1.2.1 (782 pass / 2 известных fail / 5 skipped; e2e 60 тестов, из них известные 2 `media-notes`), а не по песочным цифрам.

---

## 18. Вынесено в v2.1 (опционально, после приёмки v2)

Ничто из этого **не входит** в v2 и в §17. Каждый пункт — отдельная задача после включения флага; описание «зачем» — из обзора `docs/COMPETITOR-CALENDAR-TASKS.md`.

| ID | Пункт | Откуда (конкуренты) | Кратко |
|---|---|---|---|
| **V1** | Фильтр «Сегодня» в «Задачах» | Apple Reminders, Microsoft To Do, Sunsama | `GET /tasks?dueOn=YYYY-MM-DD` (TZ пользователя) + чип `today` в фильтрах |
| **V2** | Напоминание по умолчанию «за 30 минут до срока» | Google Calendar («за 15 минут») | `user_settings.default_reminder_offset_min` (0 = выкл.), авто-relative с ключом `auto-reminder:<taskId>`, пересчёт при переносе, без дублей (**D11**) |
| **V3** | Кнопки-ссылки в утренней сводке | Sunsama | `payload.actions` = «Календарь» / «Задачи» (2 шт.) + `url`; в Telegram — url-кнопки |
| **V4** | Напоминание к событию («за 15 минут до встречи») | Google Calendar, Apple Reminders | `reminders.event_id` + `before`; пересчёт при `PATCH` события; отмена события → `done`; `reminder_create { eventId, before }` |
| **V5** | Повторяющиеся события | Google Calendar, Outlook | `events.rrule` (DAILY / WEEKLY;BYDAY), `rrule_until`; `expand=occurrences` в `/events` и `/calendar`; правка/отмена — вся серия; общий `expandOccurrences()` в `secretary-core` (**D10**) |

---

## 19. Бэклог (после v2/v2.1, отдельные задачи)

| # | Пункт | Откуда | Эскиз |
|---|---|---|---|
| 19.1 | «Дата делать» (`plan_date`) отдельно от срока | Motion, Things 3 | колонка `tasks.plan_date`; `PATCH { planDate }`; «Сегодня» учитывает и срок, и план |
| 19.2 | Автотайм-блокинг | Motion, Reclaim.ai | нужны длительность задачи и свободные окна календаря (→ 19.6); начать с ручного блока «время на задачу» |
| 19.3 | Командный планировщик с drag-n-drop | OpenProject | недельная сетка комнаты; перетаскивание меняет `due_at`/`plan_date` (пересчёт напоминаний уже есть) |
| 19.4 | Отпуска/OOO участников | Reclaim.ai | `ooo_from/ooo_to` или событие «отпуск»; предупреждение при назначении в отпуск |
| 19.5 | «Создать задачу из сообщения» кнопкой | Microsoft Teams | действие сообщения `message-to-task` → `POST /tasks { conversationId, roomId, title }` |
| 19.6 | Внешние календари / CalDAV | Vikunja, Nextcloud | импорт `.ics` / Google/Яндекс через connectors в наш календарь отдельным слоем (`calendar_list` уже читает внешний) |
| 19.7 | Статус «на проверке» | Plane | 5-й статус или флаг `needs_review`; меняет матрицу статусов SPEC §5.2 |
| 19.8 | «Отложить» с выбором времени | Todoist, TickTick | диалог: +15 мин / +1 час / сегодня вечером / завтра утром (`snooze` уже принимает `minutes`) |
| 19.9 | Одно вхождение повтора события | Google Calendar | `event_exceptions(event_id, occurrence_date, action)`; нужно только после V5 |

---

## 20. Не берём (в v2 / v2.1)

| Не берём | Кто так делает | Почему |
|---|---|---|
| Гантт, зависимости задач, вехи, спринты, эпики | Jira, Plane, OpenProject | мимо нашей ценности «быстро записать и не потерять» |
| Несколько исполнителей на одну задачу | ClickUp, Microsoft Planner | размывает ответственность; у нас исполнитель + поручивший |
| Подзадачи | Asana, Vikunja | лишняя вложенность; хватает `details` |
| Наблюдатели (watchers) | ClickUp | в комнате и так видят все участники |
| Привычки/ритуалы (Habits) | TickTick, Reclaim.ai | путает с задачами; повторы напоминаний уже покрывают «каждый понедельник в 9:00» |
| Карма/очки | Todoist Karma | не про доверие в небольшой команде |
| ИИ-автоназначение и автотриаж без человека | Motion, Plane agents | железное правило: Гриша предлагает — человек подтверждает |
| Гео-напоминания («в магазине») | Apple Reminders | не нужны рабочей команде; приватность |
| «Входящие без исполнителя» как очередь | Jira, Plane | поручение в комнате всегда с исполнителем |

---

## 21. Источник Части II и реестр заимствований

- **Обзор:** `docs/COMPETITOR-CALENDAR-TASKS.md` (22 продукта: Asana, Trello, ClickUp, Jira/Linear, Planner+To Do, Vikunja, Plane, OpenProject, Nextcloud, Tasks.org, Motion, Reclaim, Sunsama, Akiflow, Google Calendar+Tasks, Todoist, TickTick, Apple Reminders/Things, Slack, Teams, Plane AI в Slack, Telegram-боты). **Файл добавлен в эту поставку** — в `main` до неё его не было. Если поставку принимают только в части плана, ссылки на этот файл надо оставить как «внешний обзор» и не использовать его в качестве обязательного приложения к SPEC.
- **Реестр:** `docs/COMPETITOR-ADOPTION.md` — общий adoption-реестр (агентские проекты). В эту поставку добавлен раздел **§10 «Календарь и задачи v2: заимствования из обзора таск-менеджеров»** — короткая таблица CT-01…CT-14 со статусами: `accepted` (уже в SPEC/v2), `deferred` (v2.1), `proposed` (бэклог), `rejected` (не берём).
- **Что проверено по первоисточникам** (страницы открывались): Vikunja features, Reclaim (teams/product), Motion, Plane, Todoist help (повторяющиеся даты), Tasks.org recurrence, TickTick, Microsoft support (повторяющиеся задачи), TechRadar (обзор Microsoft Planner), Google Docs Help (назначение задач), StackOverflow (Slack `/remind`). Остальные продукты описаны по общим знаниям и в файле обзора помечены как непроверенные по первоисточникам.
- **Важно для v2:** ни один пункт §18–§19 не является основанием для изменения SPEC — v2 опирается только на SPEC и §4–§13 этого плана.

---

## 22. Наблюдаемость

| Что | Как | Где |
|---|---|---|
| Аудит действий | `logAudit`: `task.create/update/accept/decline/complete/reopen/cancel`, `event.create/update/cancel`, `reminder.paused`, `digest.skipped`, `proposal.created/accepted/declined/expired` — в той же транзакции, что и изменение | существующий `logAudit` в `packages/secretary-data` |
| Логи | `[reminder]` claim / финализация / requeue / пауза (`id`, `attempts`, `runAt`); `[followup]` (`reminderId`, `runAt`, `created`); `[digest]` (`userId`, `date`, `created`); `[task-action]` источник (`api`/`telegram`/`sw`), `actorId`, `taskId`, `action`, результат. Без текстов задач и персональных данных | `console`-логгер сервисов, как в `worker.ts` |
| Счётчики | в логе раз в минуту и в диагностическом маршруте `GET /api/app/schedule-status` (capability `tasks`, только данные своего тенанта): `reminders_fired_total`, `reminders_paused_total`, `reminder_claims_requeued_total`, `notifications_created_total{kind}`, `notifications_failed_total`, `digest_sent_total`, `task_actions_total{source,action,result}`, `reminders_due_overdue` (due дольше 5 минут), `last_digest_at` | новый лёгкий маршрут в `apps/api/src/app/*`; новой инфраструктуры не вводим |
| Видимость для пользователя | приостановленное напоминание (`paused`) видно в «Задачах»; ошибка доставки — в `notifications.error`; на 409 UI показывает «дело уже изменилось» | PWA / Telegram |
| Алерты (ручные, без новой системы) | в отчёте W7 — как посмотреть: «есть `reminders_paused` > 0 → открыть список `paused`»; «`reminders_due_overdue` > 0 дольше 10 минут → проверить, жив ли worker» | — |

---

## 23. Rollout и kill switch

| Шаг | Что | Откат |
|---|---|---|
| 0 | **W0/PR-1 (docs):** поправки §13 в SPEC/V2/PROMPT, `CALENDAR-TASKS-V2-PLAN.md`, `COMPETITOR-CALENDAR-TASKS.md`, §10 к `COMPETITOR-ADOPTION.md` — мержатся в `main` вместе, чтобы не было битых ссылок | revert docs-коммита |
| 1 | **W1–W6** мержатся в `main` с флагом `calendarTasksV2: false` (D1=A+): API и инструменты активны, интерфейс — старый | флаг не включать; при D1=A+ — `GRIHA_CALENDAR_TASKS_DISABLED=1`: новые инструменты скрыты из `TOOL_CATALOG`, `/events`, `/calendar`, `/schedule-prefs` отвечают `404 feature_disabled`, задачи/напоминания продолжают работать |
| 2 | **Пилот:** владелец включает `?ff=calendarTasksV2` у себя, проходит истории 1–7 на стенде, смотрит `schedule-status` и `paused`-напоминания | выключить флаг у себя — UI возвращается к старому |
| 3 | **Включение по умолчанию** — отдельным PR (W7, PR-12) после приёмки §17 | revert PR-12: UI снова за флагом; миграции БД назад не откатываются |
| Данные | Миграции только аддитивные: новые колонки и таблицы (`nullable` или с `DEFAULT`), индекс с `WHERE`; мягкий `DELETE` (D2); старый код новые колонки игнорирует | откат кода не требует отката БД |
| Kill switch при инциденте будильника | `GRIHA_CALENDAR_TASKS_DISABLED=1` + перезапуск; напоминания, ушедшие в `paused`, видны пользователю и возвращаются `PATCH status='active'`; `GRIHA_REMINDER_SWEEP_MS` / `GRIHA_REMINDER_LEASE_MS` — только тюнинг, не отключение | перезапуск с env |
| Коммуникация | в PR — «как проверить»; в релизных заметках — что нового и что изменилось в поведении (мягкий `DELETE`, `version`, сводка, тихие часы) | — |
