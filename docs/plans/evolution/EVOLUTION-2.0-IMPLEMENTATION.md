# Grisha Evolution 2.0 - реализация и статус

Базовый документ: `EVOLUTION-2.0-ARCHITECTURE-AND-IMPLEMENTATION-PLAN.md` (v1.0, снимок 1af9f9b).

## Что внедрено

| Волна | Реализация |
|---|---|
| Wave 1 - durable ingest | `POST /api/v2/events:ingest`, per-event ACK (`accepted_event_ids`, `duplicate_event_ids`, `rejected`), `event_dispatch` outbox, Core `EvolutionSink` v2 с retry/dead-letter, санитайзер объектов/массивов и bounded evidence manifest. |
| Wave 2 - очередь и lifecycle | `schema_migrations`, `work_items` с priority/aging/lease/heartbeat/dedupe, `event_dispatch`, `incidents`, `findings`, `finding_evidence`, `investigation_runs`, `proposals`, `patch_attempts`, `validation_runs`, `artifacts`, `inspection_runs`, `module_registry`, `knowledge_records`, `autonomy_policies`; recovery stale leases. |
| Wave 3 - Core Task Lifecycle | `@griha/core` `EvolutionTelemetry`: v2 envelope, trace/span correlation, turn/task/tool/provider/delegation lifecycle, `task.completed`/`task.failed`/`task.verified`, `user.feedback.corrected`; интеграция в `TurnWorker` и `runToolOnce`. |
| Wave 4 - сигналы и Findings | детерминированные правила сигналов, incident correlation, дедупликация Findings, evidence links, приоритет, Task Contract Registry и детерминированные verifier-ы, golden evaluation suite, self-evaluation метрики. |
| Wave 5 - Code Investigation + KB | read-only `RepositoryTools` (пути/поиск/чтение/git/gates), Module Registry и dependency graph, Inspection Planner со scope/version/commit skip, Knowledge Repository с provenance. |
| Wave 6 - Code Engineer + Validation | Proposal schema, Git worktree isolation, allowlisted SandboxRunner, Policy Engine (R0-R5, A0-A6, hard deny self-governance), независимый ValidationRunner и commit только после прохождения gates. |
| Wave 7 - GitHub + limited autonomy | `publishPatch`: local artifact publication, policy check `publish_pr` только после validation, статусы `local_only`/`pending_remote` без маскировки; merge/deploy/main write hard denied. |
| Wave 8 - self-evolution | self-governance paths R5 и hard deny, audit hash-chain поля, self-inspection через общий Inspection/Knowledge контур; self-patch требует A6 и отдельного решения владельца. |

## Основные модули

- `apps/evolution/src/telemetry/schema.ts` - Event Contract v2, каталог событий, нормализация legacy, санитизация.
- `apps/evolution/src/telemetry/ingest-service.ts` - durable ingest и dispatch workers.
- `apps/evolution/src/queue/work-item-repository.ts` - единая очередь.
- `apps/evolution/src/findings/pipeline.ts` - сигналы, инциденты, findings, evidence, investigation work.
- `apps/evolution/src/evaluation/task-contracts.ts` - контракты задач, verifier-ы, golden suite.
- `apps/evolution/src/investigation/orchestrator.ts` - evidence-first investigation runs.
- `apps/evolution/src/code/` - repository tools и module registry.
- `apps/evolution/src/inspection/planner.ts` - inspection scopes/runs.
- `apps/evolution/src/engineering/` - proposals, worktree, sandbox, patch controller.
- `apps/evolution/src/validation/validation.ts` - validation gates и independent review.
- `apps/evolution/src/policy/policy-engine.ts` - autonomy policy.
- `apps/evolution/src/artifacts/artifact-store.ts`, `apps/evolution/src/knowledge/repository.ts`.
- `apps/evolution/src/v2/service.ts` - композиция v2.
- `packages/core/src/evolution-telemetry.ts` - Core telemetry facade.

## API v2

- `POST /api/v2/events:ingest`
- `GET /api/v2/health`, `GET /api/v2/metrics`, `GET /api/v2/events/:id`
- `POST/GET /api/v2/findings`, `GET /api/v2/findings/:id`
- `POST /api/v2/findings/:id/investigations`, `GET /api/v2/investigations/:id`
- `POST /api/v2/findings/:id/proposals`, `GET /api/v2/proposals/:id`
- `POST /api/v2/proposals/:id/patch-attempts`, `GET /api/v2/patches/:id`
- `POST /api/v2/patches/:id/validate`, `POST /api/v2/patches/:id/publish`
- `GET /api/v2/validation-runs/:id`
- `GET/POST /api/v2/inspections`

Legacy `/api/v1/*` сохранён для обратной совместимости.
