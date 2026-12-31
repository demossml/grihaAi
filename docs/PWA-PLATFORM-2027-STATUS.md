# Platform 2027 — статус реализации плана

Источник плана: `PLAN-PWA-FRONTEND-2027.md`. Дата: 2026-12-31.

## Сделано (волны 0–2)

| Пункт | Код | Тесты |
|---|---|---|
| Фича-флаги | `src/lib/flags.ts` | `flags.test.ts` |
| `scheduler.yield()` + чанки | `src/lib/scheduler.ts`, вызов в `app.ts` (`openScreen`) | `scheduler.test.ts` |
| Trusted Types + choke-point | `src/lib/trusted-types.ts`, `setInnerHtml` в `lib/html.ts`, CSP в `apps/api/src/routes/app-static.ts` | `trusted-types.test.ts`, `security-c.test.ts` |
| `content-visibility: auto` | `platform.css §13.1`, класс `cv-on` в `renderThread` | визуально |
| Popover/Anchor модуль | `src/ui/popover.ts` (attrs + controller) | `popover.test.ts` |
| Navigation API адаптер | `src/lib/router.ts` + `syncRouteForScreen`/intercept в `app.ts` | `router.test.ts` |
| Custom Highlights | `src/ui/highlights.ts` | `highlights.test.ts` |
| Виртуализация транскрипта | `src/ui/virtual-transcript.ts` | `virtual-transcript.test.ts` |
| Подсветка кода | `src/ui/code-highlight.ts` (свой токенизатор, без shiki) | `code-highlight.test.ts` |
| Background Sync | `src/pwa/background-sync.ts` (обёртка над существующим SW-хендлером) | `background-sync.test.ts` |
| Soft Nav + LoAF | `src/pwa/perf.ts` | `perf-softnav.test.ts` |
| Типографика/цвет/CSS | `platform.css §13` | — |
| SW precache | `public/sw.js`: CACHE `v38` + 9 новых модулей в SHELL | `pwa-assets.test.ts` |
| Бюджеты | `scripts/size-budget.mjs`, `npm run size:pwa` | — |
| Lighthouse CI конфиг | `lighthouserc.cjs` | — |
| axe-core e2e | `e2e/a11y.spec.ts`, `@axe-core/playwright` | — |
| Visual-сетка | `e2e/visual/helpers.ts`, `e2e/visual/screens.spec.ts` (VISUAL=1) | — |

## Не сделано / осознанные отклонения

- **shiki / streaming markdown** — не подключались: модульный ESM-пайплайн без бандлера не тянет bare-импорты; нужен lazy-чанк через esbuild. Сейчас `ui/code-highlight.ts` — компактный токенизатор (ts/js/python/bash/sql), `html/json/css/text` — экранирование.
- **TanStack Virtual** — заменён на собственную минимальную реализацию (без зависимости).
- **Popover/Anchor в шаблонах** — модуль и хелперы атрибутов готовы, но разметка `chat-menu`/`room-panel` пока на прежнем `data-popover` (флаг `popoverAnchor` выключен).
- **Navigation API** — адаптер и wiring в `openScreen`/`boot` готовы, флаг выключен по умолчанию до e2e прогона.
- **Custom Highlights в UI поиска** — модуль готов, к экрану поиска не подключён.
- **Virtual transcript** — модуль готов, к рендеру треда не подключён (флаг off).
- **Service Worker & COOP/COEP, Speculation Rules, fetchpriority, Built-in AI расширение, WebMCP tools** — волна 3, не выполнялась.
- **Playwright visual/Lighthouse реальные прогоны** — не запускались в этом окружении (нужен браузер); конфиги готовы.
