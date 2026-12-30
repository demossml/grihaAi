# 00 — Аудит плана PLAN-GRIHA-V5 и что исправлено в этой версии

База проверки: `demossml/grihaAi` `origin/main` @ `08fcc9b` (клон 2026-12-30, `/workspace/grihaAi-v5`).
Проверено чтением кода: store.ts, memory-port.ts, memory.ts, context-builder.ts, automations/service.ts, automations.ts, chat.ts, permissions.ts, policy.ts, approvals.ts, devices.ts, invites.ts, rooms.ts, progress.ts, secretary screens, package.json.

## 1. Находки аудита (что было неверно или недосказано в первой версии плана)

| # | Находка | Последствие | Исправление |
|---|---|---|---|
| A1 | `MemoryKind` живёт в `packages/secretary-core/src/index.ts` (строка 593), а не только в роуте | Агент мог добавить тип только в API | В G5-01 указаны 3 обязательные точки: `secretary-core`, `routes/app/memory.ts` (Zod KINDS), `memory-port.ts` |
| A2 | `addMemory` уже дедуплицирует по точному `LOWER(text)` и **мержит** поля (store.ts:8001) | Наивная реализация supersede сломала бы дедуп | В G5-01 явно: ветка dedup остаётся; supersede применяется только после проверки existing === undefined |
| A3 | После мутаций памяти нужно вызывать `invalidatePromptContextsForUser(userId, tenantId)` (store.ts:8215) | Устаревший промпт / утечка | В G5-01/02/03 прописан обязательный вызов |
| A4 | Сборка промпта памяти — `apps/api/src/app/turns/context-builder.ts` (~строки 520–556), memoryText строится через `wrapExternalContent("memory", m)` | Неясно, куда добавлять директивы | В G5-01/06 указан точный файл и требование отдельного блока ДО memoryText |
| A5 | Recall в worker идёт через `SqliteSecretaryMemoryPort.recallSync` (`memory-port.ts:93`), тип `MemoryRecord` | Где фильтровать trust | В G5-02 указано: фильтр в `recallSync` + поле `trust` в `MemoryRecord` |
| A6 | Auto-save памяти: `turn-orchestrator.ts:131` (`tryMemoryAutoSave`) → `worker.ts:2122` (`store.addMemory`) | Где ставить trust | В G5-02 указаны обе точки |
| A7 | `AutomationCreateInput.recipe` не содержит delivery-полей; `triggerAutomationInner` создаёт **новую** conversation только если conversationId пуст, иначе пишет в существующую | «Изолированный контекст» конфликтует с текущим поведением | В G5-08 явно: default-режим `isolated` создаёт новый контекст, но это меняет поведение — закреплено решением D16 и тестом на legacy-режим `conversation` |
| A8 | Роут `automations` уже принимает `mode: exclusive|concurrent`, `triggerType: event` | Не дублировать | В G5-07 добавлено «не менять существующие поля и валидацию» |
| A9 | Режимы очереди уже есть: `chat.ts:17` (`normal|queue|steer|interrupt`), `chat.ts:293`, steer `chat.ts:362`, `/turns/:turnId/steer:499` | Первая версия могла привести к переписыванию | G5-21 переформулирован: только добавить `collect` и send-now, существующие режимы не менять |
| A10 | Guardian уже есть: `routes/app/permissions.ts:77/88`, `app/guardian/service.ts`, `app/guardian/llm.ts` | — | G5-13 использует `reviewApprovalWithGuardian`, новый ревьюер не создавать |
| A11 | Exec-policy уже есть (`routes/app/policy.ts`: sets/check/evaluations, `execPolicyCommandHash`) | — | G5-15 только расширяет `check`, не создаёт новый роут |
| A12 | Инвайты уже имеют TTL, `share-chat` создаёт invite (не публичный снимок) | Не путать share-снимок и invite | G5-25: новая таблица и новый public-роут, `invites` не трогать |
| A13 | Память в ядре уже версионируется (`memory_versions`, `kernel_memory_records`), но это **другая** подсистема | Не смешивать | G5-03: отдельная `memory_item_revisions`; kernel-таблицы не трогать |
| A14 | UI памяти — pure renderer `memoryScreenHtml` (`apps/secretary/src/screens/memory.ts`), тесты рендера — `*.test.ts` рядом | — | G5-04: рендер-функция расширяется аддитивно; события — в `apps/secretary/src/events/*` |
| A15 | `apps/api/package.json` test: `tsx --test "src/**/*.test.ts"`; `apps/secretary`: `tsx --test "src/**/*.test.ts"`; `packages/secretary-data`, `packages/core` — так же | Команды проверки | В каждой задаче указана точная команда |
| A16 | В `08fcc9b` нет `apps/pwa/src`; PWA = `apps/secretary` | Неверные пути | Все пути переписаны на `apps/secretary/src/...` |
| A17 | Первая версия содержала открытые варианты «подтвердить» | Агент мог выбрать сам | Все D1–D16 закрыты (`08-DECISIONS-FINAL.md`) |
| A18 | Не было правила «что делать при расхождении ТЗ и кода» | Агент мог «додумать» | В `01-MASTER-PLAN.md` §3 — жёсткий протокол `BLOCKED` |
| A19 | Не было обязательного списка «запрещено трогать» по задачам | Агент мог рефакторить соседнее | В каждой задаче блок «Запрещено» |
| A20 | Не было независимой верификации | Приёмка на честном слове | `09-VERIFIER-PROTOCOL.md` + чек-лист |

