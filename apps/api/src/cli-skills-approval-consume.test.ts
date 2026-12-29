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

describe("V4-32 approval is consumed only after package checks", () => {
  it("keeps the approval usable when activation fails package validation", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griha-v432-"));
    const prevHome = process.env.GRISH_AI_HOME;
    const prevMode = process.env.GRIHA_SKILL_SANDBOX;
    const prevHost = process.env.GRIHA_SANDBOX_ALLOW_HOST;
    process.env.GRISH_AI_HOME = dir;
    process.env.GRIHA_SKILL_SANDBOX = "shadow";
    process.env.GRIHA_SANDBOX_ALLOW_HOST = "1";
    const store = openSecretaryStore(path.join(dir, "secretary.sqlite"));
    try {
      const owner = store.ensureOwner("777004101", "Owner");
      const vault = new AppSecretVault(store, Buffer.alloc(32, 15));
      vault.save({ tenantId: owner.tenantId, userId: owner.id, name: "CONSUME_KEY", value: "test-secret", host: "api.example.com" });
      const manager = new CliSkillManager(store, vault, { root: path.join(dir, "cli-skills"), testMode: true, testBaseUrl: "http://127.0.0.1:9" });
      const created = manager.create({
        tenantId: owner.tenantId,
        userId: owner.id,
        name: "consume-gate",
        baseUrl: "https://api.example.com",
        secretRef: "secret:CONSUME_KEY",
        operations,
      });
      assert.equal(created.ok, true, JSON.stringify(created));
      const version = String(created.version);
      assert.equal((await manager.test(owner.tenantId, owner.id, "consume-gate")).ok, true);
      const approval = store.createApproval({
        tenantId: owner.tenantId,
        userId: owner.id,
        toolName: "skill_activate",
        actionHash: actionHash({ scope: "skill_route", tool: "skill_activate", payload: { skillName: "consume-gate", version } }),
        risk: "high",
        expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
      });
      store.decideApproval(approval.id, owner.tenantId, owner.id, "approve", undefined, owner.id);

      const row = store.getCliSkillVersion(owner.tenantId, "consume-gate", version);
      assert.ok(row?.entrypoint);
      fs.rmSync(String(row.entrypoint), { force: true });
      const failed = manager.activate(owner.tenantId, owner.id, "consume-gate", version, { userRole: "owner", approvalId: approval.id });
      assert.equal(failed.ok, false);
      assert.equal(failed.error, "validation-error");
      assert.equal(store.getApproval(approval.id)?.status, "approved", "failed validation must not burn the approval");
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
