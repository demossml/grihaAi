# Журнал выполнения PLAN-GRIHA-FIX-v3.1

Отчёт о выполнении 119 задач (W1–W7, W0 preflight выполнен до волн) и снятой W7-52 (решение D12).

## Коммиты
- `4554d0b` — выполнение волн W0–W7 (119 задач, сводный коммит).
- `4604614` — исправления по самоаудиту: RPM-слот, статический промпт, `redeemInvite` immediate-tx, повтор approval при активации.
- `418bf56` — follow-up по аудиту: async SQL-таймаут, `GRIHA_COFFEE_TIMEOUT_MS` для `coffee67`, TTL для auto-broker ключа, тесты approval-push/SW, CI npm baseline, устойчивость hygiene/precache тестов.

## Отклонения и уточнения
- `W7-03`: помимо перечисленных файлов обновлены `events/admin.ts`, `events/rooms.ts`, `events/workspace.ts` — все UI-ссылки переведены на fragment `#invite=`.
- `W7-22`: авто-генерируемый `params.idempotency_key` для required write-операций также получает TTL-бакет; явные `input.idempotencyKey`/`params.idempotency_key` не бакетируются (закреплено комментарием и тестом).
- `W7-36`: вместо несуществующего `better-sqlite3.interrupt()` используется async-дочерний процесс с SIGKILL по таймауту; worker/процесс получает минимальный env (`PATH`/`TMPDIR`/`LANG`). Синхронный `readSql` оставлен deprecated compatibility-wrapper с тем же env-фильтром; продовые вызовы (`server.ts`, `investigationWorker.ts`) переведены на `readSqlAsync`.
- `W7-37`: `packages/embeddings` отсутствовал в base-коммите; удалён пустой неотслеживаемый `packages/connectors`, чтобы гигиенический тест был осмысленным.
- `W7-38`: CI оба job-а ставят Node 24 и устанавливают `npm@12.0.2` перед `npm ci`; `packageManager` и `engines.node` синхронизированы. `apps/evolution/package.json` (`engines.node >=22`) не менялся — OBSERVATION из ТЗ.
- `W7-46`: e2e fixture-server переведён на overrides `secretary.config.devMode` (AUTH-03 запрещает `GRIHA_SECRETARY_DEV` при `GRIHA_SECRETARY_PWA=1`); e2e-сценарий `e2e/invite.spec.ts` добавлен и проходит.
- `W7-47`: `SHELL` дополнен 17 отсутствующими клиентскими модулями (включая новые из W6/W7) + `griha-runtime.js`/`griha-widgets.js`, `CACHE` → `griha-secretary-v36`; добавлена проверка сборки/наличия бандлов.
- `W7-51`: `worktreeRoot` Evolution переведён в `DATA_DIR`; `setup-env.ts` запоминает, существовал ли `apps/evolution/data` до прогона, чтобы тест не падал на локальном дереве разработчика, но с чистого дерева проверял отсутствие каталога.
- `W7-55`: добавлена проверка/расход approval и для ветки уже активного write-навыка; валидный approval расходуется один раз, повтор даёт `approval-not-found`.
- Обновления существующих тестов под изменившиеся контракты: `coffee-sales.test.ts` (текст retry-промпта), `token-efficiency.test.ts`/`economy.test.ts`/`context-perf.test.ts` (переход на `compactConversation`), `cli-skills-routes.test.ts` (порядок/новый навык для model-driven теста), `pwa-assets.test.ts`/`visual.test.ts`/`drafts.test.ts`/`outbox.test.ts`.

## Остаточные наблюдения
- Node 24 в локальной среде недоступен (Node v26.15.1); `npm@12.0.2 ci --dry-run` проходит, оба CI job-а теперь явно активируют npm 12. Реальный прогон GitHub Actions после пуша не наблюдался.
- В этом окружении прогнан только `e2e/invite.spec.ts`; остальные e2e-спеки не перепроверялись.
- `docs/audits/` остаётся untracked; этот отчёт — единственный добавленный в git файл трассируемости.
- Каждая задача не имеет отдельного коммита (сделаны сводные коммиты `4554d0b`, `4604614`, `418bf56`); история `main` не переписывалась.