## 2. Что подтверждено фактами кода (можно опираться)

- `memory_items` колонки: `id, tenant_id, user_id, kind, text, status, confidence, importance, source_channel, source_conversation_id, source_message_id, created_at, updated_at` (store.ts:706).
- `addMemory` (store.ts:8001) — dedup по тексту, FTS-зеркало `memory_fts`.
- `updateMemory` (store.ts:8179) — patch `text|status|kind|importance|confidence`, синхронизирует FTS.
- `deleteMemory` (store.ts:8235) — удаляет и FTS.
- `SqliteSecretaryMemoryPort` (`memory-port.ts`) — `recall/recallSync/remember/forget`, `MemoryRecord`.
- `context-builder.ts`: recall + `memoryText` + `wrapExternalContent("memory", ...)`.
- `automations` таблица (store.ts:3014): `trigger_type, trigger_json, recipe_json, timezone, mode, max_budget_usd, max_iterations, enabled, next_run_at, version, created_by`.
- `automation_runs` (store.ts:3036).
- `createAutomation / triggerAutomation / refreshAutomationRuns / claimOneOffAutomation / processDueAutomations` (`app/automations/service.ts`).
- Роуты automations: `GET /`, `POST /`, `GET /:id`, `POST /:id/trigger`, `POST /:id/webhook-keys`, `POST /webhook/:id`, `GET /:id/runs`, `GET /:id/next-runs`, pause/resume.
- Chat modes: zod enum `normal|queue|steer|interrupt|chat|agent|auto`; steer-ветка; `/turns/:turnId/steer`, `/cancel`, `/stream`; `/chat/:id/queue`.
- `guardian`: `parseGuardianMode`, `reviewApprovalWithGuardian`, `createLlmGuardianReviewer`.
- `devices.ts`: GET/POST/DELETE только; pairing-кодов нет.
- `invites.ts`: `ttlHours` (по умолчанию 24 ч).
- `rooms.ts`: `GET/PUT /:id/agent-profile` (instructions, examples).
- `progress.ts`: только `GET /` (сводка tasks/goals/automations/usage).
- `thread.ts`: меню `share-chat` → создаёт invite (не snapshot).
- `package.json` scripts: `typecheck`, `test` (turbo), `test:e2e`, `lint`, `eval`, `security:scan`.

## 3. Итог аудита

- Все 20 идей из `GRIGA-IDEI-IZ-3-PROEKTOV.md` покрыты задачами (трассировка в `02-MATRIX.tsv`, колонка `origin`).
- Ни одна задача не требует переписывать существующее: только аддитивные изменения.
- Всего 34 задачи (добавлены G5-33 event-intents и G5-34 standing orders — идеи, не покрытые первой версией), 7 волн, ~134 SP. P0 = W1, W2; P1 = W3, W4; P2 = W5.
