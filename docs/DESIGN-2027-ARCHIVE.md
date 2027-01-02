# Дизайн 2027 (v1) — архив: что сделано, что сломалось, как переносить в v2

Дата: 2027-01-02 · Статус: **UI-слой «Дизайн 2027 (v1)» откатан из `main`**, код сохранён на ветке/теге `archive/design-2027`, эта ветка — точка отсчёта для v2.

| | |
|---|---|
| Последний коммит старого UI (то, что осталось в `main`) | `69649fb` — 31 дек 2026, 17:15 МСК |
| Первый коммит волны «2027» | `6a0a1c1` — 31 дек 2026, 12:24 МСК |
| Коммит, сделавший новый дизайн дефолтом | `8479691` — 31 дек 2026, 21:32 МСК |
| Где лежит вся работа v1 | ветка и тег **`archive/design-2027`** (вершина: `e77353f`) |
| Объём v1 | 177 файлов, `+24 784 / −406` строк (`apps/secretary/src` +7 210, `packages`+`apps/api` +2 653) |

> В `main` после откатa: старое рабочее приложение (состояние `69649fb`) + этот документ. Всю работу v1 можно вытащить из `archive/design-2027` по частям.

---

## 1. Хронология (что и когда происходило)

| Дата (МСК) | Коммит | Что |
|---|---|---|
| 31 дек, 17:15 | `69649fb` | последний коммит до редизайна (`fix(perf): scroll jank…`) — **база откатa** |
| 31 дек, 12:24–13:40 | `6a0a1c1` `1efa4cf` `010f10f` `60d9122` `cce2206` | Platform 2027: фича-флаги, Trusted Types, роутер, history routing, палитра с клавиатурой, relative time, i18n-каркас |
| 31 дек, 17:15–18:54 | `98406b9` `3304685` | `design-2027`: проекция календаря, задачи комнат, дизайн-токены, скролл-контроллер; права на события календаря |
| 31 дек, 19:11 | `d5a5bb4` | `w9: design 2027 shell` — 4-колоночная сетка, колонка «Чаты», нижний бар, калдок, deep links, тема. **Убрал `.thread-mode`** |
| 31 дек, 16:30–17:00 | `435a73f` `142c9ac` `186588a` `fd81811` `4d78672` `2f03d88` | w10–w15: keyed thread diff, agent-tools комнатных задач, уведомления задач, .ics/SSRF, e2e-спеки |
| 31 дек, 18:20–18:32 | `8d64809` `40c4cdb` `21422a7` `cceb1b0` `e5725a9` `c9c6c86` `8479691` | p1–p8: колонка чатов, календарь Неделя/День/Месяц, инспектор, диалоги, мобайл-поиск; **флип 7 флагов 2027 в `true`** |
| 31 дек, 21:46 | `b1e3ef2` | «каркас и экраны как в прототипе v9» (сетка 220/250/1fr/300, ws-head, профиль) |
| 1 янв, 10:05 | `927de05` | **полный перенос прототипа v9 1:1** — 79 файлов, +14 452 строки (генератор CSS, экраны, бизнес-логика, 18+3 эталона) |
| 1 янв, 10:44–11:04 | `94c9a75` `99ec20a` | сверка с эталоном, цвета/шрифты/метрики |
| 1 янв, 12:19 | `12e01bb` | арт-дирекция «Секретарь на бумаге» |
| 1 янв, 12:44 | `86fded0` | вернуть прямое прикрепление файлов «+» |
| 1 янв, 13:39–19:47 | `7f09bbf` `e253a99` `dab5e12` `1e0c490` `73216df` `722c34d` `62df1e1` `001c8d1` `1bd2350` `bc9a015` | мобильный аудит: вход по коду, нижний бар, iOS standalone, тач-цели 44px, полноэкранный каркас |
| 1 янв, 20:11–21:09 | `95789e3` `ee7bb92` `6cc9c8a` `cefee8a` `9e19b0d` `560f117` `1ec6145` | аудит 32 экранов (AUD-01…20) и ремонт блоков Б1–Б10 (PR #24–#28) |
| 2 янв, 08:16–08:42 | `18e12b3` `fb752e9` `e77353f` | регресс-гвард плиток, фикс календарного e2e, честный эталон deep-link в аудите (PR #29–#31) |

---

## 2. Архитектура фронтенда (v1)

```mermaid
flowchart TD
  A["main.ts — bootstrap"] --> B["app.ts: state + boot() + render()"]
  B --> C{"isFlagEnabled('design2027')"}
  C -- да --> D["Каркас 2027: .app / .app.with-chats / .scr.app-shell"]
  C -- нет --> E["Legacy-каркас: .mini-shell.app-shell(.thread-mode)"]
  D --> F["sidebarHtml() — 4 пункта + профиль-поповер"]
  D --> G["chatsColumnHtml() — колонка «Чаты» (chatHub)"]
  D --> H["screenHtml() → src/screens/*"]
  D --> I["inspectorHtml() — Сводка дня / Действия / Контекст"]
  H --> H1["thread / rooms / calendar / tasks / memory"]
  H --> H2["служебные: more + 23 экрана"]
  E --> H
  B --> J["events/*: обработчики data-action"]
  J --> K["apiFetch() → /api/app/*"]
  B --> L["styles/: tokens + proto-2027 + p27-states"]
```

Слои `apps/secretary/src`:

| Каталог | Роль |
|---|---|
| `app.ts` | state, boot, роутинг, `render()`, мобильный/десктопный каркас, оверлеи. ~6 000 строк — главная точка входа и главный источник конфликтов при переносе |
| `screens/*.ts` | 32 экрана: чистые HTML-функции (без сайд-эффектов) |
| `ui/*.ts` | переиспользуемые куски: `calendar-view`, `shell`, `room-panel`, `task-detail`, `command-palette`, `confirm-dialog`, `states`, `tabs`, `table`, `virtual-transcript`… |
| `lib/*.ts` | `html.ts` (`esc`, `safeUrl`, `icon()`), `router.ts`, `app-links.ts`, `deep-link.ts`, `flags.ts`, `trusted-types.ts`, `chat-list.ts`, `thread-scroll.ts` |
| `events/*.ts` | обработчики `data-action` по доменам (`workspace.ts`, `rooms.ts`, …) |
| `styles/*.css` | `tokens.css`, `proto-2027.css` (генерируется), `p27-states.css`, `components.css`, `platform.css` |

---

## 3. Дизайн-система

| Артефакт | Что это |
|---|---|
| `docs/design/griha-visual-concept-2027-breezy-v9.html` | эталон прототипа v9 (79 892 байта, sha256 зафиксирован тестом) |
| `docs/design/prototype-registry.json` | реестр v2: токены (29 светлых / 24 тёмных), 300+ правил, экраны, фрагменты, иконки |
| `scripts/extract-prototype.mjs` | генератор: тянет CSS/токены/иконки из эталона → `proto-2027.css` + registry (`--check` в тесте) |
| `src/styles/proto-2027.css` | сгенерированный слой прототипа, всё заскоуплено `[data-design="2027"]` (45 KB) |
| `src/styles/p27-states.css` | состояния/дополнения 2027 (только через `:root[data-design="2027"]`) (50 KB) |
| `src/styles/tokens.css` | алиасы токенов прототипа на переменные приложения |
| `docs/design/ART-DIRECTION.md` | арт-дирекция «Секретарь на бумаге» |
| `docs/design/PROTOTYPE-1TO1-AUDIT.md` | аудит соответствия 1:1 |

Каркас (десктоп): 4 колонки `220px / 250px / 1fr / 300px` — сайдбар, чаты, контент, инспектор; контейнер `.app.with-chats`, карточка 24px, appbar 56px, композер 56/78/80px.
Каркас (мобайл, `max-width: 760px`): `.scr.app-shell`, шапки `.ph-top` / `.ph-calhead` / `.ph-listhead`, лента `.ph-days`, бар `.ph-nav` (4 пункта), `.ph-caldock`, `.ph-fab`.
Тема: `data-design="2027"` + `data-theme="dark|light"`.

Caveat для v2: `proto-2027.css` **генерируется** — правки руками в нём запрещены (тест `prototype-parity.test.ts` проверяет дословность и заскоупленность).

---

## 4. Экраны (32, `Screen` в `src/types.ts`)

| Группа | Экраны | Файл |
|---|---|---|
| Основные | `chat` (тред), `rooms`, `calendar`, `tasks`, `memory` | `screens/thread.ts`, `rooms.ts`, `calendar.ts`, `tasks.ts`, `memory.ts` |
| Точка входа | `more` (плитки-инструменты, SVG-иконки) | `screens/more.ts` |
| Люди и доступы | `members`, `people` (вкладка комнат), `assignments` | `screens/members.ts`, `people.ts` |
| Настройки | `settings` | `screens/settings.ts` |
| Данные/финансы | `finance`, `artifacts`, `receipts` | `finance.ts`, `artifacts.ts`, `receipts.ts` |
| Календарь/задачи | `digest`, `plans`, `automations`, `action-center`, `inbox` | `panels.ts`, `control.ts`, `action-center.ts`, `inbox.ts` |
| Инфраструктура | `providers`, `connectors`, `environments`, `host`, `devices`, `workflows`, `traces`, `run-detail`, `jobs` | `providers.ts`, `connectors.ts`, `host.ts`, `ops.ts`, `run-detail.ts` |
| Знания/интеграции | `skills`, `widgets`, `approvals`, `governance`, `workspace-ops` | `skills.ts`, `skills.ts`, `panels.ts`, `control.ts`, `ops.ts` |
| Поиск | `search` | `search.ts` |
| Витрина | `design` (дизайн-система) | `design.ts` |

Навигация v1: сайдбар — `chat, calendar, tasks, memory` + профиль-поповер (`rooms`, «Люди», `more`, `settings`); мобильный нижний бар — те же 4 пункта, «Ещё» и поиск — кнопками в мобильных шапках; остальные 23 экрана — плитками в «Ещё» (`data-action="go-screen" data-screen="…"`).

---

## 5. Фича-флаги

7 флагов дизайна (по умолчанию `true` в v1, в откатанном `main` — `false`, т.е. старый UI):

| Флаг | Что включает |
|---|---|
| `design2027` | весь новый каркас/экраны (главный переключатель; `false` → legacy-ветка `render()`) |
| `chatHub` | колонка «Чаты» в 4-колоночной сетке |
| `roomsMobileTab` | мобильный нижний бар и мобильный экран комнат |
| `calendarScreen` | отдельный экран календаря (вместо модалки) |
| `calendarDock` | калдок под композером |
| `roomTasks` | задачи внутри комнат (UI + agent-tools) |
| `smoothScroll2027` | плавный скролл/scroll-driven анимации |

Платформенные флаги (появились в той же волне): `historyRouting`, `trustedTypes`, `virtualTranscript`, `paletteKeyboard`, `relativeTime`, `popoverAnchor`, `contentVisibility`, `schedulerYield`, `softNavMetrics`, `speculationRules`, `shikiCode`, `iconTooltips` и др. — см. `src/lib/flags.ts`, `docs/FEATURE-FLAGS.md`.
Включение: `?ff=design2027:1,chatHub:1,…` либо `localStorage`.

---

## 6. Что добавилось вне фронтенда (важно: это НЕ откатывалось в v1-ветке отдельно, но уехало вместе с откатом)

| Пакет | Что |
|---|---|
| `packages/secretary-data` (+599) | задачи комнат, проекция календаря, подписки .ics, уведомления задач |
| `packages/secretary-core` (+473) | shared room-tasks сервис, права, доступ к переписке комнат |
| `packages/tool-catalog` (+48) | agent-tools: `room_task_create`, `task_update`, `event_create`, `calendar_list` |
| `apps/api` | маршруты `/calendar/sources`, `/rooms/:id/tasks`, уведомления, SSRF-guard, `personal_chat` capability |
| `evals/design-2027.*` | 12 золотых кейсов + тест |

Документы: `docs/ROOMS-TASKS.md`, `docs/CALENDAR-AND-TASKS.md`, `docs/FRONTEND-UX-2027-REPORT.md`, `docs/FRONTEND-REPAIR-2027.md`, `docs/FRONTEND-REPAIR-AUDIT-2027.md`, `docs/mobile-audit-2027.md`, `docs/PWA-PLATFORM-2027-STATUS.md`.

---

## 7. Тесты, аудит и метрики v1

| Инструмент | Что делает |
|---|---|
| `npm test -w apps/secretary` | 305 юнит-тестов (64 сьюта) |
| `node scripts/size-budget.mjs` | бюджеты: app.js 68.4/70 KB, runtime 3.9/8 KB, styles.css 35.0/35 KB (gzip) |
| `npx playwright test` | 20 спеков: `secretary`, `design-2027-*` (6), `mobile*` (3), `calendar`, `room-tasks`, `people`, `invite`, `a11y`, `pwa-behavior`, `scroll-stability`, `v5-features`, `media-notes`, `secretary-room-context` |
| `node scripts/frontend-audit.mjs` | свип 32 экранов × 4 режима + deep-link + interact-пробы, отчёт в `/workspace/reports/frontend-audit/` |
| `scripts/mobile-audit-run.mjs`, `mobile-audit-systems.mjs`, `desktop-audit-run.mjs` | мобильные/десктопные аудиты |

Финальные метрики v1 (полный свип на `e77353f`):

| Метрика | Значение |
|---|---|
| Экранов открывается (desktop dark/light, mobile-390) | 32/32 (недостижим только `run-detail` — контекстный) |
| Deep-link `?screen=` / `/app/<name>` | 0/32 сломано |
| Ошибки консоли | 1 ресурс: `GET /api/app/assistant-style` → 500 (бэкенд, AUD-07) |
| `undefined`/`NaN`/uuid/мёртвые кнопки/иконки без `aria-label` | 0 |
| Тач-цели < 44px / поля < 16px на мобильном | 0 / 0 |
| `h1` на мобильном | есть на всех 40 строках |
| Оверфлоу | 0 |

Дефекты аудита AUD-01…AUD-20: закрыты все, кроме `AUD-07` (500 `assistant-style`, бэкенд) и ручных проверок на данных (`run-detail`, сценарии с комнатами/задачами — фикстура пустая).

---

## 8. Что сломалось (почему откат)

1. **Переписан каркас и разметка** (`d5a5bb4`, `927de05`): класс `.thread-mode` и старые хуки удалены, почти все сценарии переписаны. Старый e2e-набор (13 спеков, ~70 тестов: `secretary.spec.ts` 36, `people` 5, `invite` 3, `v5-features` 6, `pwa-behavior` 4, `media-notes`, `room-tasks`, `secretary-room-context`, `scroll-stability`) **падает на первом же шаге логина** — `locator('.thread-mode')` не найден.
2. **Комнаты и люди**: после переписывания UI сценарии «создать комнату → тред → участники → приглашения» перестали проходить (в v1-ветке падали 0/4 и 0/5; на откате флагов — 1/1, 2/3, 4/5).
3. **Массовый дифф**: 177 файлов, +24.8k строк за 2 дня; `app.ts` разросся, конфликты при параллельной работе.
4. **Данные/фикстура**: пустые комнаты/задачи/память в фикстуре маскировали функциональные регрессии в аудите (аудит проверял рендер, а не сценарии).

---

## 9. Как поднимать v2 (план переноса)

**Инварианты (не повторять ошибок v1):**
- не переписывать каркас целиком: сначала «двойной рендер» (старый + новый) за флагом, потом переключение;
- сохранять e2e-хуки (`.app-shell`, `.thread-scroll`, `data-action`, `data-screen`) или в том же PR обновлять спеки;
- каждый экран переносить отдельным PR с прогоном старых e2e + аудита;
- не менять дефолты флагов, пока сценарии не зелёные (в v1 флип `8479691` сделали до проверки комнат).

**Порядок:**
1. Взять код: `git checkout archive/design-2027` (или `git cherry-pick` нужных коммитов).
2. Вынести «безопасную» часть (не ломает старый UI): фича-флаги, Trusted Types, роутер/deep-link, палитра, `relativeTime`, дизайн-токены.
3. Комнаты и чат-тред переносить первыми: на них завязаны люди/приглашения/задачи.
4. Календарь/задачи/память, затем служебные 23 экрана (`more` + плитки).
5. Мобильный каркас — последним, с прогоном `mobile-sweep`, `mobile-regressions`, `mobile-audit-*`.
6. Приёмка: `npm test -w apps/secretary`, `npm run build -w apps/secretary`, `node scripts/size-budget.mjs`, полный `npx playwright test`, `node scripts/frontend-audit.mjs` — всё зелёное, и только потом `design2027: true` по умолчанию.

**Чек-лист приёмки v2:** комнаты (создать/тред/участники/приглашения/задачи) — e2e зелёные; «Ещё» → все 23 экрана открываются; deep-link 0/32; мобильный бар и шапки; `h1` на мобильном; тач-цели ≥44px; поля ≥16px; размеры в бюджете.

---

## 10. Карта файлов v1

```
apps/secretary/src/
  app.ts                       ~6k строк: state, boot, render, каркас 2027 + legacy
  types.ts                     Screen — 32 экрана
  screens/                     thread, rooms, calendar, tasks, memory, more, settings,
                               members, people, finance, artifacts, receipts, digest/plans,
                               automations, action-center, inbox, providers, connectors,
                               environments, host, devices, workflows, traces, run-detail,
                               jobs, skills, widgets, approvals, governance, workspace-ops,
                               search, design
  ui/                          shell, calendar-view, caldock-pop, room-panel, task-detail,
                               task-card, command-palette, confirm-dialog, states, tabs,
                               table, virtual-transcript, highlights, popover, overlay,
                               theme, motion, view-transition, mobile-nav-state, …
  lib/                         html (esc/safeUrl/icon), router, app-links, deep-link, flags,
                               trusted-types, chat-list, thread-scroll, i18n, scheduler, qr …
  events/                      workspace, rooms, …
  styles/                      tokens.css, proto-2027.css (генерируется), p27-states.css,
                               components.css, platform.css
docs/design/                   эталон v9, prototype-registry.json, ART-DIRECTION.md,
                               PROTOTYPE-1TO1-AUDIT.md
scripts/                       extract-prototype.mjs, frontend-audit.mjs, size-budget.mjs,
                               mobile-audit-run.mjs, mobile-audit-systems.mjs,
                               desktop-audit-run.mjs
e2e/                           20 спеков (см. §7)
```

---

## 11. Быстрые команды

```bash
# посмотреть/поднять v1
git fetch origin && git checkout archive/design-2027     # весь дизайн 2027 (v1)
npm ci && npm run build -w apps/secretary

# включить v1-интерфейс точечно на текущем main (если код перенесён)
/app/?ff=design2027:1,chatHub:1,roomsMobileTab:1,calendarDock:1,calendarScreen:1,roomTasks:1,smoothScroll2027:1

# проверки
npm test -w apps/secretary && npm run build -w apps/secretary && node scripts/size-budget.mjs
npx playwright test e2e/secretary.spec.ts e2e/people.spec.ts e2e/invite.spec.ts
node e2e/fixture-server.mjs & node scripts/frontend-audit.mjs
```
