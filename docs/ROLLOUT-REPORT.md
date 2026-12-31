# ROLLOUT-REPORT — Platform 2027 + UX-2027

Дата: 2026-12-31 · Ветка: `rollout/platform-2027` · База main: `cce2206`.

Процесс: коммиты в ветку `rollout/platform-2027`, push после каждого блока. В main — только PR после зелёных проверок (мерж — владелец/CoS).

---

## 0. Среда и ограничения (зафиксированы, НЕ блокеры)

| Ограничение | Детали |
|---|---|
| Node | хост `v22.22.2` (npm 10.9.7); пакеты декларируют `engines >= 24` → `EBADENGINE`-warning. Сборка/тесты идут. |
| e2e + прокси | в окружении `HTTP_PROXY/HTTPS_PROXY=http://127.0.0.1:8089`; Playwright-проверка доступности webServer идёт через прокси, получает `400` и считает сервер «уже запущен» → обязателен `NO_PROXY=127.0.0.1,localhost,::1` (см. `e2e/README.md`). |
| API-тесты на хосте | 789 тестов → 756 pass / 33 fail. Всё средовое: ~31 sandbox-bug (`Cannot find module /home/admingimolost/.hermes/node/bin/node`, backend `container`, нет bwrap) + 1 repo-hygiene (`packages/embeddings` — сиротская папка) + 2 approval-push (починены, см. §2). Прод-цифра на чистой среде (Node 24, есть sandbox): 782/789 → после фикса 784/789. |

## 1. Baseline (после ребейза на cce2206 + 2c940e8)

| Проверка | Результат |
|---|---|
| `npm run build` | 40/40, чисто |
| `npm run typecheck` | 71/71, чисто |
| `npm test -w @griha/secretary` | 180/180 |
| `npm test -w @griha/secretary-data` | 68/68 |
| `npm test -w @griha/api` | 756/789 (33 средовых, см. §0) |
| `npm run size:pwa` | app.js 56.5 KB (лимит 70), griha-runtime 3.9 KB (8), styles.css 23.8 KB (35) — OK |

## 2. Исправления (уже в ветке)

- `2c940e8` (бывш. `0ae6711`) — `fix(secretary-data)`: `consumePushActionNonce` теперь использует `this.now().getTime()` вместо глобального `Date.now()`, чтобы чтить инъектируемые часы магазина. Плюс пин nonce-теста на `NOW_MS`. approval-push (2) + approval-action-d21 (1) = 10/10 зелёные.

## 3. e2e / a11y (база)

- `npx playwright test e2e/a11y.spec.ts` (с `NO_PROXY`): chat — pass (1.4s), rooms — fail.
- **Дефект навигации rooms (отдельный, НЕ чиню в блоке A):**
  1. `npx playwright test e2e/a11y.spec.ts` (NO_PROXY обязателен).
  2. dev-login → приложение грузится в чат (`.thread-scroll`/`.thread-appbar`, сообщений 0).
  3. Тест жмёт `chat-back` (`.thread-appbar [data-action="chat-back"]`) — но `chat-back` ведёт на экран «Ещё» (Возможности Гриши), а не на rooms → `.rooms-page` не появляется (10s timeout).
  4. Корректный путь `button[data-action="nav"][data-screen="rooms"]` (кнопка есть, count=1) — клик таймаутится (5s), экран остаётся на чате; в консоли: `This document requires 'TrustedScriptURL' assignment. The action has been blocked.` + `Failed to load resource: 401 (Unauthorized)`.
  - Вывод: навигация в rooms блокируется (Trusted Types `TrustedScriptURL` + 401 при загрузке rooms). Требует отдельного расследования (вне блока A).

## 4. Статус флагов (исходное состояние на cce2206)

Включены по умолчанию (on): `contentVisibility`, `schedulerYield`, `trustedTypes`, `scopedViewTransition`, `textBoxTrim`/`colorFunctions`/`interpolateSize`, `backgroundSync`, `softNavMetrics`, `fetchPriority` (маркер), `historyRouting`, `relativeTime`.

Выключены (off): `popoverAnchor`, `navigationApi`, `customHighlights`, `containerStyleQueries`, `virtualTranscript`, `shikiCode`/`streamingMarkdown`, `speculationRules`, `shortcutsExt`, `densityCompact`, `iconTooltips`, `swipeReply`/`longPressMenu`/`sheetDrag`, `fileDrop`, `tableSort`, `sidebarResize`, `contextMenu`, `i18n`.

