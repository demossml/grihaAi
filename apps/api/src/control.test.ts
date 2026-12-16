import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createApp } from "./index.js";
import type { ControlPlaneProvider } from "./types.js";

const KEY = "test-admin-key";

function provider(overrides: Partial<ControlPlaneProvider> = {}): ControlPlaneProvider {
  return {
    getControlStatus: async () => ({ environment: "test" }),
    listTurns: async () => [{ id: "t1", sessionKey: "tg:1", status: "completed", createdAt: "a", updatedAt: "b" }],
    listLearningProposals: async () => [
      { id: "p1", title: "proposal", status: "pending", createdAt: "a" },
    ],
    decideLearningProposal: async () => ({ ok: true }),
    listApprovals: async () => [],
    listBackups: async () => [{ name: "pre-update-abc" }],
    ...overrides,
  };
}

describe("control plane API", () => {
  it("requires an API key for /api routes", async () => {
    const res = await createApp({ apiKey: KEY, controlProvider: provider() }).request("/api/status");
    assert.equal(res.status, 401);
  });

  it("serves status, turns, proposals, approvals and backups", async () => {
    const app = createApp({ apiKey: KEY, controlProvider: provider() });
    const headers = { "X-API-Key": KEY };
    for (const path of ["/api/status", "/api/turns", "/api/learning/proposals", "/api/approvals", "/api/backups"]) {
      const res = await app.request(path, { headers });
      assert.equal(res.status, 200, path);
    }
    const turns = (await (await app.request("/api/turns", { headers })).json()) as {
      turns: Array<{ id: string }>;
    };
    assert.equal(turns.turns[0].id, "t1");
  });

  it("validates proposal action and maps missing proposal to 404", async () => {
    const app = createApp({
      apiKey: KEY,
      controlProvider: provider({
        decideLearningProposal: async (id) =>
          id === "missing" ? { ok: false, error: "not found" } : { ok: true },
      }),
    });
    const headers = { "X-API-Key": KEY, "Content-Type": "application/json" };
    const bad = await app.request("/api/learning/proposals/p1/nope", { method: "POST", headers });
    assert.equal(bad.status, 400);
    const missing = await app.request("/api/learning/proposals/missing/approve", {
      method: "POST",
      headers,
    });
    assert.equal(missing.status, 404);
    const ok = await app.request("/api/learning/proposals/p1/approve", { method: "POST", headers });
    assert.equal(ok.status, 200);
  });
});
