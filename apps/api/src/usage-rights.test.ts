import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime } from "./app/index.js";

const OWNER_TG = "777000111";

interface MemberRow {
  id: string;
  role: string;
  effectiveCapabilities: string[];
  dailyTokenBudget: number;
  usageToday: { totalTokens: number; costUsd: number; calls: number };
  usageMonth: { totalTokens: number; costUsd: number; calls: number };
}

describe("usage and rights visibility (R-32)", () => {
  it("lets an employee read their own usage, shows the owner per-member usage, and honours capability overrides", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-usage-rights-"));
    process.env.GRISH_AI_HOME = home;
    const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    try {
      const runtime = createSecretaryRuntime({ store, config: { enabled: true, devMode: true, ownerTelegramId: OWNER_TG, masterKey: Buffer.alloc(32, 71), voiceDir: path.join(home, "voice") } });
      const app = new Hono().route("/api/app", runtime.routes);
      const login = await app.request("/api/app/auth/dev-login", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      const ownerCookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
      const owner = store.getUserByTelegramId(OWNER_TG)!;
      const employee = store.createUser({ tenantId: owner.tenantId, telegramId: "777000333", displayName: "Emp", role: "employee" });
      const empSession = store.createSession(employee.id);
      const empCookie = `griha_app_session=${empSession.token}`;

      // Employee sees own /usage (capability usage.read) but not other people's data.
      store.recordUsage({ tenantId: owner.tenantId, userId: employee.id, inputTokens: 100, outputTokens: 50, costUsd: 0.001 });
      store.recordUsage({ tenantId: owner.tenantId, userId: owner.id, inputTokens: 400, outputTokens: 100, costUsd: 0.002 });
      const empUsageRes = await app.request("/api/app/usage", { headers: { Cookie: empCookie } });
      assert.equal(empUsageRes.status, 200);
      const empUsage = (await empUsageRes.json()) as { usage: { today: { totalTokens: number; costUsd: number } }; dailyTokenBudget: number };
      assert.equal(empUsage.usage.today.totalTokens, 150, "employee sees only their own usage");
      assert.equal(empUsage.dailyTokenBudget, 20_000);

      // Employee cannot list members / see aggregated usage.
      const empMembers = await app.request("/api/app/members", { headers: { Cookie: empCookie } });
      assert.equal(empMembers.status, 403);

      // Owner sees aggregated usage per member.
      const ownerMembers = await app.request("/api/app/members", { headers: { Cookie: ownerCookie } });
      assert.equal(ownerMembers.status, 200);
      const members = ((await ownerMembers.json()) as { members: MemberRow[] }).members;
      const empRow = members.find((m) => m.id === employee.id)!;
      assert.equal(empRow.usageToday.totalTokens, 150);
      assert.equal(empRow.usageMonth.totalTokens, 150);
      assert.ok(empRow.effectiveCapabilities.includes("usage.read"));
      assert.equal(empRow.dailyTokenBudget, 20_000);

      // Owner sets a budget for the employee; it is visible in the list.
      const patch = await app.request(`/api/app/members/${employee.id}`, {
        method: "PATCH",
        headers: { Cookie: ownerCookie, "Content-Type": "application/json" },
        body: JSON.stringify({ dailyTokenBudget: 12345 }),
      });
      assert.equal(patch.status, 200);
      const after = ((await (await app.request("/api/app/members", { headers: { Cookie: ownerCookie } })).json()) as { members: MemberRow[] }).members;
      assert.equal(after.find((m) => m.id === employee.id)?.dailyTokenBudget, 12345);

      // Capability overrides change /me effective capabilities: allow adds, deny removes.
      store.replaceCapabilityOverrides(employee.id, [
        { capability: "providers.read", effect: "allow" },
        { capability: "chat", effect: "deny" },
      ]);
      const me = await app.request("/api/app/me", { headers: { Cookie: empCookie } });
      const meBody = (await me.json()) as { capabilities: string[] };
      assert.ok(meBody.capabilities.includes("providers.read"), "allow override is applied");
      assert.equal(meBody.capabilities.includes("chat"), false, "deny override removes a role capability");
      assert.ok(meBody.capabilities.includes("usage.read"));
    } finally {
      store.close();
      delete process.env.GRISH_AI_HOME;
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