## Трассируемость задач

### Волна 1

| Задача | ID | Файлы | Тесты | Коммит(ы) | Статус | Примечание |
|---|---|---|---|---|---|---|
| W1-01 | CON-03 | `packages/http-client/src/index.ts`, `apps/mcp-http/src/server.ts`, `apps/api/src/app/turns/coffee-token.ts` | `packages/http-client/src/edge.test.ts`, `packages/http-client/src/index.test.ts`, `apps/mcp-http/src/server.test.ts`, `apps/api/src/coffee-token-resolver.test.ts` | 4554d0b | DONE |  |
| W1-02 | AUTH-01 | `apps/api/src/app/index.ts`, `apps/api/src/app/auth/permissions.ts`, `apps/api/src/app/auth/routes.ts` | `apps/api/src/device-scope.test.ts` | 4554d0b | DONE |  |
| W1-03 | CFG-01 | `apps/api/src/app/providers/key-rotation.ts`, `scripts/rotate-master-key.mjs` | `apps/api/src/provider-rotation.test.ts` | 4554d0b | DONE |  |
| W1-04 | EVR-01 | `packages/secretary-data/src/store.ts` | `packages/secretary-data/src/retention.test.ts` | 4554d0b | DONE |  |
| W1-05 | EVR-04 | `packages/secretary-data/src/store.ts`, `apps/api/src/routes/app/security.ts`, `docs/SECURITY.md` | `packages/secretary-data/src/new-features.test.ts` | 4554d0b | DONE |  |
| W1-06 | CLI-03 | `apps/api/src/app/cli-skills/executor.ts`, `packages/runtime/src/command-builders.ts`, `packages/skills/src/contracts.ts` | `apps/api/src/cli-skills-sandbox-defaults.test.ts`, `apps/api/src/cli-skills-v2.test.ts`, `apps/api/src/self-skills.test.ts` | 4554d0b | DONE |  |
| W1-07 | CLI-03 | `Containerfile`, `apps/api/src/app/index.ts`, `/meta` | `apps/api/src/sandbox-meta.test.ts`, `scripts/check-sandbox.mjs` | 4554d0b | DONE |  |

### Волна 2

| Задача | ID | Файлы | Тесты | Коммит(ы) | Статус | Примечание |
|---|---|---|---|---|---|---|
| W2-01 | CLI-01 | `packages/decision-core/src/index.ts`, `apps/api/src/app/turns/context-builder.ts` | `packages/decision-core/src/w2-routing.test.ts`, `apps/api/src/cli-context.test.ts` | 4554d0b | DONE |  |
| W2-02 | COF-01 | `packages/decision-core/src/index.ts` | `packages/decision-core/src/w2-coffee-routing.test.ts` | 4554d0b | DONE |  |
| W2-03 | CLI-02 | `apps/api/src/app/turns/worker.ts`, `packages/skills/src/cli-skills.ts` | `apps/api/src/w2-cli-skill-fixtures.test.ts` | 4554d0b | DONE |  |
| W2-04 | CLI-04 | `apps/secretary/src/screens/cli-skills.ts`, `apps/secretary/src/screens/skills.ts`, `apps/secretary/src/types.ts` | `apps/api/src/w2-cli-skill-approval.test.ts`, `apps/secretary/src/screens/cli-skills.test.ts` | 4554d0b | DONE |  |
| W2-05 | COF-02 | `apps/api/src/app/turns/worker.ts` | `apps/api/src/w2-coffee-autoseed.test.ts` | 4554d0b | DONE |  |
| W2-06 | COF-03 | `apps/api/src/app/turns/worker.ts` | `apps/api/src/w2-coffee-store-uuid.test.ts` | 4554d0b | DONE |  |
| W2-07 | CLI-05 | `apps/api/src/app/cli-skills/executor.ts` | `apps/api/src/cli-skills-v2.test.ts`, `apps/api/src/w2-code-mode-empty.test.ts` | 4554d0b | DONE |  |
| W2-08 | CLI-07 | `packages/skills/src/connectors/mcp.ts`, `packages/skills/src/api-skills.ts` | `packages/skills/src/w2-base-path.test.ts` | 4554d0b | DONE |  |
| W2-09 | CLI-09 | `apps/api/src/app/cli-skills/manager.ts` | `apps/api/src/w2-skill-draft-visibility.test.ts` | 4554d0b | DONE |  |
| W2-10 | CLI-10 | `packages/tool-catalog/src/index.ts`, `apps/api/src/app/cli-skills/manager.ts`, `apps/api/src/app/turns/worker.ts` | `apps/api/src/w2-skill-workspace-scope.test.ts` | 4554d0b | DONE |  |
| W2-11 | FU-CLI-01 | `apps/api/src/app/cli-skills/executor.ts`, `apps/api/src/app/cli-skills/runtime.ts` | `apps/api/src/w2-skill-run-code-input.test.ts` | 4554d0b | DONE |  |
| W2-12 | FU-CLI-02 | `apps/api/src/app/cli-skills/runtime.ts` | `apps/api/src/cli-skills-v2.test.ts` | 4554d0b | DONE |  |