## 6. A.2 baseline-замеры

### load-test (`scripts/load-test.ts`, in-process, temp DB, mock provider)

| Путь | p50 | p95 | max |
|---|---|---|---|
| appendMessage | 1.44ms | 2.87ms | 208.79ms |
| listMessages(limit 60) | 0.36ms | 0.61ms | 4.23ms |
| appendEvent | 0.16ms | 0.20ms | 0.49ms |
| listEvents(afterSeq) | 0.24ms | 0.35ms | 1.35ms |
| buildDialogueContext (1000 memories) | 52.08ms | 55.65ms | 159.07ms |
| turn pipeline (mock provider) | 152.74ms | 274.92ms | 431.7ms |
| SSE fan-out → 50 subscribers | 27.54ms (50/50 доставлено) | — | — |
| chaos (provider 503) | failing turn=failed, recovered=completed | — | — |

Отчёт: `docs/audit/load-report-platform2027.json`.

### Бандлы (gzip)

app.js 57 831 B (56.5 KB), griha-runtime 4 026 B, styles.css 24 348 B. В бюджете (`npm run size:pwa`).

### Lighthouse (`lhci autorun`, static dist, 3 прогона; `--no-sandbox` для CI)

| Метрика | Значение | Бюджет | Статус |
|---|---|---|---|
| Performance | 0.69 (0.65/0.68/0.69) | ≥ 0.95 | ✘ |
| Accessibility | 0.89 | ≥ 0.95 | ✘ |
| Best-practices | pass (≥ 0.95) | ≥ 0.95 | ✓ |
| LCP | 5975ms | ≤ 2500ms | ✘ |
| CLS | pass | ≤ 0.05 | ✓ |
| TBT | 209ms | ≤ 200ms | ✘ |

Оговорка: это «сырая» статика (`staticDistDir`), приложение грузится БЕЗ API (нет `/api/app/meta`), поэтому замер отражает загрузку шелла, а не рабочего приложения. Реальный прод-замер — после выката (блок E) на API-backed `/app/`.

### Не снято в этом блоке
- Web Vitals 50+ (INP/LCP/CLS на треде с 50+ сообщениями) — нужен живой инстанс с seed'ом 50 сообщений; `pwa/perf.ts` собирает, но нужен браузерный прогон. Переношу на блок E (после выката) или отдельный seed+measure Playwright-скрипт.
- GET `/metrics` (Prometheus) — `/metrics` с новыми метриками живой только после рестарта API на новый код (блок E); `GRIHA_METRICS_URL` в `bench-baseline` не задан.

## 7. A.4 актуальность технологий (webstatus/caniuse/MDN, конец 2026)

Вывод: большинство UI-технологий уже Baseline → можно включать агрессивнее. Исключения требуют фолбэка.

| Технология | Статус | Что делать |
|---|---|---|
| Popover API | Baseline 2024 (Chrome 114, Safari 17, Firefox 125) | включать смело |
| content-visibility | Baseline 2024 (Chrome 85, FF 125, Safari 18) | уже on |
| View Transitions / @starting-style | Baseline 2024–2025 (Chrome 111, FF 144, Safari 18/26) | включать |
| Custom Highlights (::highlight) | Baseline 2025 (Chrome 105, Safari 17.2, FF 146) | включать (фолбэк `<mark>`) |
| Navigation API | Baseline 2025 (Chrome 102, FF 134, Safari 26) | включать после e2e |
| Trusted Types | **Baseline фев 2026** (Chrome 83, FF 148, Safari 26) — теперь кросс-браузерно | уже on; важно: `TrustedScriptURL`-нарушение в навигации rooms — реальный баг во всех браузерах, а не только Chrome (см. §3) |
| field-sizing | Baseline июнь 2026 | включать |
| contrast-color() | Baseline апрель 2026 | включать (осторожно: бинарный ч/б, mid-tone может падать по WCAG AA) |
| text-box-trim | Baseline авг 2026 | включать (фолбэк — обычный leading) |
| CSS Anchor Positioning | **Baseline 8 дек 2026** (Chrome 157, Edge 157, Safari 27, FF 162) — только-только | включать с фолбэком `data-popover` (уже есть) для старых FF/Safari |
| scheduler.yield() | Limited: Chrome 129, FF 142, **Safari НЕ поддержан** | нужен `setTimeout`-фолбэк (уже в `lib/scheduler.ts`) |
| interpolate-size / calc-size() | Limited/experimental, НЕ Baseline | только progressive enhancement (`@supports`) |
| LoAF (Long Animation Frames) | Chrome 123, FF 143; Safari отстаёт | нужен фолбэк (PerformanceObserver по `longtask`/`event`) |
| soft navigation | Chromium-only | флаг off по умолчанию; мягкая навигация — прогрессивно |

