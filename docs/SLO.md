# Service Level Objectives (Griha 3.0)

Targets evaluated by `apps/agent/src/runtime/observability/slo.ts`:

| Metric | Target | Source |
|---|---|---|
| p95 turn latency | ≤ 15s | turn.start/turn.end events |
| Turn failure rate | ≤ 5% | turn.end ok=false |
| p95 queue lag | ≤ 5s | enqueue → start timestamps |
| Dead-letter effects | 0 | outbox status=failed after max attempts |
| Effect retries | tracked | outbox attempts |
| WS/SSE reconnects | tracked | stream reconnect events |

`evaluateSlo(observation, targets)` returns `{ ok, metrics, violations }`.

## Operational gates

1. `npm run typecheck && npm run lint && npm run build`
2. Agent tests with flags ON: `GRIHA_ORCHESTRATION=1 GRIHA_LEARNING_PIPELINE=1 GRIHA_PROVIDER_ADAPTER=1`
3. API tests (`apps/api`) and golden eval (`npm run eval -w @griha/agent`)
4. Load smoke: `LOAD_TURNS=200 npm run load-test -w @griha/agent`
5. Staging canary: one client → verify no dead letters, no queue growth, update trial healthy.

## Chaos checklist

- SIGKILL during provider turn: turn ends `failed/interrupted`; no duplicate Telegram reply; queued turns restored from `turn-queue.sqlite`.
- Worker crash mid-effect: expired lease is reclaimed; `recover()` retires interrupted running effects.
- Duplicate Telegram update: update gate + command idempotency return stored receipt.
- Update trial failure: snapshot restored, new SQLite files removed, code reset to `previousSha`, old process restarted.
- Provider 429/5xx: quota/cooldown persisted; fallback only for transient/usage_limit; auth/context-overflow stops.
- Revoked/mutated approval: `consumeAction` rejects; replay rejected.