### Волна 3

| Задача | ID | Файлы | Тесты | Коммит(ы) | Статус | Примечание |
|---|---|---|---|---|---|---|
| W3-01 | TLS-01 | `packages/decision-core/src/index.ts` | `packages/decision-core/src/manifest.coverage.test.ts`, `apps/api/src/plan-mode-submit.test.ts` | 4554d0b | DONE |  |
| W3-02 | BL-02 | `packages/workspace/src/checkpoint.ts` | `packages/workspace/src/checkpoint.identity.test.ts` | 4554d0b | DONE |  |
| W3-03 | BL-03 | `apps/agent/tests/global-home.ts`, `apps/agent/tests/setup.ts`, `apps/agent/package.json` | `apps/agent/tests/unit/setup-isolation.test.ts` | 4554d0b | DONE |  |

### Волна 4

| Задача | ID | Файлы | Тесты | Коммит(ы) | Статус | Примечание |
|---|---|---|---|---|---|---|
| W4-01 | AUTH-02 | `apps/api/src/app/auth/permissions.ts`, `packages/agent-kernel/src/artifacts/ArtifactStore.ts`, `apps/api/src/routes/app/artifacts.ts` | `apps/api/src/auth-artifacts-authz.test.ts` | 4554d0b | DONE |  |
| W4-02 | AUTH-03 | `apps/api/src/app/auth/routes.ts`, `apps/api/src/app/config.ts` | `apps/api/src/dev-access-guard.test.ts` | 4554d0b | DONE |  |
| W4-03 | SEC-01 | `packages/secretary-data/src/store.ts`, `packages/secretary-data/src/app-secrets.ts` | `packages/secretary-data/src/app-secrets-ciphertext.test.ts`, `apps/api/src/app-secrets.test.ts` | 4554d0b | DONE |  |
| W4-04 | SEC-04 | `packages/core/src/boundary.ts`, `apps/api/src/app/turns/boundary-audit.ts`, `apps/api/src/app/turns/provider-call.ts` | `apps/api/src/boundary-audit.test.ts`, `packages/core/src/boundary-wildcard.test.ts` | 4554d0b | DONE |  |
| W4-05 | SEC-05 | `apps/agent/src/utils/security/external-content.ts` | `apps/agent/tests/unit/security/external-content-escape.test.ts` | 4554d0b | DONE |  |
| W4-06 | SEC-06 | `apps/api/src/app/cli-skills/runtime.ts` | `apps/api/src/cli-skills-v2.test.ts`, `apps/api/src/cli-skills-testmode-guard.test.ts` | 4554d0b | DONE |  |
| W4-07 | CON-01 | `packages/skills/src/api-skills.ts`, `apps/api/src/routes/app/skills.ts` | `packages/skills/src/api-skill-cache-scope.test.ts`, `packages/skills/src/api-skills.test.ts` | 4554d0b | DONE |  |
| W4-08 | CON-02 | `apps/api/src/routes/app/skills.ts` | `apps/api/src/api-skill-role-guard.test.ts` | 4554d0b | DONE |  |
| W4-09 | CON-04 | `packages/cli-tools/src/service.ts` | `packages/cli-tools/src/channels.test.ts` | 4554d0b | DONE |  |
| W4-10 | CON-05 | `apps/api/src/app/hooks/service.ts` | `apps/api/src/hook-plugin-onfailure.test.ts` | 4554d0b | DONE |  |
| W4-11 | TLS-02 | `apps/api/src/app/turns/tool-policy.ts`, `apps/api/src/app/turns/worker.ts` | `apps/api/src/tool-policy-plan.test.ts` | 4554d0b | DONE |  |
| W4-12 | TLS-03 | `packages/decision-core/src/tool-packs.ts` | `packages/decision-core/src/tool-packs.test.ts` | 4554d0b | DONE |  |
| W4-13 | FU-SEC-01 | `apps/api/src/app/auth/permissions.ts` | `apps/api/src/skills-route-capability.test.ts` | 4554d0b | DONE |  |
| W4-14 | FU-A-02 | `apps/agent/.pi/extensions/users-acl/index.ts` | `apps/agent/tests/unit/users-acl-actor.test.ts` | 4554d0b | DONE |  |
| W4-16 | A9-01 | `apps/api/src/app/cli-skills/manager.ts`, `apps/api/src/routes/app/cli-skills.ts`, `packages/secretary-data/src/store.ts` | `apps/api/src/cli-skills-scope.test.ts`, `apps/api/src/w2-skill-workspace-scope.test.ts` | 4554d0b | DONE |  |

