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
