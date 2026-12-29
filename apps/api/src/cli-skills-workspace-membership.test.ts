import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { AppSecretVault, openSecretaryStore, type User } from "@griha/secretary-data";
import { CliSkillManager } from "./app/cli-skills/manager.js";
import { createCliSkillRoutes } from "./routes/app/cli-skills.js";

function row(tenantId: string, skillName: string, scopeId: string) {
  return {
    tenantId,
    skillName,
    version: "1.0.0",
    scopeType: "workspace" as const,
    scopeId,
    manifestJson: "{}",
    toolYaml: "name: x\n",
    skillMd: "# x",
    packageDir: "/tmp/none",
    entrypoint: "main.ts",
    contentHash: "h",
    status: "active",
    createdBy: "owner",
  };
}

describe("V4-18 CLI skills workspace membership", () => {
  it("rejects a foreign workspaceId on list/show/versions", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griha-v418-"));
    const store = openSecretaryStore(path.join(dir, "secretary.sqlite"));
    try {
      const owner = store.ensureOwner("777004501", "Owner");
      const member = store.createUser({ tenantId: owner.tenantId, telegramId: "777004502", displayName: "Member", role: "member" });
      const ownerWs = store.createHostWorkspace({ id: "ws-owner", tenantId: owner.tenantId, userId: owner.id, name: "Owner WS", path: dir });
      const memberWs = store.createHostWorkspace({ id: "ws-member", tenantId: owner.tenantId, userId: member.id, name: "Member WS", path: dir });
      store.upsertCliSkillVersion({ ...row(owner.tenantId, "ws-skill", ownerWs.id), createdBy: owner.id });
      store.upsertCliSkillVersion({ ...row(owner.tenantId, "ws-skill-member", memberWs.id), createdBy: member.id });
      const vault = new AppSecretVault(store, Buffer.alloc(32, 51));
      const manager = new CliSkillManager(store, vault, { root: path.join(dir, "cli-skills"), testMode: true });
      let current: User = member;
      const app = new Hono();
      app.use("*", async (c, next) => {
        c.set("appUser", current);
        await next();
      });
      app.route("/api/app/skills/cli-skills", createCliSkillRoutes(store, { manager }));

      const foreignVersions = await app.request(`/api/app/skills/cli-skills/ws-skill/versions?workspaceId=${ownerWs.id}`);
      assert.equal(foreignVersions.status, 403);
      assert.equal(((await foreignVersions.json()) as { error?: string }).error, "workspace_forbidden");
      const foreignShow = await app.request(`/api/app/skills/cli-skills/ws-skill?workspaceId=${ownerWs.id}`);
      assert.equal(foreignShow.status, 403);
      const foreignList = await app.request(`/api/app/skills/cli-skills?workspaceId=${ownerWs.id}`);
      assert.equal(foreignList.status, 403);

      const ownVersions = await app.request(`/api/app/skills/cli-skills/ws-skill-member/versions?workspaceId=${memberWs.id}`);
      assert.equal(ownVersions.status, 200);
      const noWorkspace = await app.request("/api/app/skills/cli-skills");
      assert.equal(noWorkspace.status, 200);

      current = owner;
      const ownerVersions = await app.request(`/api/app/skills/cli-skills/ws-skill/versions?workspaceId=${ownerWs.id}`);
      assert.equal(ownerVersions.status, 200);
    } finally {
      store.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