### Волна 5

| Задача | ID | Файлы | Тесты | Коммит(ы) | Статус | Примечание |
|---|---|---|---|---|---|---|
| W5-01 | STR-2 | `packages/secretary-data/src/store.ts` | `packages/secretary-data/src/store-concurrency.test.ts` | 4554d0b | DONE |  |
| W5-02 | STR-3 | `packages/secretary-data/src/store.ts` | `packages/secretary-data/src/store-room-tasks.test.ts` | 4554d0b | DONE |  |
| W5-03 | MEM-1 | `packages/secretary-data/src/memory-port.ts` | `packages/secretary-data/src/memory-port-group-scope.test.ts` | 4554d0b | DONE |  |
| W5-04 | EVR-02 | `packages/observability/src/obs.ts`, `jsonl-sink.ts` | `packages/observability/src/obs-failsafe.test.ts` | 4554d0b | DONE |  |
| W5-05 | EVR-03 | `packages/observability/src/jsonl-sink.ts`, `query.ts`, `index.ts` | `packages/observability/src/obs-retention.test.ts` | 4554d0b | DONE |  |
| W5-06 | EVR-05 | `apps/evolution/src/storage/storageManager.ts`, `repositories.ts` | `apps/evolution/tests/storage-dispatch.test.ts` | 4554d0b | DONE |  |
| W5-07 | EVR-06 | `packages/secretary-data/src/store.ts` | `packages/secretary-data/src/billing-attribution.test.ts` | 4554d0b | DONE |  |
| W5-08 | EVR-07 | `apps/agent/src/runtime/observability/trace-store.ts` | `apps/agent/tests/unit/trace-db-path.test.ts` | 4554d0b | DONE |  |
| W5-09 | EVR-08 | `packages/providers/src/pricing.ts`, `pricing.test.ts` | `apps/api/src/provider-cost-limit.test.ts` | 4554d0b | DONE |  |
| W5-10 | EVR-10 | `apps/api/src/app/index.ts`, `apps/api/src/app/rate-limit.ts`, `usage-ledger.test.ts` | `apps/api/src/usage-ingest-tenant.test.ts` | 4554d0b | DONE |  |
| W5-11 | CFG-02 | `scripts/rotate-master-key.ts`, `.mjs`, `package.json:17` | `apps/api/src/rotate-master-key-script.test.ts` | 4554d0b | DONE |  |
| W5-12 | FU-COF-02 | `packages/secretary-data/src/store.ts` | `packages/secretary-data/src/store-concurrent-open.test.ts` | 4554d0b | DONE |  |

