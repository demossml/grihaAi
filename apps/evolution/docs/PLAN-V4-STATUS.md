# PLAN-EVOLUTION-V4 — статус выполнения (A–I)

Реализовано и покрыто тестами: **25 файлов, 126 тестов**, `tsc --noEmit` чисто.

| Фаза | Что сделано | Файлы | Тесты |
|---|---|---|---|
| A | Context files `AGENTS.md` вверх по дереву + override; каталог скиллов и загрузка тела по совпадению | `src/core/contextFiles.ts`, `src/core/skills.ts`, `AGENTS.md` | `tests/contextFiles.test.ts` (3) |
| B | Песочница = `git worktree` от `main` на ветке `evolution/<id>`: create/write/runTests/diff/changedFiles/cleanup, защита от path traversal | `src/codegen/worktreeSandbox.ts` | `tests/worktreeSandbox.test.ts` (3) |
| C | Агент-луп с tools (`read_file`, `search_files`, `write_file`, `run_tests`, `git_diff`), лимит итераций, токен-бюджет; `AgentCodegen` = PROPOSE→EDIT→TEST→PR | `src/codegen/tools.ts`, `src/codegen/agentLoop.ts`, `src/codegen/agentCodegen.ts` | `tests/agentLoop.test.ts` (4), `tests/agentCodegen.test.ts` (4) |
| D | Сессии в контуре: шаги агента → `SessionStore` (tool_call/final/summary + compact) | `agentCodegen.ts`, `agentLoop.ts` | `tests/agentCodegen.test.ts` |
| E | GitHub REST-клиент (fetch): issues, файлы, ветка, commit (blob→tree→commit→ref), PR; `main` запрещён; ретраи 5xx/429; outbox; `publishPatchRemote` | `src/github/client.ts`, `src/github/outbox.ts`, `src/github/publisher.ts` | `tests/githubClient.test.ts` (6), `tests/publisherRemote.test.ts` (3) |
| F | GitHubReader: open issues с меткой → patch input, дедуп по номеру (файл seen) | `src/github/reader.ts` | `tests/githubReader.test.ts` (3) |
| G | SelfUpdater (fetch → worktree кандидата → install/test → ff-merge или отказ, restart, rollback); StateArchive (diff + сессии + отчёты → `evolution/state-*`, SecretFilter) | `src/github/selfUpdate.ts`, `src/github/stateArchive.ts` | `tests/selfUpdate.test.ts` (2), `tests/stateArchive.test.ts` (1) |
| H | API: `POST/GET /api/v1/patches`, `GET /api/v1/patches/:id`, `POST /api/v1/self-update` (owner), `POST /api/v1/github/sync` (owner); роли через `RoleGuard` | `src/api/server.ts`, `src/app/main.ts` | `tests/apiPatches.test.ts` (3) |
| I | E2E: issue GH-12 → агент находит баг в worktree → правит → тесты зелёные → branch+commit+PR через GitHubClient-мок | `tests/e2e.selfImprove.test.ts` | 1 E2E |

## Что остаётся на деплой (не код)
- Задать `GITHUB_TOKEN` в Vault/env и `github.repository` в `config/evolution.yaml`; включить `github.enabled` / `self_update.enabled`.
- В проде worktree-песочнице нужен `install: ["npm", ["ci"]]` (в тестах не требуется) — параметр уже есть в `WorktreeSandbox`.
- systemd-рестарт после self-update: передать `restart` в `SelfUpdater` (например, `systemctl --user restart grisha-evolution`).

---

## Волны J–N (закрытие 5 блокеров из аудита)

| Волна | Что сделано | Файлы | Тесты |
|---|---|---|---|
| J | `GitHubClient` собирается из конфига (`github.repository` + env `github.token_env`), передаётся в `GitHubPublisher` (`client`, `outbox`, `baseBranch`); `AgentCodegen` в приложении публикует через `publishPatchRemote` (`remotePublish`) | `src/app/main.ts`, `src/codegen/agentCodegen.ts`, `src/app/config.ts` | `tests/agentCodegen.test.ts` (+1) |
| K | `EvolutionOrchestrator`: `pollIssues()` (issues→патчи), `drainOutbox()` (branch→commit→PR), `archiveState()` (архив→ветка+PR); `GitHubReader` и `StateArchive` создаются в приложении; таймер поллинга `github.poll_interval_minutes`; `POST /api/v1/github/poll`, `POST /api/v1/github/state` (owner) | `src/github/orchestrator.ts`, `src/app/main.ts`, `src/api/server.ts`, `src/github/stateArchive.ts` (`contents`) | `tests/orchestrator.test.ts` (5), `tests/apiPatches.test.ts` (+3 проверки) |
| L | `SelfUpdater` из конфига: `self_update.enabled`, `install: npm ci`, `test: npm test`, `restart: systemctl --user restart grisha-evolution`, `worktreesDir`; таймер `check_interval_minutes`; после успешного обновления автоматически `archiveState` (state-PR) | `src/app/main.ts`, `src/app/config.ts` | — (покрыто `tests/selfUpdate.test.ts`) |
| M | `AgentCodegen` получает `SkillRegistry` (каталог + загрузка тела по совпадению); `InvestigationWorker` пишет сессию расследования (question → report → summary) | `src/app/main.ts`, `src/investigation/investigationWorker.ts` | `tests/agentCodegen.test.ts`, существующие investigation-тесты |
| N | `npm run smoke` — проверка готовности: github.enabled/repository, env `GITHUB_TOKEN`, LLM-ключ, `code_generation`, `self_update.enabled`; статус `github` в `/api/v1/status` | `src/app/smoke.ts`, `package.json` | ручной запуск (сейчас честно показывает FAIL без ключей) |

Итого: **26 файлов, 132 теста зелёные**, `tsc --noEmit` чисто.

### Что осталось только на вас (руками, без кода)
1. `GITHUB_TOKEN` (права contents:write, pull_requests:write на репозиторий `demossml/grisha-evolution`) и `EVOLUTION_LLM_API_KEY` (или `DEEPSEEK_API_KEY`) — в env/Vault.
2. В `config/evolution.yaml`: `github.enabled: true`, `github.repository: "demossml/grisha-evolution"`, `development.code_generation: true`, `github.self_update.enabled: true`.
3. `npm run smoke` → все OK; затем один живой прогон: issue с меткой `evolution` → `POST /api/v1/github/poll` (owner) → PR.
