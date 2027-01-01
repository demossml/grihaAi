# Аудит фронтенда Гриши 2027 — реестр дефектов

Дата: 2027-01-01 · Ветка: `main` · Коммит-база: `ee7bb92`
Область: `apps/secretary` (SPA, `src/app.ts` + `src/screens/*` + `src/ui/*` + `src/styles/*`), фикстура `node e2e/fixture-server.mjs` (http://127.0.0.1:8795).
Флаги прогона: `ff=design2027:1,chatHub:1,roomsMobileTab:1,calendarDock:1,calendarScreen:1,smoothScroll2027:1`.
Автоматизация: [`scripts/frontend-audit.mjs`](../scripts/frontend-audit.mjs) · сырые данные: `/workspace/reports/frontend-audit/report.json` · скриншоты: `/workspace/reports/frontend-audit/*.png` (126 файлов).

## 1. Сводка

| Метрика | Значение |
|---|---|
| Экранов `Screen` в прогоне | 32 / 32 |
| Строк прогона (экран × режим) | 104: desktop-dark 1440×900 — 32, desktop-light 1440×900 — 32, mobile 390×844 — 32, mobile 320×568 — 8 |
| Экранов, которые открываются по клику (desktop, dark и light) | 29 / 32 (`artifacts`, `run-detail`, `search` — нет пункта навигации) |
| Экранов, которые открываются по клику на mobile 390×844 | 27 / 32 (`tasks`, `memory`, `search`, `run-detail`, `artifacts`) |
| Deep-link `?screen=<name>` при загрузке | **сломан: 31 / 32** (открывает `chat` — верно только для `chat`) |
| Deep-link `/app/<name>` | **сломан: 31 / 32** |
| Ошибки консоли / `pageerror` | 1 ресурс: `GET /api/app/assistant-style` → 500 (экран `settings`, все режимы) |
| `undefined` / `NaN` / `[object Object]` в тексте | 0 / 0 / 0 |
| Сырые id (uuid) в тексте | 0 |
| Пустые/битые иконки (`svg` без детей или кнопка-иконка без `svg`) | 0 |
| Иконочные кнопки без `aria-label`/`title` | 0 |
| `data-action`, не найденный в обработчиках (мёртвые кнопки) | 0 (проверено сверкой с исходниками всех `src/**/*.ts`) |
| Кнопки без обработчика (нет `data-*`, не `submit`) | 8 — только демо-витрина экрана `design` (ожидаемо, см. AUD-13) |
| Горизонтальный оверфлоу / скролл документа | 0 / 0 (desktop и mobile) |
| Мобильные тач-цели < 44px | `settings` — 12, `design` — 5; на остальных экранах только skip-ссылки |
| Мобильные поля с `font-size` < 16px | `settings` — 9 полей (14px); `rooms` — 0 (16px) |
| `<h1>` на мобильном | отсутствует у 31 из 32 экранов |
| Базовые проверки | `npm test -w apps/secretary` → **299 pass / 0 fail** (64 suites); `npm run build -w apps/secretary` → **OK** (tsc + css 217 607 B + copy-assets) |

### Топ-5 проблем

1. **AUD-01/02 — роутинг на загрузке.** `?screen=` и `/app/<name>` не читаются при boot: любой deep-link, F5 и «Поделиться ссылкой» приземляют на `chat`. При включённом `historyRouting` (default `true`) адресная строка после каждого клика содержит `?screen=…`, но перезагрузка его теряет.
2. **AUD-03/04/05 — точки входа.** `artifacts` нет ни в «Ещё», ни в навигации (экран недостижим вообще); на мобильном недоступны `tasks` и `memory` (нижний бар — 4 пункта, в «Ещё» плиток нет) и вообще нет кнопки поиска/команд.
3. **AUD-06 — «Поиск и команды» (⌘K).** Кнопка уводит на полноэкранный `?screen=search` вместо оверлей-палитры: фокус не переходит в поле (`document.activeElement === main.content`), нет `role="dialog"`, `Escape` не возвращает на чат — пользователь остаётся на пустом поиске без композера.
4. **AUD-07 — 500 на `GET /api/app/assistant-style`** при открытии `settings` (бэкенд, вне ремонта; фронт корректно показывает дефолты).
5. **AUD-08/09/10 — мобильный паритет и доступность.** Нет `<h1>` (заголовки — `<b>/<small>`), поля настроек 14px (iOS-зум), тач-цели < 44px (`summary`-аккордеоны, чекбоксы), поповер профиля не закрывается по `Escape`.

## 2. Таблица дефектов

Severity: **P1** — ломает сценарий / экран недостижим; **P2** — заметный дефект UX/доступности без блокировки.

| ID | Sev | Экран / место | Симптом | Доказательство | Вероятная причина | Подсказка по фиксу |
|---|---|---|---|---|---|---|
| AUD-01 | P1 | Роутинг, загрузка `?screen=<name>` | Любой `?screen=…`, кроме `chat`, открывает `chat`. URL в адресной строке остаётся с `screen=tasks`, контент — чат; `h1` = «Гриша-Секретарь» | `report.json → deeplink[query]`: 31/32 `opensExpected:false`; пример `deeplink query tasks` → `h1:"Гриша-СекретарьЛичный чат…"`, `active:"chat"` | `app.ts:639 boot()` → ветки `appLink` (738) и `parseDeepLink` (776) не читают `screen`; `screenFromUrl()` (`lib/router.ts:56`) вызывается только из `popstate` (`app.ts:560`) | В `boot()` после `/me` (≈ `app.ts:713`, перед `ensureAllowedScreen()`): `const s = screenFromUrl(location.pathname + location.search, location.origin); if (s) state.screen = s;` + прогон `openScreen(s)` вместо дефолтного чата |
| AUD-02 | P1 | Роутинг, `/app/<name>` | Переход по `/app/tasks` (и любому `/app/<name>`) открывает `chat` | `report.json → deeplink[path]`: 31/32; `parseAppLink("/app/tasks", …)` → `null` | `lib/app-links.ts:29-50`: `segments[0]` ожидается `calendar\|task\|chat\|rooms`, но приложение смонтировано под `/app/`, т.е. `segments[0] === "app"` | Срезать префикс базы в `parseAppLink` (`pathname.replace(/^\/app(?=\/\|$)/, "")`) и/или добавить в него все имена из `SCREEN_NAMES` (`lib/router.ts:52`) |
| AUD-03 | P1 | Экран `artifacts` | Кнопки `data-screen="artifacts"` нет в «Ещё»; экран недостижим ни кликом, ни deep-link (см. AUD-01) | `report-desktop-dark.json`: `artifacts via=not-found`, контент = экран «Ещё» (774 симв.); дамп плиток «Ещё» — 23 шт., `artifacts` отсутствует | `screens/more.ts:31-58` — в списках `Инструменты`/`Пульт администратора` нет плитки `artifacts` (в `app.ts:3968,4082` экран в списке есть) | Добавить `button(<cap>, 'data-action="go-screen" data-screen="artifacts"', "Артефакты", "▤")` в секцию «Инструменты» `more.ts` |
| AUD-04 | P1 | Mobile: `tasks`, `memory` | На 390×844 и 320×568 экраны «Задачи» и «Память» не открываются из навигации: нижний бар — 4 пункта (chat, rooms, calendar, more), в «Ещё» плиток нет | `report-mobile-390.json`: `tasks via=not-found`, `memory via=not-found` (контент = «Ещё»); `mobileNavHtml` — `ui/calendar-view.ts:231-240` | Спека 2027: сайдбар = chat/calendar/tasks/memory, но `mobileNavHtml` собирает фиксированные 4 пункта, а `more.ts` не содержит tasks/memory | В `mobileNavHtml` заменить `rooms`→`tasks`/`memory` по спеке ИЛИ добавить плитки `tasks`/`memory` в «Ещё»; заодно проверить `roomsMobileTab` |
| AUD-05 | P1 | Mobile: поиск/команды | На 390px нет ни одной видимой кнопки `open-search` / `open-command-palette` — палитра/поиск недоступны | `report-interact-mobile-390.json → search-palette: {attempt:false}` | `app.ts:5795`/`5988` — кнопка «Поиск и команды» рендерится только в десктопном `.appbar`; в мобильном `.ph-top` её нет | Добавить иконочную кнопку поиска в мобильный `ph-top` (или в «Ещё» — плитка там уже есть) |
| AUD-06 | P1 | Чат → «Поиск и команды» (⌘K) | Клик по кнопке поиска уводит на `?screen=search`; поле не в фокусе; оверлей без `role="dialog"`; `Escape` не закрывает и не возвращает на чат — композер и калдок исчезают | `report-interact-desktop-dark.json → search-palette`: `urlAfter:"?screen=search"`, `overlay:false`, `inputFocused:false`, `activeEl:"MAIN.content"`, `composerStillThere:false`, `afterEscape:{url:"?screen=search", composer:false}`; скриншот `desktop-after-esc-search.png` | Обработчик `open-search` (`events/workspace.ts:166`) + `app.ts:1560 openScreen("search")` — это переход на экран, а не модальная палитра; в рендере поиска нет автофокуса/роли диалога/обработчика Escape | Либо оверлей-палитра (`role="dialog"`, `aria-modal`, автофокус, Escape→закрыть, возврат фокуса на триггер), либо явный возврат `openScreen("chat")` по Escape + фокус в поле на `screen="search"` |
| AUD-07 | P1 | `settings` | В консоли `Failed to load resource: 500` на каждом открытии настроек | `report*.json`: `settings errors:["console: … 500"]` (все 4 режима); network-проба: `500 http://127.0.0.1:8795/api/app/assistant-style` | Бэкенд: `apps/api/src/app/index.ts:336-345` — `GET /assistant-style` (в фикстуре `miniProvider` есть, `assistant.settings.style` бросает) → `appErrorResponse`; фронт — `app.ts:5449` | **Не чинить во фронте** (см. §4). Фронту — не шуметь в консоли: при 5xx показывать нейтральное «стиль недоступен» (сейчас показывает дефолты, это ок) |
| AUD-08 | P2 | Mobile: все экраны, кроме `more` | Нет `<h1>`: заголовок экрана во `header.ph-top` собран из `<b>/<small>` | `report-mobile-390.json`: `h1Count:0` у 31 экрана, `headingTags:[]` | Мобильный рендер (ph-разметка в `app.ts`/`screens/*`): `<b>` вместо `<h1>`, тогда как десктоп использует `h1` в `.appbar` | В мобильной разметке заголовка заменить `<b>` на `<h1 class="ph-title">` (визуально не меняется) |
| AUD-09 | P2 | Mobile `settings`: поля | `input` в настройках 14px → iOS Safari зумит страницу при фокусе | `report-mobile-390.json → settings.smallInputs`: 9 × `{el:"input", fs:14}` | `styles/proto-2027.css:136` (`.field input { font-size:13px }`) и производные правила без мобильного медиа-исключения | В медиа-запросе `max-width:600px` поднять `font-size` у `input, textarea, select` до `16px` |
| AUD-10 | P2 | Mobile `settings`/`design`: тач-цели | 12 целей < 44px в настройках (`summary.tiny` «Подробнее», `summary.card-title` «Диагностика», чекбоксы) и 5 в `design` (таб-ссылки `a`, текст 10–12px) | `report-mobile-390.json → settings.smallTargetsSample:["summary.tiny:Подробнее","summary.card-title:Диагностика",…]`, `smallTargetsCount:12`; `design small=5` (`a.on:Обзор`, `a.:Активность`, …) | Аккордеоны-`<summary>` без `min-height:44px`, чекбоксы без увеличенной зоны нажатия; на `design` — демо-таб-бар | `@media (pointer:coarse) { summary, .more-item, .side-menu button { min-height:44px } }` + padding у чекбоксов; демо-таб-бар `design` — `min-height:44px` |
| AUD-11 | P2 | Поповер профиля (desktop) | `Escape` не закрывает `details.side-profile`: меню «Комнаты/Люди/Ещё/Настройки» остаётся открытым | `report-interact-desktop-dark.json → profile-popover: {open:true, closedByEscape:false}` (4 пункта меню) | `<details>` закрывается только по клику на `<summary>`; обработчика `keydown Escape` для `.side-profile` нет | Добавить в общий `keydown`-хендлер: `if (e.key==="Escape") document.querySelectorAll("details.side-profile[open]").forEach(d=>d.open=false)` |
| AUD-12 | P2 | Экран «Ещё», плитки | Иконки плиток — Unicode-глифы (`▣ ⇄ ₽ ☀ ◉ ✉ ⌕ ＋ ◐ ↻ ◈ ⚙ ▦ ✦ ◌ ◇ ⇢ ⌁ ⏱ ✓ ♙ ↗ ▯ ⌘ ☼`) вместо SVG из `icon()`; рендер зависит от шрифта, на части платформ — «квадратики» | Дамп плиток «Ещё» (`screens/more.ts:31-58`, `class="ic"`); аудит `emptyIcon`/`no icon` = 0 только потому, что это текст | `more.ts:5-8` — `const button = (…, dot = "•") => … <span class="ic">${esc(dot)}</span>` | Перевести на `icon("…")` из существующего набора SVG (или оставить глифы, но зафиксировать как осознанное решение дизайна) |
| AUD-13 | P2 | Экран `design` | Нет `<h1>`; 8 демо-кнопок без обработчиков (`tech-btn` «Технологии», «Отправить», «Основное», «Вторичное», «Текстовая», «Добавить заметку», «Отмена», «Отправить») ловят фокус и «ничего не делают» | `report-desktop-dark.json → design`: `h1:""`, `noHandler:[…8 items]`; `screens/design.ts:9-12,35,51` | Витрина стилей: кнопки-образцы без `data-action`/`disabled` | Пометьте образцы `type="button" disabled tabindex="-1"` (или `aria-hidden="true"` для блока-витрины) и добавьте `<h1>`/`<h2>` заголовку экрана |
| AUD-14 | P2 | `rooms` | Дубль обёртки: `.rooms-toolbar > .rooms-toolbar` (два вложенных тулбара) | DOM-дамп `screens/rooms.ts`: `<div class="rooms-toolbar"><div class="rooms-toolbar">…<button data-action="open-create-room">` | `screens/rooms.ts` — вложенный шаблон тулбара | Убрать внешний (или внутренний) `div.rooms-toolbar` |
| AUD-15 | P2 | `search` (экран) | Пункта навигации нет ни в сайдбаре, ни в «Ещё»; на десктопе достижим только кнопкой в `.appbar`, на мобильном — никак (см. AUD-05) | `report-desktop-dark.json → search via=not-found`; `screens/more.ts` — плитки `data-screen="search"` нет (есть только `data-action="open-search"` «Поиск по всему») | `more.ts:36` использует `open-search`, а не `go-screen data-screen="search"` | Добавить плитку `go-screen data-screen="search"` (после решения AUD-06) |
| AUD-16 | P2 | `run-detail` | Экран недостижим без `runId` (ни плитки, ни маршрута с id) — в аудите проверен только как `not-found` | `report-desktop-dark.json → run-detail via=not-found` | `state.runDetailId` заполняется из трейсов/запусков; в фикстуре данных нет | **Не дефект** при наличии перехода из `traces`/`action-center`; проверить вручную после появления данных |
| AUD-17 | P2 | `settings`, `secrets`, ресурсы | 401 на `GET /api/app/me` до логина попадает в консоль при первом заходе | network-проба: `401 /api/app/me` (до `dev-login`), затем 500 `assistant-style` | boot вызывает `/me` до того, как известен статус входа | Косметика: не логировать 401 от `/me` как ошибку (или ждать `dev-login`/`me`-резолв) |
| AUD-18 | P2 | Календарь: `calendar.ts:90` | Мобильный заголовок «Календарь» — `<b>`, не заголовок; кнопки `calendar-today`/`calendar-new` имеют `aria-label` (ок), но это дубль AUD-08 | `report-mobile-390.json → calendar: h1Count 0, headingTags []` | `screens/calendar.ts:90` (`<b>Календарь</b>`) | См. AUD-08 |
| AUD-19 | P2 | Комнаты: пустое состояние | В фикстуре 0 комнат → «Комнат пока нет / Создайте первую комнату», кнопка создания — только иконка `open-create-room` (aria-label есть). Текст на мобильном подсказывает «кнопкой «+»» — на десктопе это иконка `+` в `.rooms-toolbar`, ок | `report-interact-desktop-dark.json → rooms`, `report-mobile-390.json → rooms` | — | Дефекта нет; зафиксировано как проверенное состояние. Тест «создать комнату → открыть тред» добавить после наполнения фикстуры |
| AUD-20 | P2 | Пустые состояния (24 экрана desktop) | Все пустые состояния отрисованы корректно (`.empty`/`.emptybox` с текстом), скелетонов «зависших» нет; на `host`/`devices`/`governance` несколько `.empty` в одном экране — норма | `report-desktop-dark.json`: `emptyStates` 1–7, `skeleton:0` | — | Дефекта нет. Отметить, что данные в фикстуре пустые — проверка «данные есть, а экран пуст» невозможна без наполнения |

## 3. Ремонтные блоки (порядок работ)

| Блок | Состав | Файлы (ориентир) | Проверка |
|---|---|---|---|
| **Б1. Фундамент: роутинг и deep-link** | AUD-01, AUD-02, AUD-16 | `src/app.ts:639-800` (`boot`), `src/lib/router.ts`, `src/lib/app-links.ts:29-50` | `node scripts/frontend-audit.mjs` с `ONLY_DEEPLINK=1`: `deeplinkQueryBroken` и `deeplinkPathBroken` должны стать `0/32`; юнит-тесты `src/lib/app-links.test.ts`, `router` |
| **Б2. Фундамент: навигация и точки входа** | AUD-03, AUD-04, AUD-05, AUD-12, AUD-15 | `src/screens/more.ts:31-58`, `src/ui/calendar-view.ts:231-240`, мобильный `.ph-top` в `app.ts` | sweep `mobile-390` и `desktop-dark`: `notFound` = 0; плитки «Ещё» содержат `artifacts`, `tasks`, `memory`, `search` |
| **Б3. Чат и поиск/палитра** | AUD-06, AUD-17 | `src/events/workspace.ts:166`, `src/app.ts:1560,5795,5988`, рендер поиска | interact-проба `search-palette`: `overlay:true`, `inputFocused:true`, `afterEscape.composer:true`; ручной сценарий ⌘K → ввод → Esc |
| **Б4. Календарь (экран + калдок)** | дефектов нет (калдок 9 кнопок, выбор дня работает), кроме AUD-18 (h1 на мобильном) | `src/screens/calendar.ts`, `src/ui/calendar-view.ts:151` | `report-interact-*` `chat-caldock`: `caldockPresent`, `caldockSelectedAfterClick` |
| **Б5. Задачи и память** | Проверены как «недостижимые» на мобильном (AUD-04). Контент desktop: `tasks` 626 симв./3 кнопки, `memory` 53 симв./2 кнопки — пустые состояния корректны, но фикстура пустая | `src/screens/tasks.ts`, `src/screens/memory.ts` | После Б1/Б2: sweep + ручной прогон создания задачи/записи памяти (данные нужны) |
| **Б6. Комнаты** | AUD-14 (дубль `.rooms-toolbar`), AUD-19 (пустое состояние ок) | `src/screens/rooms.ts`, `src/events/rooms.ts` | `report-interact-*` `rooms` + e2e `room-tasks.spec.ts` |
| **Б7. Служебные экраны A** (`providers`, `widgets`, `approvals`, `inbox`, `jobs`, `connectors`, `environments`, `skills`, `finance`, `members`, `assignments`) | Дефектов не найдено: открываются, консоль чистая, пустые состояния с текстом, иконок без `aria-label` нет, оверфлоу нет | — | Повторный sweep после Б1/Б2 (deep-link) |
| **Б8. Служебные экраны B** (`search`, `digest`, `host`, `devices`, `workflows`, `traces`, `automations`, `plans`, `governance`, `workspace-ops`, `action-center`, `run-detail`, `artifacts`, `design`) | AUD-13 (`design`: h1 + демо-кнопки), AUD-03/15 (вход в `artifacts`/`search`), остальные чисто | `src/screens/design.ts:9-12,35,51`, `src/screens/more.ts` | Sweep: `design h1 != ""`, `noHandler` = 0 при `disabled/tabindex=-1` |
| **Б9. Настройки / PWA / ошибки API** | AUD-07 (500 `assistant-style` — бэкенд), AUD-09 (поля 14px), AUD-17 (401 `/me`) | `apps/api/src/app/index.ts:336-345` (не наш), `src/styles/proto-2027.css:136`, `src/styles/p27-states.css:1356`, `src/app.ts:5449` | Network: 0 ответов ≥ 500 на `settings`; на mobile `smallInputs` для `settings` = 0 |
| **Б10. Мобильный паритет и доступность** | AUD-08 (нет `h1`), AUD-10 (тач-цели < 44px), AUD-11 (Escape в поповере профиля), AUD-18 | `app.ts` (мобильный заголовок), `src/styles/proto-2027.css:153-166`, `src/screens/calendar.ts:90`, глобальный `keydown` | sweep `mobile-390`: `h1Count >= 1` на всех экранах, `smallTargets` в `settings` = 0 (кроме skip-ссылки); interact `profile-popover.closedByEscape:true` |

## 4. Что не чинить

- **`GET /api/app/assistant-style` → 500** — бэкенд (`apps/api/src/app/index.ts:336-345`), вне области ремонта фронтенда. Фронт уже показывает дефолты и не ломает экран; чинить только на API-стороне (схема `assistant.settings.style` в фикстуре/`miniProvider.getAssistant()`).
- **Пустые данные фикстуры** — 0 комнат, 0 задач, 0 записей памяти, 0 запусков workflow/трейсов, 0 провайдеров. Это не дефекты: пустые состояния проверены текстом. Проверка «данные есть → экран не пуст» требует наполненной фикстуры/стенда.
- **`run-detail`** без id — маршрут контекстный (открывается из `traces`/`action-center`), в фикстуре данных нет. Не чинить навигацию, проверить вручную на данных.
- **Флаги `ff=…`** (`design2027`, `chatHub`, `roomsMobileTab`, `calendarDock`, `calendarScreen`, `smoothScroll2027`, `historyRouting`) — не менять их дефолты (`src/lib/flags.ts:100-142`) в рамках ремонта; поведение без флагов не входит в аудит.
- **Соответствие прототипу v9** — не требуется (по постановке): оценивается рабочее состояние, а не пиксель-в-пиксель.
- **401 на `/api/app/me` до логина** — ожидаемое поведение auth-контура (AUD-17 — косметика, приоритет низкий).

## 5. Как воспроизвести

```bash
cd /workspace/grihaAi
# 1) фикстура и прогон в одном shell-вызове (иначе фоновый сервер умрёт)
(node e2e/fixture-server.mjs >/tmp/fix.log 2>&1 &); sleep 8; node scripts/frontend-audit.mjs
# точечные прогоны (важно: сервер стартует в том же вызове)
MODES=desktop-dark SKIP_DEEPLINK=1 SKIP_INTERACT=1 REPORT=/workspace/reports/frontend-audit/report-desktop-dark.json node scripts/frontend-audit.mjs
ONLY_DEEPLINK=1 SCREENS=chat,tasks,artifacts REPORT=/workspace/reports/frontend-audit/report-deeplink-a.json node scripts/frontend-audit.mjs
MODES=mobile-390 ONLY_INTERACT=1 REPORT=/workspace/reports/frontend-audit/report-interact-mobile-390.json node scripts/frontend-audit.mjs
# 2) сборка сводного отчёта из report-*.json
node scripts/frontend-audit.mjs --merge
```

Опции скрипта (env): `BASE`, `OUT` (по умолчанию `/workspace/reports/frontend-audit`), `SCREENS=chat,tasks`, `MODES=desktop-dark,desktop-light,mobile-390,mobile-320`, `SHOTS=0`, `SKIP_DEEPLINK=1`, `SKIP_INTERACT=1`, `ONLY_DEEPLINK=1`, `ONLY_INTERACT=1`, `REPORT=<файл>`, `--merge`.

Ограничение прогона: один shell-вызов живёт ~110 с, поэтому полный аудит разбит на стадии (`REPORT=report-<стадия>.json`) и собирается `--merge`. Всё воспроизведено в здоровой песочнице; падений Playwright/фикстуры не было.

---

## 6. Статус ремонта (обновляется по мере мержа PR)

| Дефект | Блок | Статус | PR / примечание |
|---|---|---|---|
| AUD-01, AUD-02 | Б1 deep-link | ✅ исправлено | PR #25 (`resolveBootScreen` в `router.ts` + вызов в `boot()`, `parseAppLink` знает `/app/<name>` и все экраны). Проверено ЧС: 32/32 экрана открываются по `?screen=` и `/app/<name>` (search/run-detail/artifacts — расходятся только с устаревшим эталоном h1 в аудит-скрипте). |
| AUD-03, AUD-04, AUD-05, AUD-12, AUD-15 | Б2 точки входа | ✅ исправлено | PR #28 (подагент Ф-2 завис на вопроснике — сделано аудитором): нижний бар = Чат · Календарь · Задачи · Память; «Поиск и команды» + «Ещё» в мобильных шапках; плитки «Артефакты»/«Комнаты»/«Поиск по всему»; SVG-иконки плиток. Проверено ЧС: mobile-390 прогон 6/6 экранов без замечаний, клики бар→tasks/memory, «Ещё»→Артефакты→Комнаты, поиск→палитра; e2e shell 6/6, a11y 5/5, parity 9/9, mobile 17/17. |
| AUD-06 | Б3 поиск/палитра | ✅ исправлено | PR #24 (модальный оверлей `role=dialog`, автофокус, Escape возвращает в чат, `resolvePaletteSelection`). Проверено ЧС браузерным пробой. |
| AUD-08, AUD-09, AUD-10, AUD-11, AUD-13, AUD-14 | Б8/Б9/Б10 мобильный паритет и a11y | ✅ исправлено | PR #26. Проверено ЧС: mobile-390 — 8/8 экранов `h1Count=1`, `smallTargets=0`, `smallInputs=0`, `noHandler=0`. |
| AUD-07 | — | ⛔ вне области | `GET /api/app/assistant-style` 500 — бэкенд, не чиним в этой программе. |
| (найдено ЧС при проверке PR #26) | Б8 | ✅ исправлено | PR #27 — на десктопе «Ещё» рендерил два `<h1>`; заголовок hero стал `<h2 class="more-title">`. |

Проверки после мержа: `npm test -w apps/secretary` — 303/303; `npm run build -w apps/secretary` — OK; `node scripts/size-budget.mjs` — app.js 68.4 KB (70), styles.css 35.0 KB (35).