### Волна 6

| Задача | ID | Файлы | Тесты | Коммит(ы) | Статус | Примечание |
|---|---|---|---|---|---|---|
| W6-01 | COF-04 | `apps/api/src/app/turns/worker.ts`, `docs/COFFEE-TIMESHEET.md` | `apps/api/src/coffee-token-priority.test.ts` | 4554d0b | DONE |  |
| W6-02 | COF-05 | `apps/api/src/app/turns/worker.ts` | `apps/api/src/app/turns/coffee-skill-fallback.test.ts` | 4554d0b | DONE |  |
| W6-03 | COF-11 | `apps/api/src/app/turns/worker.ts`, `packages/tool-catalog/src/index.ts`, `docs/COFFEE-TIMESHEET.md` | `apps/api/src/coffee-timesheet-status.test.ts` | 4554d0b | DONE |  |
| W6-04 | RM-01 | `apps/secretary/src/app.ts`, `apps/secretary/src/lib/room-stream.ts` | `apps/secretary/src/lib/room-stream.test.ts` | 4554d0b | DONE |  |
| W6-05 | PWA-01 | `apps/secretary/src/app.ts`, `apps/secretary/src/lib/deep-link.ts` | `apps/secretary/src/lib/deep-link.test.ts` | 4554d0b | DONE |  |
| W6-06 | PWA-02 | `apps/secretary/src/app.ts`, `apps/secretary/src/lib/thread-scroll.ts` | `apps/secretary/src/lib/thread-scroll.test.ts` | 4554d0b | DONE |  |
| W6-07 | BL-01 | `scripts/check-node-modules.mjs`, `package.json`, `.github/workflows/ci.yml` | `scripts/check-node-modules.test.mjs` | 4554d0b | DONE |  |
| W6-08 | BL-05 | `package.json`, `package-lock.json`, `eslint.config.mjs` | `apps/api/src/eslint-config.test.ts` | 4554d0b | DONE |  |
| W6-09 | DOC-01 | `README.md`, `deploy/griha-ai.env.example`, `scripts/doc-check.sh` | `scripts/doc-check.test.sh` | 4554d0b | DONE |  |
| W6-10 | TST-01 | `apps/api/src/trace-db-env.test.ts`, `packages/secretary-data/src/retention.test.ts` | `apps/api/src/trace-db-env.test.ts`, `packages/secretary-data/src/retention.test.ts` | 4554d0b | DONE |  |
| W6-11 | FU-COF-03 | `apps/api/src/app/turns/coffee-secret.ts`, `apps/api/src/app/turns/context-builder.ts` | `apps/api/src/coffee-secret-predicate.test.ts` | 4554d0b | DONE |  |
| W6-12 | FU-A-03 | `apps/secretary/src/lib/html.ts`, `apps/secretary/src/ui/transcript-parts.ts`, `apps/secretary/src/screens/thread.ts` | `apps/secretary/src/ui/transcript-parts.test.ts` | 4554d0b | DONE |  |
| W6-13 | FU-A-04 | `apps/secretary/src/screens/thread.ts` | `apps/secretary/src/screens/thread.test.ts` | 4554d0b | DONE |  |
| W6-14 | FU-A-06 | `apps/secretary/src/pwa/drafts.ts`, `apps/secretary/src/pwa/outbox.ts`, `apps/secretary/src/app.ts` | `apps/secretary/src/pwa/user-scoped-storage.test.ts` | 4554d0b | DONE |  |

