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

## 5. Блоки (статус)

- [x] Синхронизация с main (ребейз на cce2206, push).
- [ ] A.2 baseline-замеры (Lighthouse, Web Vitals, load-test + /metrics) → `docs/backend-baseline.json`.
- [ ] A.4 актуальность технологий (webstatus.dev/caniuse).
- [ ] B. Frontend wiring (F7–F20).
- [ ] C. Backend wiring.
- [ ] D. Волна 4.
- [ ] E. Выкат в прод.
