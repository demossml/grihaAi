# Pi Roam patterns: implementation status

Реализация волн из [PI-ROAM-ANALYSIS.md](./PI-ROAM-ANALYSIS.md). Код меняется поэтапно, legacy API сохраняются.

## Wave 0 — domain vocabulary and access

- `packages/secretary-core/src/access.ts`:
  - `Workspace`, `Thing`, `Party`, `Role`, `TickDefinition`, `AccessRule`, `AccessAnswer`;
  - `resolveAccess`: наследование ролей по workspace-цепочке, `private`-граница (admin сверху проходит), тики для `people`/`agents`/`all`, `override`/`disable` с приоритетом по специфичности, причины решения;
  - `resolveToolSwitches`: слоистые наборы инструментов и выключатели (global → workspace → user);
  - `roleAtLeast`, `tickAllowed`.
- Тесты: `packages/secretary-core/src/access.test.ts`.

## Wave 1 — UX/UI framework

- `apps/secretary/src/ui/hold.ts`: `Hold<T>` (`loading/unavailable/failed/ready`), `ActionRunner` (`run/overlap/refuse/cancel`).
- `apps/secretary/src/ui/registry.ts`: `NamedRegistry` (replace/priority/dispose), `SlotRegistry`, `createUiRegistries`.
- `apps/secretary/src/ui/transcript-parts.ts`: нормализация и рендер частей transcript (text/reasoning/tool/approval/artifact/run-line/file/mention/compaction/handoff/error).
- `apps/secretary/src/ui/composer-parts.ts`: composer slots, `@` mentions, `/` prompt templates, draft key, queue helper.
- `apps/secretary/src/screens/inbox.ts` + `apps/secretary/src/app.ts`: экран «Входящие» (запросы + approvals), вкладки pending/history, действия ответа, бейдж.
- `apps/secretary/src/screens/thread.ts`: сообщение может рендерить `parts` через `transcriptPartsHtml`.
- Тесты: `apps/secretary/src/ui/pi-patterns.test.ts`, `apps/secretary/src/screens/inbox.test.ts`.

## Wave 2 — runtime, inbox, tool sets, sessions

- `agent_requests` + store methods: `createAgentRequest`, `getAgentRequest`, `listAgentRequests`, `answerAgentRequest`, `countPendingAgentRequests`.
- API `/api/app/inbox`: список запросов и approvals, создание запроса, ответ/approve/decline с идемпотентным 409.
- `tool_sets` / `tool_switches` + API `/api/app/tool-sets`: set CRUD, switches, effective resolution; мутации требуют `workspace.manage`.
- `Worker.buildContext` применяет `resolveToolSwitches` к advertised/selected tool names (global/workspace/user overrides).
- `session_states` + API `/api/app/session-states`: desired/observed, worker incarnation/seq fencing, heartbeat/stop; `TurnWorker` пишет running/observed состояния по turn.
- `apps/api/src/pi-patterns.test.ts`: inbound request lifecycle, tool set/switch resolution, session fencing and stop.

## Wave 3 — plugin contracts/facets

- `apps/api/src/app/plugins/contracts.ts`:
  - `defineFacet`, `FacetRegistry` (server/worker/web);
  - `validatePluginManifestV2`, `evolveContractValue` (`accepts`/`evolve`), `planPluginApply` (`reload`/`restart_needed`/`noop`).
- Тесты: `apps/api/src/plugin-contracts.test.ts`.
- Существующий plugin install/runtime (`apps/api/src/app/plugins/service.ts`) не сломан; новые контракты — совместимый слой для следующих плагинов.

## Wave 4 — data, config, security

- Новые таблицы создаются идемпотентно в `SecretaryStore.migratePiPatternsV1()`.
- `workspace.manage` ограничивает управление tool sets/switches; viewer/member не могут менять глобальные наборы.
- остановка сессии инкрементирует incarnation и очищает worker_id, чтобы старый worker не мог записать observation.
- Private boundary в access resolver блокирует наследование ролей и правил сверху (кроме admin).

## Что ещё не перенесено (следующие волны)

- Полный отдельный process-per-session runner (сейчас session state/worker fencing встроены в TurnWorker, без отдельного child process).
- Полный plugin source manager (npm/git install, hot reload фасетов, diagnostics view); сейчас есть contracts/facets/plan apply и существующий local plugin runtime.
- Полный перенос transcript/composer рендера в slots/tokens (модули и поддержка `parts` готовы, но app.ts всё ещё содержит исторический рендер composer).
- Real-browser/real-server test tiers и cost/mutation бюджеты как отдельный CI-контур.

## Проверки

- `npm run typecheck` — 71/71.
- `npm run lint` — чисто.
- `npm run build` — 40/40.
- `npm test -w @griha/api` — 426/426.
- `npm test -w @griha/secretary` — 58/58.
- `npm test -w @griha/secretary-core` — 33/33.
