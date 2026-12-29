import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AppSecretVault, openSecretaryStore } from "@griha/secretary-data";
import { actionHash } from "@griha/secretary-core";
import { CliSkillManager } from "./app/cli-skills/manager.js";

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

describe("V4-14 activation role check with approvalId", () => {
  it("member cannot activate a write skill even with a valid approvalId", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griha-v414-"));
    const prevHome = process.env.GRISH_AI_HOME;
    const prevMode = process.env.GRIHA_SKILL_SANDBOX;
    const prevHost = process.env.GRIHA_SANDBOX_ALLOW_HOST;
    process.env.GRISH_AI_HOME = dir;
    process.env.GRIHA_SKILL_SANDBOX = "shadow";
    process.env.GRIHA_SANDBOX_ALLOW_HOST = "1";
    const store = openSecretaryStore(path.join(dir, "secretary.sqlite"));
    try {
      const owner = store.ensureOwner("777004001", "Owner");
      const member = store.createUser({ tenantId: owner.tenantId, telegramId: "777004002", displayName: "Member", role: "member" });
      const vault = new AppSecretVault(store, Buffer.alloc(32, 14));
      vault.save({ tenantId: owner.tenantId, userId: owner.id, name: "ROLE_KEY", value: "test-secret", host: "api.example.com" });
      const manager = new CliSkillManager(store, vault, { root: path.join(dir, "cli-skills"), testMode: true, testBaseUrl: "http://127.0.0.1:9" });
      const created = manager.create({
        tenantId: owner.tenantId,
        userId: owner.id,
        name: "role-gate",
        baseUrl: "https://api.example.com",
        secretRef: "secret:ROLE_KEY",
        operations,
      });
      assert.equal(created.ok, true, JSON.stringify(created));
      const version = String(created.version);
      const tested = await manager.test(owner.tenantId, owner.id, "role-gate");
      assert.equal(tested.ok, true, JSON.stringify(tested));

      const plain = manager.activate(owner.tenantId, member.id, "role-gate", version, { userRole: "member" });
      assert.equal(plain.ok, false);
      assert.equal(plain.error, "approval-required");

      const approval = store.createApproval({
        tenantId: owner.tenantId,
        userId: member.id,
        toolName: "skill_activate",
        actionHash: actionHash({ scope: "skill_route", tool: "skill_activate", payload: { skillName: "role-gate", version } }),
        risk: "high",
        expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
      });
      store.decideApproval(approval.id, owner.tenantId, member.id, "approve", undefined, owner.id);
      const denied = manager.activate(owner.tenantId, member.id, "role-gate", version, { userRole: "member", approvalId: approval.id });
      assert.equal(denied.ok, false, JSON.stringify(denied));
      assert.equal(denied.error, "forbidden");
      assert.equal(store.getApproval(approval.id)?.status, "approved", "denied activation must not consume the approval");

      const adminActivated = manager.activate(owner.tenantId, owner.id, "role-gate", version, { userRole: "owner" });
      assert.equal(adminActivated.ok, true, JSON.stringify(adminActivated));
      assert.equal(store.getApproval(approval.id)?.status, "approved");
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
