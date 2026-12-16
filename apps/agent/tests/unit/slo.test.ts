import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { evaluateSlo, percentile } from "../../src/runtime/observability/slo.js";

describe("SLO evaluator", () => {
  it("computes percentiles and reports violations", () => {
    assert.equal(percentile([100, 200, 300, 400], 95), 400);
    const ok = evaluateSlo({
      turnLatencyMs: [1000, 2000, 3000],
      failures: 0,
      totalTurns: 10,
      queueLagMs: [100, 200],
      effectRetries: 1,
      deadLetters: 0,
      wsReconnects: 0,
    });
    assert.equal(ok.ok, true);
    const bad = evaluateSlo({
      turnLatencyMs: [50_000],
      failures: 3,
      totalTurns: 10,
      queueLagMs: [10_000],
      effectRetries: 5,
      deadLetters: 2,
      wsReconnects: 1,
    });
    assert.equal(bad.ok, false);
    assert.equal(bad.violations.length, 4);
  });
});
