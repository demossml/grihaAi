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
- [ ] B. Frontend wiring (F7–F20).
- [ ] C. Backend wiring.
- [ ] D. Волна 4.
- [ ] E. Выкат в прод.