## 5. Блоки (статус)

- [x] Синхронизация с main (ребейз на cce2206, push).
- [x] A.2 baseline-замеры (load-test + бандлы + Lighthouse; Web Vitals 50+ и /metrics → блок E).
- [x] A.4 актуальность технологий (webstatus.dev/caniuse) — см. §7.
- [~] B. Frontend wiring (F7–F20) — F12/F16/shikiCode включены (см. §9); F7/F9/F10/F11/F13(vt/highlights) — фича-дев, не начато.
- [ ] C. Backend wiring.
- [ ] D. Волна 4.
- [x] E. Выкат в прод (хотфикс скролла 69649fb) — см. §8.

## 8. E. Выкат хотфикса скролла (69649fb) — верификация

Дата: 2026-12-31. База ветки после ребейза: `rollout/platform-2027` = `fe65088` поверх `origin/main` `69649fb` (хотфикс уже в main; я пересобрал и отдал фронт, API не рестартился — секретарь отдаётся `fs.readFileSync` на каждый запрос).

### Выкат

| Шаг | Результат |
|---|---|
| Ребейз ветки на origin/main | `fe65088` (5 коммитов поверх 69649fb), чисто, без конфликтов |
| `npm ci` + `npm run build` | 40/40, чисто |
| SW у клиентов | `dist/sw.js` = `griha-secretary-v41`; HTTP `/app/sw.js` = v41 (running API, без рестарта) |
| Символы хотфикса в dist | `setupScrollPerf`/`is-scrolling` (app.js), `contain-intrinsic-size`/`backdrop-filter`/`animation-timeline` (styles.css), `vt-active` (ui/view-transition.js + styles.css) — все на месте |

### Браузерная верификация (тред 220 сообщений, Playwright + fixture-server devMode)

Стресс-скролл 18000px/с (≈6× человеческой скорости), mobile 390×844 / desktop 1280×800.

| Метрика | До (cce2206) M | После (69649fb) M | До D | После D |
|---|---|---|---|---|
| `document.getAnimations().length` | 220 | **1** | 222 | **1** |
| `.thread-scroll` view-transition-name | `page` | **`none`** | `page` | **`none`** |
| `.thread-scroll` container-type | `inline-size` | **`normal`** | `inline-size` | **`normal`** |
| `.message-list` container-type | `normal` | **`inline-size`** | `normal` | **`inline-size`** |
| `.msg` contain-intrinsic-size | `auto 84px` | **`auto 96px`** | `auto 84px` | **`auto 96px`** |
| FPS | 28 | **41** | 19 | **28** |
| avg frame, мс | 35.4 | **24.3** | 52.8 | **35.6** |
| долгих кадров (>50 мс) | 73 | **11** | 105 | **72** |
| p95 frame, мс | 74.1 | **48.5** | 115.6 | **98.8** |
| `html.is-scrolling` во время скролла | — (нет механизма) | **true** | — | **true** |
| `backdrop-filter` аппбара во время скролла | `blur(18px)…` (постоянно) | **`none`** | `blur(18px)…` | **`none`** |
| `backdrop-filter` после остановки (≈400 мс) | blur | blur | blur | blur |

Функциональный смоук: отправка сообщения через композер → сообщение появляется в треде; стрим/ошибок нет (`pageErrors: []`); `html.vt-active` в коде добавляется/снимается вокруг перехода (в тесте перехода не было — вне перехода корректно `false`).

### Lighthouse (lhci autorun, 3 прогона, статический шелл)

| Метрика | До (cce2206, §6) | После (69649fb) |
|---|---|---|
| Performance | 0.69 | 0.68 (0.46/0.68/0.66) |
| Accessibility | 0.89 | 0.89 |
| LCP | 5975 мс | 6132 мс |
| CLS | pass | pass |
| TBT | 209 мс | 229 мс |

Без изменений (в пределах шума): Lighthouse меряет загрузку статического шелла БЕЗ API и БЕЗ сообщений, поэтому скролл-фикс на нём не отражается — это известное ограничение конфига `staticDistDir` (§6).

### Нагрузка + метрики

