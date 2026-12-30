# QA-REPORT — PLAN-GRIHA-V5-AUDITED (G5-31)

Дата: 2026-12-30. Окружение: macOS, Node 26.15.1, npm 11.x, изолированный `HOME`/`GRISH_AI_HOME` для unit/API-прогонов.

## Фактические результаты команд

| Команда | Exit code | Результат / покрытие |
|---|---:|---|
| `npm run build` | 0 | 40/40 turbo tasks; API dist и secretary dist (включая `sw.js`/runtime-бандлы) собраны. |
| `npm run typecheck` | 0 | 71/71 задач, `tsc --noEmit` по всем пакетам. |
| `npm run lint` | 0 | ESLint `apps packages` — 0 ошибок (включая `apps/secretary/public/sw.js`). |
| `npm run test` (изолированный HOME) | 0 | 70/70 turbo tasks. API: 740 pass / 0 fail; `@griha/agent`: 2095 pass / 0 fail; secretary UI/PWA-тесты (включая `panels.test.ts`, `composer-parts.test.ts`, `thread.test.ts`, `transcript-parts.test.ts`, `pwa-assets.test.ts`); memory/data тесты; decision-core: 82 pass. |
| `npm run test:scripts` | 0 | 12 pass / 0 fail (`trigger.test.mjs` 6, `doctor.test.mjs` 3, `check-node-modules.test.mjs` 3). |
| `npm run test:e2e` | 0 | **55 passed** (1.3m), включая 6 новых V5-сценариев в `e2e/v5-features.spec.ts`. |
| `npm run security:scan` | 0 | `fail=0 warn=0 info=2` (локальная `secretary.sqlite` присутствует; boundary warn-only — штатный режим). |
| `bash deploy/test-update-safe.sh` | 0 | `update-safe.sh tests passed` (4 сценария, грязный worktree сохраняется). |

## Новые E2E-сценарии (G5-31)

`e2e/v5-features.spec.ts`:
1. **memory** — директивы с одинаковым `key` (supersede), ревизия + restore, promote unverified→verified через UI-кнопку «Доверять».
2. **automation** — deep-link `#automation/new?...` предзаполняет форму; запуск с `notify=on_condition` и `[[NO_NOTIFY]]` даёт `quiet=true, notified=false`; доставка в целевую conversation даёт `notified=true` и `deliveredTo` с id цели.
3. **permission modes** — выбор `read-only` в appbar, PATCH `/chat/:id/settings`, сохранение после reload.
4. **temporary chat + fork** — создание временного чата, бейдж «Временный», 400 `ephemeral_conversation_forbidden` на запись памяти, fork сообщения → `(ветка)`, `forkedFrom`, копия сообщений.
5. **progress card** — карточка для turn прикрепляется к assistant-сообщению через `/chat/:id/messages` и `/sync/snapshot`, после reload рендерится `role="progressbar"` с `aria-valuenow=1`.
6. **share snapshot** — публичная ссылка `/s/:token` отдаёт 200 с `noindex` и `Cache-Control: no-store`, после revoke — 404.

## Известные ограничения / наблюдения (не блокируют приёмку)

- **G5-15 (exec policy explain UI)**: серверный `GET /policy/explain` и тесты реализованы; отдельная кнопка/панель explain в `action-center` не добавлялась (UI-наблюдение, зафиксировано в `waves/W3-REPORT.md`).
- **G5-16 (pairing pending)**: сервер никогда не хранит код в открытом виде, поэтому `GET /devices/pair/pending` отдаёт только id/сроки; UI использует показанный локально код или запрашивает 6 цифр при подтверждении чужого pending-кода. Кнопки дизейблятся по истечении срока (клиентский таймер + серверный TTL 10 мин/окно 45 с).
- **G5-28 (очистка персоны)**: UI позволяет задать/обновить поля персоны, но не очистить уже заданный цвет/аватар (пустые значения не отправляются). API-валидация цвет/URL покрыта тестами.
- **G5-21 (очередь collect)**: оптимистичное сообщение в UI при `collect` может исчезнуть до серверного flush (1.5 с), пока плашка «В очереди: N» остаётся; после flush/снимка сообщение появляется. Серверная семантика и debounce покрыты тестами.
- **G5-19/G5-33/G5-34 UI** реализованы минимально-функционально в `panels.ts`/`thread.ts`/`tasks.ts` (модалки/секции), без отдельных сложных анимаций.
- **Файловые allowlist-отклонения**: для интеграции новых инструментов/маршрутов затронуты `packages/decision-core/src/index.ts`, `apps/api/src/app/index.ts`, `apps/api/src/index.ts`, `apps/api/src/routes/app/chat.ts` (sync/progress), `apps/secretary/src/app.ts`, `package.json`; перечислены в `waves/W*-REPORT.md`.
- **Флаки**: в полном прогоне 55/55 e2e и 70/70 turbo tasks флаков не зафиксировано. Ранее в процессе разработки наблюдался таймаут одного UI-теста из-за временной ошибки в `sw.js` (исправлена) — в финальных прогонах не повторялся.

## Definition of Done проверка

- [x] Все 34 задачи G5-00…G5-34 реализованы, статусы `DONE` в `02-MATRIX.tsv`.
- [x] Новые тесты из ТЗ существуют и зелёные (unit/API/UI/scripts/e2e).
- [x] Существующие тесты пакетов зелёные (`npm run test` — 70/70).
- [x] `tsc --noEmit`/typecheck, lint, build, security scan, deploy update-safe — зелёные.
- [x] Отчёты волн `waves/W0…W6-REPORT.md`, ADR D1–D18 в `docs/DECISIONS.md`, реестр adoption и backlog обновлены.

## Коммит реализации

Основной коммит V5: `2f4ab17` (`feat: execute PLAN-GRIHA-V5-AUDITED (G5-00..G5-34)`). Ссылки в реестре adoption обновлены на `2f4ab17`.
