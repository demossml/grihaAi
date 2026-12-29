import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openSecretaryStore, AppSecretVault } from "@griha/secretary-data";
import { CliSkillManager } from "./app/cli-skills/manager.js";

function makeManager(home: string) {
  const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
  const vault = new AppSecretVault(store, Buffer.alloc(32, 39));
  const owner = store.ensureOwner("777002005", "Draft Owner");
  vault.save({ tenantId: owner.tenantId, userId: owner.id, name: "W2_KEY", value: "test-secret", host: "api.example.com" });
  const manager = new CliSkillManager(store, vault, { root: path.join(home, "cli-skills"), artifactsRoot: path.join(home, "artifacts", "skills"), testMode: true, testBaseUrl: "http://127.0.0.1:9" });
  return { store, manager, owner };
}

function createDraft(manager: CliSkillManager, owner: { tenantId: string; id: string }, version?: string) {
  return manager.create({
    tenantId: owner.tenantId,
    userId: owner.id,
    name: "draft-api",
    displayName: "Draft API",
    baseUrl: "https://api.example.com",
    secretRef: "secret:W2_KEY",
    ...(version ? { version } : {}),
    operations: [
      {
        id: "get_items",
        method: "GET",
        path: "/items",
        input_schema: { type: "object", properties: {} },
        output_schema: { type: "object", properties: { items: { type: "array" } }, required: ["items"] },
      },
    ],
  });
}

describe("W2-09 CLI-09: drafts are visible before activation", () => {
  it("shows and lists a freshly created draft skill before activation", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-w2-cli09-"));
    const prevHome = process.env.GRISH_AI_HOME;
    process.env.GRISH_AI_HOME = home;
    const { store, manager, owner } = makeManager(home);
    try {
      const created = createDraft(manager, owner);
      assert.equal(created.ok, true, JSON.stringify(created));
      const listed = manager.list(owner.tenantId, { userId: owner.id }) as { ok: boolean; skills: Array<{ skill_name: string; status: string }> };
      assert.equal(listed.ok, true);
      assert.equal(listed.skills.length, 1);
      assert.equal(listed.skills[0]!.skill_name, "draft-api");
      assert.equal(listed.skills[0]!.status, "draft");
      const shown = manager.show(owner.tenantId, "draft-api");
      assert.equal(shown.ok, true, JSON.stringify(shown));
      assert.equal((shown.skill as { status: string }).status, "draft");
    } finally {
      store.close();
      if (prevHome === undefined) delete process.env.GRISH_AI_HOME;
      else process.env.GRISH_AI_HOME = prevHome;
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it("prefers the active version over a newer draft in list", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-w2-cli09b-"));
    const prevHome = process.env.GRISH_AI_HOME;
    const prevSandbox = process.env.GRIHA_SKILL_SANDBOX;
    const prevAllowHost = process.env.GRIHA_SANDBOX_ALLOW_HOST;
    process.env.GRISH_AI_HOME = home;
    process.env.GRIHA_SKILL_SANDBOX = "shadow";
    process.env.GRIHA_SANDBOX_ALLOW_HOST = "1";
    const { store, manager, owner } = makeManager(home);
    try {
      assert.equal(createDraft(manager, owner, "1.0.0").ok, true);
      assert.equal((await manager.test(owner.tenantId, owner.id, "draft-api", "1.0.0")).ok, true);
      assert.equal(manager.activate(owner.tenantId, owner.id, "draft-api", "1.0.0", { userRole: owner.role }).ok, true);
      assert.equal(createDraft(manager, owner, "1.0.1").ok, true);
      const listed = manager.list(owner.tenantId, { userId: owner.id }) as { skills: Array<{ skill_name: string; version: string; status: string }> };
      assert.equal(listed.skills.length, 1);
      assert.equal(listed.skills[0]!.version, "1.0.0");
      assert.equal(listed.skills[0]!.status, "active");
      const shown = manager.show(owner.tenantId, "draft-api") as { skill: { version: string; status: string } };
      assert.equal(shown.skill.version, "1.0.0");
      assert.equal(shown.skill.status, "active");
    } finally {
      store.close();
      if (prevHome === undefined) delete process.env.GRISH_AI_HOME;
      else process.env.GRISH_AI_HOME = prevHome;
      if (prevSandbox === undefined) delete process.env.GRIHA_SKILL_SANDBOX;
      else process.env.GRIHA_SKILL_SANDBOX = prevSandbox;
      if (prevAllowHost === undefined) delete process.env.GRIHA_SANDBOX_ALLOW_HOST;
      else process.env.GRIHA_SANDBOX_ALLOW_HOST = prevAllowHost;
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
