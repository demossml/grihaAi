# SLO Agent Kernel

**Дата:** 2026-12-26 · **Базовый commit:** `81d8e741c56f977d410518214562f85d99be1c92`

## Цели

| Область | Метрика | Цель / гейт |
|---|---|---|
| Fast path | p95 latency | не хуже baseline более чем на 10% |
| Fast path | input/output tokens | не хуже baseline более чем на 10% |
| Fast path | model calls | ≤ 1 |
| Tool visibility | tools в prompt | ≤ 8 (fast), ≤ 24 (standard/deep) |
| Side effects | duplicate committed effects | 0 на сценарий/chaos |
| Approval | consume после смены args | 0 успешных |
| Run recovery | stuck `running` после lease expiry | 0 |
| Security | tenant/scope escape | 0 |
| Parity | PWA/Telegram canonical tool set | 100% совпадение |
| Artifacts | unbounded tool output в prompt | 0 |
| Cost | hard cap нарушен | 0 |
| Quality | golden eval pass rate | не ниже baseline |

## Baseline и отчётность

- `npx tsx scripts/agent-baseline.ts --out evals/agent-baseline.json` фиксирует 20 сценариев (latency, tokens, tools, approvals, side effects, quality).
- `npx tsx scripts/agent-chaos.ts` и `npx tsx scripts/chaos-runner.ts` проверяют crash/lease/duplicate effects.
- Гейт сравнения: `npx tsx scripts/agent-baseline.ts --baseline evals/agent-baseline.json --out /tmp/agent-current.json`.
- Любое превышение p95/tokens >10%, падение quality/security/parity или duplicate effect блокирует merge.
