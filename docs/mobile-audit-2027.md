
---

## 8. Статус после исправлений (PR #12, 2027-01-01)

| Дефект | Статус | Чем подтверждено |
|---|---|---|
| Поле кода из Telegram (клавиатура, вставка) | Исправлено | `16px`-шрифт, `autocomplete=off`, `inputmode`, `enterkeyhint`, кнопка «Вставить код из буфера» (`paste-pair-code`); юнит-тесты 297/297 |
| Нижний бар смещён до первого действия | Исправлено | бар рендерится и в `booting`; grace-период 1,2 с для `visualViewport` |
| Скролл дёргается | Исправлено (CSS) | на ≤760px выключены `content-visibility:auto` у `.msg`, `scroll-timeline`/анимация прогресса, добавлены `overscroll-behavior:contain` |
| Горизонтальный перелив | Проверено | `e2e/mobile.spec.ts` 3/3 на 320/390/430 (тред, «Ещё», «Настройки»): `scrollWidth <= innerWidth`; плюс `min-width:0`, `max-width:min(62ch,100%)`, `overflow-wrap`, `pre/table` — `overflow-x:auto`, `100vw` → `100%` |
| Мигающий стартовый экран | Частично | навигация больше не исчезает при `booting`; сам скелетон/двойной рендер не менялись |
| `e2e/mobile.spec.ts` | Исправлено | тест был устаревшим (`.thread-mode`, `.thread-appbar`, `.bottomnav`) — приведён к разметке v9; 3/3 pass |
| `e2e/design-2027-parity.spec.ts` Q6, Q7 | Проходят | 8/9 pass |
| Q4 (календарь) | Остаётся | `.calwrap` содержит `Unauthorized` — данные календаря в фикстуре/API приходят неавторизованными; не связано с мобильными правками |

### Не сделано
- Baseline-замеры «до» отдельным скриптом не снимались (шаг 1).
- Системный обход P2 (тач-цели, safe-area, ландшафт, тёмная тема, reduced-motion, офлайн, пустые состояния) не выполнялся.
- Проверка на реальном iPhone/Android и в WebKit не проводилась — только Chromium-эмуляция.
- Деплой на mini.67coffee.ru — нет ssh; команда для ручного шага: `deploy/update-safe.sh`.

## 9. Системный обход (итерация 2, 2027-01-01)

Добавлен `e2e/mobile-sweep.spec.ts`: 320/390/430, маршруты `/app/`, `/app/rooms`, `/app/calendar`,
`/app/more`, `/app/tasks`, `/app/memory`, `/app/settings`; проверяет `scrollWidth <= innerWidth`,
печатает элементы-нарушители и тач-цели < 44px, ловит ошибки консоли.

Результат прогона:
- **Горизонтальный перелив: 0 на всех 7 маршрутах и всех 3 ширинах** (3/3 pass).
- Найден и исправлен выходящий за экран `.scroll-progress` (`margin: 0 -24px` из прототипа) — теперь `margin-inline: 0`.
- **Открытый дефект P2:** тач-цели меньше 44px: «К списку чатов» и «Меню» — 36×36, кнопки «Понятно» и
  «Настройки» — 39px по высоте, ссылка-скип — 37px. Селекторы правки для `.appbar` не сработали — кнопки
  находятся в другом контейнере; нужен адресный фикс в следующей итерации.
- Q4 (календарь) — по-прежнему `Unauthorized` в данных календаря на фикстуре.

## 10. Тач-цели P2 — закрыто (2027-01-01)

На мобильном (≤760px) до 44×44 подняты: `.iconb`, `.icon-btn`, `.mbtn`, `.btn`/`.btn.small`, `.tool-btn`,
`.mode-chip`/`.chip`, кнопка отправки `.composer .send` (была 38×38), кнопки док-календаря `.ph-caldock .go/.ar`
(была 15×15). Панель композера (`.composer-toolbar`/`.composer-left`) переносится по строкам, на ≤360px
скрывается подпись модели — чипы больше не выходят за экран на 320px.

