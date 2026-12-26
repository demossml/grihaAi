# ADR-003: Durable RunGraph, EffectLedger и ApprovalService

**Статус:** принято (2026-12-26) · **Контекст:** долгие задачи, workflows, subagents, approvals и side effects должны переживать crash/deploy.

## Решение

1. `RunGraph` описывает узлы (`model`, `tool`, `subagent`, `approval`, `wait`, `condition`, `artifact`, `verify`, `compensate`), рёбра, retry policy и бюджеты. Граф валидируется до старта (DAG, зависимости, известные узлы).
2. `RunExecutor` исполняет готовые узлы, пишет состояние узлов в `run_graph_runs`/`run_graph_nodes` (`secretary.sqlite`), захватывает run через SQLite lease (`lease_owner`, `lease_until`) и поддерживает `waiting` для approval/wait без удержания worker.
3. `RunRecovery` возвращает истёкшие lease в очередь, сбрасывает `running` узлы в `pending` и отправляет run в `dead_letter` после исчерпания попыток.
4. `EffectLedger` (`run_effects`) захватывает `(tenant_id, idempotency_key)` атомарно до side effect. Повторный вызов получает `replay`, `in_progress`, `manual_review` или `conflict`; blind retry запрещён для financial/communication side effects.
5. `ApprovalService` (`run_approvals`) привязан к `plan_hash`, `action_hash`, actor и сроку; approve/consume одноразовый, изменение args меняет hash и требует нового approval.
6. `BudgetService` расширяет существующую `budget_reservations` (`run_id`, `amount_usd`, `status`, `reservation_id`), а не создаёт второй ledger.

## Последствия

- Падение процесса между claim и commit не приводит к повторному внешнему effect: повторный worker видит эффект и применяет recovery policy.
- Rollback — переключение feature flag; новые таблицы backward-compatible.
- Проверка: `scripts/eval-run-graph.ts`, `scripts/agent-chaos.ts`, `packages/agent-kernel/src/kernel.test.ts`.
