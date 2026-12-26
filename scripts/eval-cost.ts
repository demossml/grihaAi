/**
 * PR-12 eval: cost estimation, model routing, budget caps and cache usage.
 */
import assert from "node:assert/strict";
import { BudgetService, CostModel, ModelRouter, hardCapDecision, type ActorContext } from "@griha/agent-kernel";

const NOW = new Date("2026-12-26T12:00:00.000Z");
const actor: ActorContext = { tenantId: "t1", userId: "u1", channel: "pwa", role: "owner", scopes: ["*"], timezone: "Europe/Moscow", traceId: "eval-cost" };

async function main(): Promise<void> {
  const router = new ModelRouter({ fastConfidenceThreshold: 0.7 });
  const fast = router.route({ text: "привет" });
  const deep = router.route({ text: "проанализируй и спланируй стратегию на несколько шагов" });
  assert.equal(fast.lane, "fast");
  assert.equal(fast.plannerRequired, false);
  assert.equal(fast.tier, "fast");
  assert.equal(deep.lane, "deep");
  assert.equal(deep.tier, "reasoning");
  const cost = new CostModel();
  const cheap = cost.estimate("griha-fast", 2_000, 500, 1_000);
  const strong = cost.estimate("griha-reasoning", 2_000, 500, 1_000);
  assert.ok(cheap.costUsd < strong.costUsd);
  assert.equal(cheap.estimated, false);
  assert.equal(hardCapDecision({ ...cheap, costUsd: 0.01 }, 0.02).ok, true);
  assert.equal(hardCapDecision(cost.estimate("unknown-model", 100_000, 50_000), 0.01).ok, false);

  const budgets = new BudgetService({ now: () => NOW, limits: { maxUnitsPerRun: 10, maxCostUsdPerRun: 0.05, maxUnitsPerDay: 20, maxCostUsdPerDay: 0.1 } });
  const first = await budgets.reserve({ runId: "r1", tenantId: actor.tenantId, userId: actor.userId, units: 8, amountUsd: 0.02 });
  assert.equal(first.allowed, true);
  const overRun = await budgets.reserve({ runId: "r1", tenantId: actor.tenantId, userId: actor.userId, units: 5, amountUsd: 0.01 });
  assert.equal(overRun.allowed, false);
  const secondRun = await budgets.reserve({ runId: "r2", tenantId: actor.tenantId, userId: actor.userId, units: 8, amountUsd: 0.02 });
  assert.equal(secondRun.allowed, true);
  const overDay = await budgets.reserve({ runId: "r3", tenantId: actor.tenantId, userId: actor.userId, units: 8, amountUsd: 0.02 });
  assert.equal(overDay.allowed, false);
  console.log(JSON.stringify({ ok: true, eval: "cost", checks: { fastLane: fast.lane, deepLane: deep.lane, cheap: cheap.costUsd, strong: strong.costUsd, overRun: !overRun.allowed, overDay: !overDay.allowed } }));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