### Волна 7

| Задача | ID | Файлы | Тесты | Коммит(ы) | Статус | Примечание |
|---|---|---|---|---|---|---|
| W7-01 | AUTH-04 | `apps/api/src/app/auth/routes.ts`, `packages/secretary-data/src/store.ts` | `apps/api/src/tenants.test.ts` | 4554d0b + 4604614 | DONE |  |
| W7-02 | AUTH-05 | `apps/api/src/routes/app/members.ts` | `apps/api/src/reentry-link.test.ts` | 4554d0b | DONE |  |
| W7-03 | AUTH-06 | `apps/secretary/src/app.ts`, `state.ts`, `events/people.ts` | `apps/secretary/src/lib/login-link.test.ts`, `apps/api/src/security-c.test.ts` | 4554d0b | DONE |  |
| W7-04 | AUTH-07 | `apps/api/src/auth-store.ts` | `apps/api/src/security-hardening.test.ts` | 4554d0b | DONE |  |
| W7-05 | SEC-07 | `packages/secretary-data/src/app-secrets.ts` | `packages/secretary-data/src/app-secrets.test.ts` | 4554d0b | DONE |  |
| W7-06 | SEC-08 | `packages/browser-worker/src/policy.ts` | `packages/browser-worker/src/browser-worker.test.ts` | 4554d0b | DONE |  |
| W7-07 | CON-06 | `apps/api/src/routes/mcp.ts` | `apps/api/src/remote.test.ts` | 4554d0b | DONE |  |
| W7-08 | CON-07 | `apps/api/src/app/connectors/service.ts` | `apps/api/src/connectors.test.ts` | 4554d0b | DONE |  |
| W7-09 | CON-08 | `apps/api/src/app/connectors/service.ts` | `apps/api/src/connectors.test.ts` | 4554d0b | DONE |  |
| W7-10 | CON-09 | `apps/api/src/routes/app/workspaces.ts` | `apps/api/src/w3-features.test.ts` | 4554d0b | DONE |  |
| W7-11 | TLS-04 | `apps/api/src/app/turns/tool-packs.ts` | `apps/api/src/tool-packs.test.ts` | 4554d0b | DONE |  |
| W7-12 | CTX-01 | `apps/api/src/app/turns/context-builder.ts` | `apps/api/src/prompt-capabilities.test.ts` | 4554d0b + 4604614 | DONE |  |
| W7-13 | CTX-02 | `packages/secretary-data/src/store.ts`, `apps/api/src/app/turns/worker.ts` | `apps/api/src/budgets.test.ts` | 4554d0b | DONE |  |
| W7-14 | CTX-03 | `apps/api/src/app/turns/context-builder.ts`, `apps/api/src/app/turns/compaction.ts` | `apps/api/src/token-efficiency.test.ts`, `apps/api/src/economy.test.ts`, `apps/api/src/context-perf.test.ts` | 4554d0b | DONE |  |
| W7-15 | TRN-01 | `apps/api/src/routes/app/chat.ts` | `apps/api/src/sse.test.ts` | 4554d0b | DONE |  |
| W7-16 | TRN-02 | `packages/core/src/turn-orchestrator.ts` | `packages/core/src/core.test.ts` | 4554d0b | DONE |  |
| W7-17 | TRN-03 | `packages/core/src/turn-orchestrator.ts` | `packages/core/src/core.test.ts` | 4554d0b | DONE |  |
| W7-18 | PRV-01 | `apps/api/src/app/providers/service.ts`, `packages/secretary-data/src/store.ts`, `apps/api/src/app/turns/provider-call.ts` | `apps/api/src/usage-ledger.test.ts` | 4554d0b + 4604614 | DONE |  |
| W7-19 | CLI-11 | `apps/api/src/app/cli-skills/manager.ts` | `apps/api/src/cli-skills-v2.test.ts` | 4554d0b | DONE |  |
| W7-20 | CLI-12 | `packages/tool-catalog/src/index.ts`, `apps/api/src/app/turns/worker.ts` | `apps/api/src/cli-skills-v2.test.ts` | 4554d0b | DONE |  |
| W7-21 | CLI-13 | `apps/api/src/app/turns/context-builder.ts` | `apps/api/src/cli-context.test.ts` | 4554d0b | DONE |  |
| W7-22 | CLI-14 | `apps/api/src/app/cli-skills/runtime.ts` | `apps/api/src/cli-skills-v2.test.ts` | 4554d0b + 418bf56 | DONE |  |
| W7-23 | COF-07 | `apps/api/src/app/turns/worker.ts` | `apps/api/src/coffee-sales.test.ts` | 4554d0b + 418bf56 | DONE |  |
| W7-24 | COF-08 | `apps/api/src/app/turns/context-builder.ts` | `apps/api/src/coffee-sales.test.ts` | 4554d0b | DONE |  |
| W7-25 | COF-09 | `packages/secretary-core/src/app-secrets.ts` | `packages/secretary-core/src/app-secrets.test.ts` | 4554d0b | DONE |  |
| W7-26 | COF-10 | `packages/tool-catalog/src/index.ts` | `apps/api/src/coffee-sales.test.ts` | 4554d0b | DONE |  |
| W7-27 | CFG-03 | `packages/config/src/index.ts`, `deploy/griha-ai.env.example` | `packages/config/src/index.test.ts` | 4554d0b | DONE |  |
| W7-28 | CFG-04 | `packages/live-protocol/src/index.ts`, `deploy/griha-ai.env.example` | `packages/live-protocol/src/index.test.ts` | 4554d0b | DONE |  |
| W7-29 | CFG-05 | `apps/agent/src/services/connectors/TokenVault.ts` | `apps/agent/tests/unit/connectors-oauth.test.ts` | 4554d0b | DONE |  |
| W7-30 | EVR-09 | `packages/agent-kernel/src/budget/CostModel.ts` | `apps/api/src/pricing-parity.test.ts` | 4554d0b | DONE |  |
| W7-31 | EVR-11 | `packages/secretary-data/src/store.ts` | `packages/secretary-data/src/new-features.test.ts` | 4554d0b | DONE |  |
| W7-32 | EVR-12 | `packages/observability/src/jsonl-sink.ts` | `packages/observability/src/observability-edge.test.ts` | 4554d0b | DONE |  |
| W7-33 | EVR-13 | `packages/core/src/evolution-sink.ts` | `packages/core/src/core.test.ts` | 4554d0b | DONE |  |
| W7-34 | EVR-14 | `apps/obs-cli/src/cli.ts` | `apps/obs-cli/src/cli.test.ts` | 4554d0b | DONE |  |
| W7-35 | EVR-15 | `apps/evolution/src/api/server.ts` | `apps/evolution/tests/edge.test.ts` | 4554d0b | DONE |  |
| W7-36 | EVR-16 | `apps/evolution/src/query/logQueryService.ts` | `apps/evolution/tests/edge.test.ts` | 4554d0b + 418bf56 | DONE |  |
| W7-37 | BL-04 | `packages/embeddings/`, `package-lock.json` | `apps/api/src/repo-hygiene.test.ts` | 4554d0b | DONE |  |
| W7-38 | BL-06 | `package.json`, `.github/workflows/ci.yml` | `apps/api/src/repo-hygiene.test.ts` | 4554d0b + 418bf56 | DONE |  |
| W7-39 | BL-07 | `apps/api/src/media-notes.test.ts`, `.github/workflows/ci.yml` | `apps/api/src/media-notes.test.ts` | 4554d0b | DONE |  |
| W7-40 | DOC-03 | `docs/OBSERVABILITY.md`, `scripts/doc-check.sh` | `scripts/doc-check.sh` | 4554d0b | DONE |  |
| W7-41 | DOC-04 | `docs/plans/evolution/SELF-AUTHORED-CLI-SKILLS-2.0.md`, `scripts/doc-check.sh` | `scripts/doc-check.sh` | 4554d0b | DONE |  |
| W7-42 | MEM-2 | `packages/secretary-data/src/store.ts` | `packages/secretary-data/src/memory-port.test.ts` | 4554d0b | DONE |  |
| W7-43 | STR-4 | `apps/api/src/app/automations/service.ts` | `apps/api/src/automations-claim.test.ts` | 4554d0b | DONE |  |
| W7-44 | PWA-03 | `apps/secretary/src/app.ts`, `apps/secretary/src/pwa/deep-link.ts` | `apps/secretary/src/pwa/deep-link.test.ts` | 4554d0b | DONE |  |
| W7-45 | PWA-04 | `packages/secretary-core/src/index.ts`, `apps/api/src/app/notifications/dispatcher.ts`, `apps/api/src/app/notifications/approval-push.ts` | `apps/api/src/approval-push.test.ts`, `apps/secretary/src/pwa/pwa-assets.test.ts` | 4554d0b + 418bf56 | DONE |  |
| W7-46 | PWA-05 | `apps/secretary/src/app.ts` | `e2e/invite.spec.ts` | 4554d0b | DONE |  |
| W7-47 | PWA-06 | `apps/secretary/public/sw.js` | `apps/secretary/src/pwa/pwa-assets.test.ts` | 4554d0b + 418bf56 | DONE |  |
| W7-48 | TST-03 | `apps/api/src/app/observability/trace-writer.ts` | `apps/api/src/observability-traces.test.ts` | 4554d0b | DONE |  |
| W7-49 | TST-04 | `packages/observability/src/observability-edge.test.ts` | `packages/observability/src/observability-edge.test.ts` | 4554d0b | DONE |  |
| W7-50 | TST-05 | `.github/workflows/ci.yml`, `scripts/doc-check.sh` | `scripts/doc-check.sh` | 4554d0b | DONE |  |
| W7-51 | TST-06 | `e2e/zz-media-notes.spec.ts`, `e2e/media-notes.spec.ts`, `apps/evolution/src/app/{config,main}.ts` | `apps/evolution/tests/hygiene.test.ts` | 4554d0b + 418bf56 | DONE |  |
| W7-52 | TST-07 | `apps/evolution` | нет теста (D12: задача снята, apps/evolution остаётся на vitest) | 4554d0b | DROPPED (D12) | не выполняется: apps/evolution остаётся на vitest |
| W7-53 | TST-08 | `packages/secretary-data/src/store.ts:9467`, `:9650` | `packages/secretary-data/src/new-features.test.ts`, `apps/api/src/token-efficiency.test.ts` | 4554d0b | DONE |  |
| W7-54 | FU-SEC-02 | `packages/secretary-data/src/store.ts` | `packages/secretary-data/src/new-features.test.ts` | 4554d0b | DONE |  |
| W7-55 | A9-02 | `apps/api/src/app/cli-skills/manager.ts`, `apps/api/src/routes/app/cli-skills.ts` | `apps/api/src/cli-skills-routes.test.ts` | 4554d0b + 4604614 | DONE |  |
| W7-56 | A9-04 | `deploy/update-safe.sh` | `deploy/test-update-safe.sh` | 4554d0b | DONE |  |
| W7-57 | FU-A-05 | `apps/secretary/src/screens/thread.ts`, `apps/secretary/src/app.ts` | `apps/secretary/src/screens/thread.test.ts` | 4554d0b | DONE |  |

## Правило ведения журнала
Колонка «Тесты» обязательна: для каждой задачи указывается `файл::имя теста` (или путь к тест-файлу), либо явное «нет теста (причина)». Строки с прочерком `—` в колонке «Тесты» запрещены (проверяется `apps/api/src/wave-log.test.ts`).
