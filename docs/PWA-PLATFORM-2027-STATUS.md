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

## Раунд 2 (Platform 2027, волны 1–2 backend + волна 4 частично)

| Пункт | Код | Тесты |
|---|---|---|
| Реестр отмены turn + мгновенный abort | `apps/api/src/app/turns/cancellation.ts`, wiring в `app/turns/worker.ts`, вызов в `routes/app/chat.ts` (`POST /turns/:id/cancel`) | `turns/cancellation.test.ts` |
| Реестр Zod-схем (`compile` с фолбэком) | `apps/api/src/app/validation.ts` | `validation.test.ts` |
| Undici HTTP-пул (opt-in функция) | `apps/api/src/app/http/provider-client.ts` | `provider-client.test.ts` |
| SSE writer с backpressure | `apps/api/src/app/sse/writer.ts` | `writer.test.ts` |
| Метрики Prometheus-формата + вывод в `/metrics` | `apps/api/src/app/observability/metrics.ts`, `index.ts` | `metrics.test.ts` |
| OTel за `GRIHA_OTEL=1` | `apps/api/src/app/observability/otel.ts` | `otel.test.ts` |
| Кэш prepared statements | `packages/secretary-data/src/statement-cache.ts` (+ экспорт) | `statement-cache.test.ts` |
| COOP/COEP за `GRIHA_COEP=1` | `routes/app-static.ts` → `crossOriginIsolationHeaders` | `app-static-coop.test.ts` |
| Подсветка кода в сообщениях за `shikiCode` (по умолчанию off) | `ui/code-highlight.ts` → `messageTextHtml`, `screens/thread.ts` | `code-highlight.test.ts` |
| Бенч-скрипты | `scripts/bench-baseline.mjs`, `scripts/bench-zod.mjs`, `npm run bench:baseline` | — |

Не подключено (модули/конфиги готовы, флаги выключены): SSE writer в роуты, Undici-пул к провайдерам,
prepared-cache в `SecretaryStore`, OTel-спаны в воркер, popover/highlights/virtual-transcript wiring,
Speculation Rules, fetchpriority, Built-in AI, WebMCP.