Проверка: `e2e/mobile-sweep.spec.ts` + `e2e/mobile.spec.ts` — 6/6 pass (320/390/430), нарушителей перелива нет,
тач-целей < 44px нет. Единственное, что печатает sweep, — скрытая в 2027-оболочке ссылка «Перейти к сообщениям»
(`display: none`), это не интерактивная цель.

## 11. Q4 (календарь) — закрыто (2027-01-01)

Причина: e2e-фикстура поднимает `apps/api/dist`, а собранный `dist` был устаревшим — в нём не было маршрутов
календаря (`createCalendarRoutes`). Запросы `/api/app/calendar*` не находили обработчика, падали в контрольную
плоскость и возвращали `401 Unauthorized`, из-за чего `.calwrap` показывал «Ошибка · Unauthorized».

Исправление: пересобран `apps/api` и в `playwright.config.ts` `webServer.command` теперь
`npm run build -w apps/api && node e2e/fixture-server.mjs` — тесты больше не могут работать со старым `dist`.

Проверка: `e2e/design-2027-parity.spec.ts` — **9/9 pass** (включая Q4: период, вид «Месяц» и легенда).

## 12. Полный прогон на поднятом сервере (2027-01-01)

Скрипт: `scripts/mobile-audit-run.mjs` (фикстура `e2e/fixture-server.mjs`, свежая временная БД, iPhone 390×844 @2x,
touch, mock-воркер). Сценарий: загрузка → вход → отправка «Напомни завтра в 10:00 позвонить Ивану» → скролл →
экраны «Комнаты», «Календарь», «Ещё», чат, настройки → перезагрузка. Скриншоты — `reports/shots/`.

| Проверка | Результат |
|---|---|
| Горизонтальный перелив (все 7 экранов) | 0 — `scrollWidth == 390` |
| Нижний бар после входа / при фокусе в поле | `top 784, bottom 844`, не скрыт |
| Отправка сообщения | ответ получен, поле очищено, композер на месте |
| Сохранение после перезагрузки | сообщение на месте |
| Скролл ленты | работает (`scrollHeight 1041 > clientHeight 547`) |
| Ошибки консоли | только `401 /api/app/me` до входа (норма) |

### Найдено и исправлено в этом прогоне

1. **Deep links отдавали 404.** Корневые маршруты роутера (`/rooms`, `/calendar`, `/more`, `/chat`, `/settings`…)
   и `/app/<экран>` возвращали `404 Not found` — перезагрузка на экране или ссылка из пуша ломали приложение.
   Фикс: SPA-фолбэк в `apps/api/src/routes/app-static.ts` (shell с `<base href="/app/">`, чтобы `./styles.css` и
   `./app.js` резолвились в `/app/`; файлы с расширением по-прежнему 404).
2. **Trusted Types блокировал service worker и audio worklet.** `TrustedScriptURL`-ошибки в консоли
   (`pwa/update.js:51`, `app.tss:2942`): под CSP `require-trusted-types-for 'script'` нельзя передавать строку в
   `serviceWorker.register()` и `audioWorklet.addModule()`. Фикс: политика `griha-secretary` получила
   `createScriptURL`, добавлен `toTrustedScriptUrl()`; SW регистрируется, живой голос инициализируется.
3. **Падение вкладки при регистрации service worker** (`Target crashed`, в логе Chromium:
   `No binder found for interface blink.mojom.BadgeService for the service worker scope`). Причина:
   `applyBadgeCount()` в `public/sw.js` вызывал `navigator.setAppBadge()` из scope service worker, где Badging API
   не существует. Фикс: SW пересылает `{type:"griha-badge", badgeCount}` открытым окнам (клиент уже умеет это
   обрабатывать, `app.ts:6972`), `CACHE` поднят до `v48`, тесты `sw-badge.test.ts` обновлены.

Проверка после фиксов: `mobile.spec.ts` + `mobile-sweep.spec.ts` + `design-2027-parity.spec.ts` — **15/15**,
юнит-тесты secretary **297/297**, в консоли нет ни TrustedScriptURL, ни падений.

## 13. План исправлений: «было → стало» (2027-01-01)