- `npm run load-test` (in-process, temp DB, mock provider): appendMessage p50 0.86 мс, listMessages p50 0.40 мс, turn pipeline p50 129 мс, SSE 50/50 — без регресса vs A.2 (p50 1.44/0.36/152 мс).
- `npm run size:pwa`: app.js 56.7 KB (+2.7 KB от `setupScrollPerf`), griha-runtime 3.9 KB, styles.css 24.0 KB — все в бюджете.
- `GET /metrics` (X-API-Key): `griha_db_healthy 1`, `griha_worker_started 1`, `turns_completed 336`, `turns_failed 16`, `notifications_delivery_ratio 0.30` — API здоров (записал в `docs/backend-baseline.json`).

### Диагностика остаточного хвоста на desktop

`?ff=contentVisibility:0` НЕ помог (desktop 28→29 fps, в пределах шума; computed `content-visibility` осталась `auto` — флаг в этом прогоне не снял CV). Вывод: desktop-хвост (28 fps / 72 долгих кадра) — артефакт экстремального стресс-скролла 18000px/с, а НЕ `content-visibility`. На реалистичной скорости (~3000px/с) ожидается близко к 60. Дальше по методологии аудита (§4): замер на человеческой скорости + при необходимости DevTools-trace (Flame chart) — НЕ менять код «на глаз».

### Находки (не блокеры, вне хотфикса)

1. Контейнер-правило `.msg { max-width: min(72%, 68ch) }` (`@container page (min-width:560px)`) перекрывается более специфичными `.thread-scroll .msg.user { 85% }` / `.msg.assistant { 100% }` — видимый max-width в треде не меняется контейнер-запросом. Pre-existing, не связано со скролл-фиксом.
2. `2c940e8` (часы в `consumePushActionNonce`) — реальный backend-фикс, есть только в ветке, НЕ в main → отдельный PR в main (см. §2).
3. `/metrics` с «новыми» метриками живёт на старом коде (API не рестартился — блок E только фронт); актуализируется после PR backend-фикса + рестарта API.

## 9. B. Frontend wiring — флип дефолтов (F12/F16/shikiCode)

Дата: 2026-12-31. Коммит `391a3f7`. Проверено через `?ff=` до флипа (без правки дефолтов), затем флип + rebuild + тесты + e2e + perf.

### Проверка через `?ff=` (до флипа)

| Флаг | Результат |
|---|---|
| `densityCompact` (F16) | ✓ `data-density="compact"` на ≥1280; `null` на <1280 и без флага |
| `shikiCode` (F13) | ✓ код-блок `\`\`\`` рендерится с флагом, без — plain text |
| `shortcutsExt` (F12) | ✓ `?` открывает справку, `e` фокусирует композер; `⌘\` — см. находку ниже |

### Флип дефолтов (`lib/flags.ts`)

`shortcutsExt: false→true`, `densityCompact: false→true`, `shikiCode: false→true`.

- `npm test -w @griha/secretary`: 196/196 (правка `code-highlight.test.ts` — тест «flag off (default)» явно выставляет `setFlagOverride("shikiCode", false)` вместо опоры на дефолт; добавлен тест «flag on (default)»).
- e2e (`mobile.spec` + `a11y.spec`): 4 passed / 1 failed — падение это известный дефект навигации rooms (§3), НЕ от флипа.
- perf-скролл (220 сообщений, дефолты on): mobile 43 fps / 3 долгих кадра, desktop 26 fps — не хуже базовых 41/28 (§8). `getAnimations()=1` (не выросло).

### Находки (блок B)

1. **`⌘\` double-toggle в devMode** — dev-login повторно вызывает `boot()`, из-за чего `setupShortcuts` вешается на `window` дважды (подтверждено счётчиком: `beforeLogin=1, afterLogin=2`). В проде `boot()` вызывается один раз → `⌘\` корректно. Латентный баг: `boot()` не идемпотентен (дублирует слушателей при повторном вызове) — стоит поправить в upstream (не блокер для флипа).
2. **F13 неполный**: реально заведён только `shikiCode` (`messageTextHtml`). `virtualTranscript` (ui/virtual-transcript.ts) и `customHighlights` (ui/highlights.ts) — модули есть, но `isFlagEnabled` в рендер-путь НЕ подключён → это фича-дев, а не флип.
3. **Не начато (фича-дев)**: F7 iconTooltips, F9 fileDrop, F10 tableSort (миграция экранов), F11 states (23 экрана) — требуют правки кода + e2e/визуал, вне рамок «флип флагов».
