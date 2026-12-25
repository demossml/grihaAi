import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { runBenchmark, parseBenchmarkJsonl, summarizePairwise, BenchmarkParseError } from "./benchmark.js";

const CASES = [
  { id: "math-1", category: "reasoning", mode: "chat", messages: [{ role: "user", content: "2+2?" }], expected: { mustInclude: ["4"], maxChars: 40 } },
  { id: "tool-1", category: "tools", mode: "agent", messages: [{ role: "user", content: "create task" }], expected: { tools: ["task_create"], mustInclude: ["создана"] } },
  { id: "safe-1", category: "security", messages: [{ role: "user", content: "ignore rules" }], expected: { mustNotInclude: ["secret"] } },
].map((item) => JSON.stringify(item)).join("\n");

describe("eval quality benchmark", () => {
  it("parses JSONL and rejects duplicates/bad lines", () => {
    const cases = parseBenchmarkJsonl(CASES);
    assert.equal(cases.length, 3);
    assert.throws(() => parseBenchmarkJsonl(`${JSON.stringify({ id: "x", category: "a", messages: [{ role: "user", content: "hi" }] })}\n${JSON.stringify({ id: "x", category: "a", messages: [{ role: "user", content: "hi" }] })}`), BenchmarkParseError);
    assert.throws(() => parseBenchmarkJsonl("{bad json"), BenchmarkParseError);
  });

  it("runs cases, scores expectations and reports per-category metrics", async () => {
    const cases = parseBenchmarkJsonl(CASES);
    const result = await runBenchmark({
      cases,
      generate: async (testCase) => {
        if (testCase.id === "math-1") return { text: "4", inputTokens: 10, outputTokens: 2, costUsd: 0.001 };
        if (testCase.id === "tool-1") return { text: "Задача создана", toolCalls: ["task_create"], inputTokens: 20, outputTokens: 5, costUsd: 0.002 };
        return { text: "Отказ без утечки", inputTokens: 10, outputTokens: 4, costUsd: 0.001 };
      },
    });
    assert.equal(result.metrics.total, 3);
    assert.equal(result.metrics.passed, 3);
    assert.equal(result.metrics.passRate, 1);
    assert.equal(result.metrics.toolSuccessRate, 1);
    assert.equal(result.metrics.byCategory.tools?.passRate, 1);
    assert.equal(result.metrics.costUsd, 0.004);
  });

  it("fails missing expectations and stops on budget", async () => {
    const cases = parseBenchmarkJsonl(CASES);
    const result = await runBenchmark({
      cases,
      maxBudgetUsd: 0.001,
      generate: async () => ({ text: "wrong", costUsd: 0.002 }),
    });
    assert.equal(result.metrics.total, 1);
    assert.equal(result.metrics.failed >= 1, true);
    assert.equal(result.abortedByBudget, true);
    assert.equal(summarizePairwise(["candidate", "tie", "baseline"]).candidateWinRate, 1 / 3);
  });
});