| Область | Было | Стало |
|---|---|---|
| Deep links `/rooms`, `/calendar`, `/more`, `/settings`, `/app/<экран>` | `404 Not found` | 200 + приложение (`<base href="/app/">`) |
| Trusted Types: service worker и audio worklet | `TrustedScriptURL` ошибки, SW и живой голос не запускались | политика `createScriptURL`, `toTrustedScriptUrl()` |
| Регистрация SW | падение вкладки (`BadgeService` в SW) | SW шлёт `griha-badge` окнам, `CACHE` v48 |
| Стартовый экран | форма входа мелькала у вошедших, пока грузилось `/me` | нейтральный экран загрузки `loginBootHtml()`, форма — только после 401 |
| Бюджет CSS | `styles.css` 35.2 KB gzip > лимита 35 KB | `tokens.css` не дублируется в 2027-слое → 34.4 KB |
| Альбомная ориентация (844×390) | десктопный каркас `min-height:760px`, композер под экраном | мобильный каркас (`isMobileViewport(width,height)`), композер видим |
| Поля ввода на мобильном | композер 14px, поиск комнат 12px → iOS приближает экран | 16px на ≤760px и в альбомной ориентации |
| Тёмная тема, reduced-motion, офлайн, пустые состояния, 320px, safe-area | не проверялись | проверяются скриптом `scripts/mobile-audit-systems.mjs` — все OK |
| WebKit (эмуляция iOS) | не запускался | `AUDIT_BROWSER=webkit` у `mobile-audit-run.mjs` / `mobile-audit-systems.mjs` — все проверки OK |
| Регрессии | — | `e2e/mobile-regressions.spec.ts` (10 тестов): deep links, Trusted Types, SW, альбомная ориентация, 16px-поля |
| Десктоп 1280×900 | не проверялся | `scripts/desktop-audit-run.mjs` — перелива нет, 5 экранов OK |

Скриншоты: `reports/shots/` (390), `reports/shots-320x568/`, `reports/shots-430x932/`, `reports/webkit-shots/`,
`reports/systems/`, `reports/desktop-shots/` (в архиве `mobile-audit-final-shots.zip`).

## 14. iOS standalone PWA: скролл, съехавший экран, кнопка «вниз» (2027-01-01)

Симптомы на реальном iPhone (приложение с домашнего экрана, `viewport-fit=cover`, `black-translucent`, тёмная тема):
экран съехал вверх — шапка под статус-баром, под нижней навигацией чёрная полоса; лента не скроллится;
круглая кнопка «вниз» налезает на кнопку отправки.

Причины и исправления:

| Причина | Фикс |
|---|---|
| В standalone PWA контент начинается под статус-баром, а `env(safe-area-inset-top)` в 2027-каркасе не использовался | `.scr` в мобильном медиа-запросе получил `padding-top/left/right: env(safe-area-inset-*)` |
| Каркас `.scr` был `height: 100dvh` без фолбэка — в старых iOS и при открытой клавиатуре высота не совпадала с видимой областью, документ получал скролл и iOS сдвигал страницу | `height: 100vh; height: 100dvh; height: var(--app-height, 100dvh)` — JS уже пишет `--app-height` из `visualViewport`; документ зафиксирован: `html/body { overflow: hidden; overscroll-behavior: none }`, `body { position: fixed; inset: 0 }`, `#app { overflow: hidden }` (только мобильный медиа-запрос) |
| Лента не была изолированным скроллером | `.thread-scroll { overscroll-behavior: contain; -webkit-overflow-scrolling: touch; touch-action: pan-y }` |
| Legacy-правило поднимало `.composer-dock` на `--keyboard-inset`, хотя каркас уже сжимается по `--app-height` (двойной подъём композера) | для 2027 в мобильном режиме `transform: none`, `scroll-padding-bottom: 96px` |
| Кнопка `#scroll-bottom` стояла на `bottom: calc(100px + safe-area)` и попадала на отправку | `bottom: var(--dock-h, 200px)`; `--dock-h` считается в JS как расстояние от низа каркаса до низа ленты + 12px (`syncScrollBottomOffset()`), пересчитывается при ресайзе |

