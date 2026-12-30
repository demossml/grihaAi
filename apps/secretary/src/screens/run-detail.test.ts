import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { runDetailScreenHtml } from "./run-detail.js";

function baseDetail(extra: Record<string, unknown> = {}): never {
  return {
    runId: "run_1",
    tenantId: "t1",
    userId: "u1",
    planId: "plan_1",
    status: "succeeded",
    attempt: 1,
    maxAttempts: 2,
    state: {},
    createdAt: "2026-12-30T00:00:00.000Z",
    updatedAt: "2026-12-30T00:01:00.000Z",
    nodes: [],
    effects: [],
    ...extra,
  } as never;
}

describe("G5-26 run detail usage and files", () => {
  it("renders usage table", () => {
    const html = runDetailScreenHtml({
      detail: baseDetail({ usage: { calls: 2, inputTokens: 150, outputTokens: 40, cacheHitTokens: 50, cacheHitRate: 0.3333, totalCostUsd: 0.0123, avgLatencyMs: 123.4 } }),
      loading: false,
    });
    assert.match(html, /Использование/);
    assert.match(html, /150/);
    assert.match(html, /40/);
    assert.match(html, /33\.3%/);
    assert.match(html, /\$0\.0123/);
    assert.match(html, /123 мс/);
  });

  it("renders files list", () => {
    const html = runDetailScreenHtml({
      detail: baseDetail({ filesTouched: [{ path: "src/app.ts", ops: ["read", "write"] }, { path: "README.md", ops: ["read"] }] }),
      loading: false,
    });
    assert.match(html, /src\/app\.ts/);
    assert.match(html, /read, write/);
    assert.match(html, /README\.md/);
  });

  it("renders empty states", () => {
    const html = runDetailScreenHtml({ detail: baseDetail(), loading: false });
    assert.match(html, /Нет данных об использовании/);
    assert.match(html, /Файлы не затронуты/);
  });
});
