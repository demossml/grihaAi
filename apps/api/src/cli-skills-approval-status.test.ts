import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { AppSecretVault, openSecretaryStore, type User } from "@griha/secretary-data";
import { CliSkillManager } from "./app/cli-skills/manager.js";
import { createCliSkillRoutes } from "./routes/app/cli-skills.js";

const operations = [
  {
    id: "get_items",
    method: "GET" as const,
    path: "/items",
    input_schema: { type: "object", properties: {} },
    output_schema: { type: "object", properties: { items: { type: "array" } }, required: ["items"] },
  },
  {
    id: "create_item",
    method: "POST" as const,
    path: "/items",
    input_schema: { type: "object", properties: { idempotency_key: { type: "string" } }, required: ["idempotency_key"] },
    output_schema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
  },
];

describe("V4-33 / D20 approval-required returns HTTP 409", () => {
  it("returns 409 for a member activating a write skill without approval", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griha-v433-"));
    const prevHome = process.env.GRISH_AI_HOME;
    const prevMode = process.env.GRIHA_SKILL_SANDBOX;
    const prevHost = process.env.GRIHA_SANDBOX_ALLOW_HOST;
    process.env.GRISH_AI_HOME = dir;
    process.env.GRIHA_SKILL_SANDBOX = "shadow";
    process.env.GRIHA_SANDBOX_ALLOW_HOST = "1";
    const store = openSecretaryStore(path.join(dir, "secretary.sqlite"));
    try {
      const owner = store.ensureOwner("777004601", "Owner");
      const member = store.createUser({ tenantId: owner.tenantId, telegramId: "777004602", displayName: "Member", role: "member" });
      const vault = new AppSecretVault(store, Buffer.alloc(32, 61));
      vault.save({ tenantId: owner.tenantId, userId: owner.id, name: "STATUS_KEY", value: "test-secret", host: "api.example.com" });
      const manager = new CliSkillManager(store, vault, { root: path.join(dir, "cli-skills"), testMode: true, testBaseUrl: "http://127.0.0.1:9" });
      const created = manager.create({
        tenantId: owner.tenantId,
        userId: owner.id,
        name: "status-gate",
        baseUrl: "https://api.example.com",
        secretRef: "secret:STATUS_KEY",
        operations,
      });
      assert.equal(created.ok, true, JSON.stringify(created));
      assert.equal((await manager.test(owner.tenantId, owner.id, "status-gate")).ok, true);
      let current: User = member;
      const app = new Hono();
      app.use("*", async (c, next) => {
        c.set("appUser", current);
        await next();
      });
      app.route("/api/app/skills/cli-skills", createCliSkillRoutes(store, { manager }));
      const denied = await app.request("/api/app/skills/cli-skills/status-gate/activate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      assert.equal(denied.status, 409);
      const body = (await denied.json()) as { ok?: boolean; error?: string };
      assert.equal(body.ok, false);
      assert.equal(body.error, "approval-required");
      current = owner;
      const allowed = await app.request("/api/app/skills/cli-skills/status-gate/activate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      assert.equal(allowed.status, 200);
      const paused = await app.request("/api/app/skills/cli-skills/status-gate/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ operation: "create_item", params: { idempotency_key: "f03-paused" } }),
      });
      assert.equal(paused.status, 200, "F-03: paused write execution keeps HTTP 200");
      const pausedBody = (await paused.json()) as { ok?: boolean; status?: string; error?: string };
      assert.equal(pausedBody.ok, false);
      assert.equal(pausedBody.status, "paused");
      assert.equal(pausedBody.error, "approval-required");
    } finally {
      store.close();
      if (prevHome === undefined) delete process.env.GRISH_AI_HOME;
      else process.env.GRISH_AI_HOME = prevHome;
      if (prevMode === undefined) delete process.env.GRIHA_SKILL_SANDBOX;
      else process.env.GRIHA_SKILL_SANDBOX = prevMode;
      if (prevHost === undefined) delete process.env.GRIHA_SANDBOX_ALLOW_HOST;
      else process.env.GRIHA_SANDBOX_ALLOW_HOST = prevHost;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