Проверка: WebKit и Chromium, 320×568 / 390×844 / 844×390 — документ не скроллится (`scrollHeight == innerHeight`),
каркас равен высоте окна, лента скроллится до конца, кнопка «вниз» не пересекает композер и отправку, кнопка видна только
при отскролленной вверх ленте. Регрессии: `e2e/mobile-regressions.spec.ts` (+2 теста), юнит-контракт CSS (+1, всего 298).
Аудит-скрипты (Chromium + WebKit, 20 системных проверок) — все OK.

### 14.1. Нижний бар по самому краю экрана

`--app-height` брался из `visualViewport.height`, а в iOS standalone он может быть меньше на высоту safe-area —
под навигацией оставалась тёмная полоса. Теперь `appHeightPx()` (mobile-nav-state.ts): без клавиатуры — `window.innerHeight`
(layout-viewport, включает safe-area), при открытой клавиатуре — `visualViewport.height`. Плюс `.ph-nav` уже имеет
`padding-bottom: calc(6px + env(safe-area-inset-bottom))` — фон бара доходит до края, иконки над индикатором «Домой».
Заодно снято CSS-правило `@media (min-width:761px) { #mobile-nav-2027 { display:none } }`: видимость решает JS, поэтому
в альбомной ориентации телефона (844×390) бар снова есть. Тесты: +1 юнит (`appHeightPx`), +2 e2e (бар у нижнего края;
бар в альбомной ориентации).

### 14.2. Десктоп: шапка и длинная лента

По скриншоту с десктопа (тёмная тема, окно ~1500px, колонка чата узкая):
- `.appbar h1` (заголовок + подзаголовок) переносился в 3 строки и не влезал в 56px; кнопка «Поиск и команды ⌘K»
  ломалась на две строки. Фикс: `h1`/`h1 small` — одна строка с многоточием, `.cmdk` — `flex:0 0 auto; nowrap`,
  `.appbar` стал `container-type: inline-size` и при ширине ≤560px прячет текстовую часть `.cmdk` (остаются иконка и ⌘K).
- Каркас `.page .app` имел `height: auto; min-height: 760px`, поэтому длинная лента растягивала всю сетку и композер
  уезжал под экран. Фикс: для десктопа (≥761×501) `height: max(760px, calc(100dvh - 92px))` и
  `grid-template-rows: minmax(0, 1fr)` — лента скроллится внутри, композер всегда на экране.
Проверка: 1280×800 / 1500×950 / 1920×1080 — композер в пределах экрана, `h1` одной строкой (32px), `.appbar` без
переполнения, лишнего скролла страницы нет (e2e +1 тест, всего 13 в mobile-regressions).

### 14.3. Единый полноэкранный каркас (desktop)

Отошли от «витринной» обёртки прототипа: `.page` больше не узкая колонка с отступами 28/24/64 и `max-width:1280px`,
а прозрачный слой на весь экран. Правила (для `design2027` и десктопного диапазона ≥761×501):

- `.page:not(.design-page) { max-width:none; padding:0; height: 100dvh (с фолбэком 100vh и var(--app-height)) }`;
- `.page > .app { height:100%; min-height:0; border:0; border-radius:0; box-shadow:none; grid-template-rows:minmax(0,1fr) }`
  — каркас совпадает с окном до пикселя, скролл только внутри ленты/сайдбара/инспектора/`.screen`;
- `html { scrollbar-gutter: auto }` — убрана 10-пиксельная полоса справа от зарезервированного под скролл места
  (страница ведь не скроллится);
- `.page.design-page` (витрина компонентов в приложении) оставлена как была.

Проверка: 1280×800, 1500×950, 1920×1080 — `.app` = [0,0,innerWidth,innerHeight], `document.scrollHeight == innerHeight`,
композер в пределах экрана при длинной ленте, календарь/задачи/память открываются на весь экран (`.screen` скроллится
внутри). e2e: `design-2027-shell` 6/6 (добавлен тест «каркас занимает весь экран»), mobile/regressions/parity/pwa/a11y — зелёные.
