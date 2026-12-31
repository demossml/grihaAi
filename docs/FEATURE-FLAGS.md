# Feature flags PWA (Platform 2027)

Реализация: `apps/secretary/src/lib/flags.ts`.

Приоритет источников: URL `?ff=name:1,name2:0` → `localStorage["griha_ff_v1"]` → значения по умолчанию.
В Node/SSR всегда возвращаются значения по умолчанию (безопасно для `tsx --test`).

| Флаг | По умолчанию | Что включает |
|---|---|---|
| `popoverAnchor` | off | Popover API + Anchor Positioning разметка (`ui/popover.ts`) |
| `contentVisibility` | **on** | `content-visibility: auto` на `.msg` (класс `.cv-on` у `.thread-scroll`) |
| `schedulerYield` | **on** | `scheduler.yield()` перед рендером экрана (`lib/scheduler.ts`) |
| `trustedTypes` | **on** | Trusted Types policy `griha-secretary`, `setInnerHtml` |
| `scopedViewTransition` | on | типы/скоуп view-transitions для треда |
| `navigationApi` | off | Navigation API адаптер (`lib/router.ts`) в `app.ts` |
| `customHighlights` | off | Custom Highlights поиска в треде (`ui/highlights.ts`) |
| `textBoxTrim` / `colorFunctions` / `interpolateSize` | on | CSS-модернизации в `platform.css §13` |
| `containerStyleQueries` | off | container style queries |
| `virtualTranscript` | off | виртуализация транскрипта (`ui/virtual-transcript.ts`) |
| `shikiCode` / `streamingMarkdown` | off | подсветка/стриминг (см. `ui/code-highlight.ts`) |
| `backgroundSync` | on | Background Sync outbox (`pwa/background-sync.ts`) |
| `softNavMetrics` | on | Soft Navigation + LoAF (`pwa/perf.ts`) |
| `speculationRules` | off | Speculation Rules (не внедрено) |
| `fetchPriority` | on | fetchpriority (не внедрено) |

API: `isFlagEnabled(flag)`, `setFlagOverride(flag, value | null)`, `resolveFlags(search)`, `flagsState()`.

## UX-2027 (аудит фронтенда, `PLAN-FRONTEND-UX-2027.md`)

| Флаг | Default | Что включает | Статус |
|---|---|---|---|
| `historyRouting` | on | `pushState`/`popstate` для экранов + восстановление скролла (F1) | проводка в `boot`/`openScreen` |
| `relativeTime` | on | относительное время сообщений (`fmtSmartDate` → `fmtRelative`, F14) | в треде |
| `shortcutsExt` | off | `?` — справка, `e` — ответить, `⌘\` — свёрнуть сайдбар (F12) | код в `setupShortcuts`, включить после e2e |
| `densityCompact` | off | `data-density="compact"` на ≥1280 (F16) | CSS + `setupDensity` |
| `paletteKeyboard` | off | (стрелки палитры работают всегда, F6; флаг зарезервирован) | — |
| `iconTooltips` | off | тултипы через anchor-positioning (F7) | не подключён |
| `swipeReply`, `longPressMenu`, `sheetDrag` | off | жесты сообщений/шторки (F8) | не подключены |
| `fileDrop` | off | drag&drop файлов (F9) | не подключён |
| `tableSort` | off | сортировка таблиц (F10) | модуль `ui/table.ts` готов, экраны не переведены |
| `sidebarResize` | off | ресайз/коллапс сайдбара (F17; коллапс по `⌘\` работает через `shortcutsExt`) | частично |
| `contextMenu` | off | ПКМ-меню (F18) | не подключён |
| `i18n` | off | словарь ru/en, `t()`, `Intl.PluralRules` (F20) | модуль `lib/i18n.ts` готов, экраны не переведены |
