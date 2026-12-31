# Аудит: скролл стал «невозможным» после обновления фронтенда

**Симптом:** после выката обновления визуально почти ничего не изменилось, но прокрутка треда стала резко тормозить / почти зависать.
**База:** `main` `cce2206` (Platform 2027 visual layer `fb8057e`, волны 0–2 `6a0a1c1`, backend `1efa4cf`, UX-2027 `010f10f`/`60d9122`/`cce2206`).
**Метод:** статический аудит фронтенда с атрибуцией каждого подозрения по коммитам (`git log -S`), т.к. в песочнице нет браузера для живого профилирования.

## Что нашли (ранжировано по вероятности вклада в scroll jank)

| # | Причина | Где | Появилась | Почему тормозит скролл | Статус |
|---|---|---|---|---|---|
| 1 | **Scroll-driven анимация на каждом сообщении**: `animation-timeline: view()` + `opacity/transform` висит на всех `.msg` (и на всех `.card`) | `styles/platform.css §6` | `fb8057e` | У треда на сотни сообщений — сотни view-timeline-анимаций; вместе с `content-visibility: auto` компоновщик/стили пересчитывают таймлайны всех сообщений на каждом кадре | **исправлено**: таймлайн только на последнем `.msg` / первой `.card` (1 элемент вместо сотен) |
| 2 | **Постоянные имена View Transitions** на скроллере и шапке: `.thread-scroll{view-transition-name:page}`, `.thread-appbar/.topbar{view-transition-name:appbar}`, `.content`, `.composer-dock` | `styles/platform.css §7` | `fb8057e` | Элемент с `view-transition-name` постоянно держит VT-слой/backdrop-корень; скроллер на весь экран + sticky-шапка с `backdrop-filter` поверх → пересборка слоёв при скролле | **исправлено**: имена вешаются классом `html.vt-active` только на время перехода (в `withViewTransition`) |
| 3 | **`container-type: inline-size` на самом скроллере** `.thread-scroll` | `styles/platform.css §5` | `fb8057e` | Контейнер-запросы на скроллящемся элементе = containment на скроллере; пересчёт контейнмента при каждом кадре прокрутки | **исправлено**: контейнер — `.message-list` (обычный блок внутри скроллера) и `.content`; контейнерные запросы сохранены |
| 4 | **`backdrop-filter: blur(14–18px) saturate(...)` на sticky-аппбаре, композере, bottomnav, тостах** поверх прокручиваемого контента | `styles.css:1049,1073,1033`, `platform.css §10` | было до (`fb8057e`), но усилилось после п.1–2 | Blur пересчитывается каждый кадр скролла — на телефонах это главный убийца FPS | **смягчено**: на время скролла (`html.is-scrolling`, 140 мс после последнего события) blur отключается, после остановки возвращается |
| 5 | `content-visibility: auto` + разные `contain-intrinsic-size` (84px / 96px) на `.msg` | `styles.css:894`, `platform.css §13.1` | `6a0a1c1` / было | Прыжки scrollbar и лишние перерасчёты при смене «skipped»-состояний | **исправлено**: единый `auto 96px` |
| 6 | `new Intl.RelativeTimeFormat("ru")` создаётся на каждое сообщение при каждом ре-рендере (UX-2027 F14) | `lib/html.ts` | `cce2206` (моё) | Не скролл, но каждый `renderThread` (стрим, события) становится дороже с ростом числа сообщений | **исправлено**: форматтер кэшируется модулем |
| 7 | `fmtSmartDate` в мете каждого сообщения | `screens/thread.ts` | `cce2206` | Само по себе дёшево; основной риск был в п.6 | — |
| 8 | UX-2027 CSS: `.skip-link` (fixed), `touch-action: manipulation` на `button,a,[role=button]`, `.msg-actions` 44px на coarse | `styles.css` (хвост) | `010f10f` | Проверено: на скролл не влияет (не блокирует pan, не на скроллере) | — |

## Что НЕ является причиной (проверено)
- Нет обработчиков `wheel`/`touchmove` с `preventDefault` (поиск по `app.ts`/`events/*`).
- Scroll-listener в `afterThreadRender` — `passive: true`, только `chatPinnedToBottom`/кнопка «вниз».
- `historyRouting`/`popstate`, `document.title`, `syncLightboxInert`, `inert` — на скролл не влияют.
- `view-transition` внутри `withViewTransition` — сам переход не мешает скроллу, вред был от **постоянных** имён (п.2).

## Что сделано в хотфиксе
- `styles/platform.css`: scope scroll-driven-анимаций, `html.vt-active` для VT-имён, контейнер `.message-list` вместо `.thread-scroll`.
- `styles.css`: `.is-scrolling` гасит `backdrop-filter`; единый `contain-intrinsic-size`.
- `ui/view-transition.ts`: класс `vt-active` добавляется/снимается вокруг перехода.
- `lib/html.ts`: кэш `Intl.RelativeTimeFormat`.
- `app.ts`: `setupScrollPerf()` (пассивный capture-listener, 140 мс idle).
- `public/sw.js`: `CACHE v40 → v41` (чтобы новый `app.js`/`styles.css` доехали до клиентов).
- Технологии сохранены: view transitions, container queries, scroll-driven motion (на одном элементе), `content-visibility`, `backdrop-filter` (вне скролла), `Intl.RelativeTimeFormat`.

## Как проверить после выката
1. Chrome DevTools → Performance: записать скролл треда 200+ сообщений. Ожидание: нет длинных кадров > 50 мс от «Recalculate Style»/«Layout»; FPS ~60.
2. `document.documentElement.classList.contains("is-scrolling")` → true во время скролла, false через ~140 мс.
3. Computed style у `.thread-scroll`: `view-transition-name: none` вне перехода; `container-type: normal`.
4. Если всё ещё тяжело — следующий шаг: временно `?ff=contentVisibility:0` (исключить `content-visibility`), затем убрать `backdrop-filter` у `.thread-appbar` на мобильных полностью.
5. Lighthouse/INP — см. `PROMPT-ENGINEER-ROLLOUT-V2.md` блок A.2.

## Флаги для быстрой диагностики (без пересборки)
- `?ff=contentVisibility:0` — отключить `content-visibility`.
- `?ff=relativeTime:0` — старый `fmtDate` в мете сообщений.
