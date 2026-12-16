import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { QuotaStore } from "../../src/runtime/providers/quota-store.js";
import { loadModelManifest } from "../../src/runtime/model/manifest.js";
import { resolveContextWindow } from "../../src/runtime/model/context-window.js";
import { classifyError } from "../../src/runtime/model/fallback-chain.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tempFile(name: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "quota-"));
  dirs.push(dir);
  return path.join(dir, name);
}

describe("provider quota and manifest", () => {
  it("persists usage and quota state across reopen", () => {
    const file = tempFile("providers.sqlite");
    const now = () => new Date("2026-01-01T00:00:00Z");
    const store = new QuotaStore({ filePath: file, now });
    store.recordUsage({ providerId: "deepseek", model: "m", inputTokens: 10, outputTokens: 5 });
    store.recordUsage({ providerId: "deepseek", model: "m", inputTokens: 2, outputTokens: 1 });
    store.setQuota({
      providerId: "deepseek",
      remaining: 10,
      limit: 100,
      resetAt: "2026-01-02T00:00:00Z",
      cooldownUntil: "2026-01-01T01:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
    });
    store.close();

    const reopened = new QuotaStore({ filePath: file, now });
    const report = reopened.report();
    assert.equal(report.length, 1);
    assert.equal(report[0].calls, 2);
    assert.equal(report[0].inputTokens, 12);
    assert.equal(report[0].outputTokens, 6);
    assert.equal(reopened.isCoolingDown("deepseek"), true);
    assert.equal(reopened.getQuota("deepseek")?.remaining, 10);
    reopened.close();
  });

  it("bundled manifest resolves context windows offline and classifies quota errors", () => {
    const manifest = loadModelManifest();
    assert.ok(manifest.models.length >= 3);
    const window = resolveContextWindow({
      provider: "deepseek",
      model: "deepseek-v4-pro",
    } as never);
    assert.equal(window, 128000);
    assert.equal(classifyError({ status: 429 }), "rate-limit");
    assert.equal(classifyError(new Error("insufficient_quota")), "rate-limit");
    assert.equal(classifyError(new Error("401 invalid api key")), "auth");
  });
});
