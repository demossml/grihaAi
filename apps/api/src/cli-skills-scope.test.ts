import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AppSecretVault, openSecretaryStore } from "@griha/secretary-data";
import { CliSkillManager } from "./app/cli-skills/manager.js";

describe("W4-16 A9-01 cli-skills scope", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griha-cli-scope-"));
  const store = openSecretaryStore(path.join(dir, "secretary.sqlite"));
  const owner = store.ensureOwner("777002001", "Owner");
  const memberA = store.createUser({ tenantId: owner.tenantId, telegramId: "777002002", displayName: "A", role: "member" });
  const memberB = store.createUser({ tenantId: owner.tenantId, telegramId: "777002003", displayName: "B", role: "member" });
  const vault = new AppSecretVault(store, Buffer.alloc(32, 7));
  const manager = new CliSkillManager(store, vault, { root: path.join(dir, "cli-skills"), testMode: true });

  store.upsertCliSkillVersion({
    tenantId: owner.tenantId, skillName: "private-x", version: "1.0.0",
    scopeType: "user", scopeId: memberA.id,
    manifestJson: "{}", toolYaml: "name: private-x\n", skillMd: "# private",
    packageDir: path.join(dir, "pkg"), entrypoint: "main.ts", contentHash: "h1",
    status: "active", createdBy: memberA.id,
  });
  store.createCliSkillExecution({
    executionId: "ex_1", tenantId: owner.tenantId, userId: memberA.id,
    skillName: "private-x", version: "1.0.0", operationId: "op", status: "ok",
  });

  after(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("hides user-scoped skills and foreign executions from other members", () => {
    const foreign = manager.show(owner.tenantId, "private-x", undefined, { userId: memberB.id, userRole: "member" });
    assert.equal(foreign.ok, false);
    assert.equal(foreign.error, "skill-not-found");
    const foreignVersions = manager.versions(owner.tenantId, "private-x", { userId: memberB.id, userRole: "member" });
    assert.equal(foreignVersions.ok, false);

    const own = manager.show(owner.tenantId, "private-x", undefined, { userId: memberA.id, userRole: "member" });
    assert.equal(own.ok, true);
    assert.equal((own.executions as unknown[]).length, 1);

    const admin = manager.show(owner.tenantId, "private-x", undefined, { userId: owner.id, userRole: "owner" });
    assert.equal(admin.ok, true);
    assert.equal((admin.executions as unknown[]).length, 1);
  });
});
