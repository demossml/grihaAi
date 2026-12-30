import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openSecretaryStore } from "@griha/secretary-data";
import { resolveSecretaryConfig } from "./app/config.js";
import { ProviderService } from "./app/providers/service.js";
import { TurnWorker } from "./app/turns/worker.js";

type ExecuteTool = (turn: unknown, name: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>;

describe("V4-09 skill_show passes scope ctx in chat", () => {
  it("shows a workspace-scoped skill to its owner and hides it without/mismatched workspaceId", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-v409-"));
    const prevHome = process.env.GRISH_AI_HOME;
    process.env.GRISH_AI_HOME = home;
    const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    try {
      const owner = store.ensureOwner("777004401", "Owner");
      const member = store.createUser({ tenantId: owner.tenantId, telegramId: "777004402", displayName: "Member", role: "member" });
      store.upsertCliSkillVersion({
        tenantId: owner.tenantId,
        skillName: "ws-show",
        version: "1.0.0",
        scopeType: "workspace",
        scopeId: "ws-1",
        manifestJson: "{}",
        toolYaml: "name: ws-show\n",
        skillMd: "# ws",
        packageDir: path.join(home, "pkg"),
        entrypoint: "main.ts",
        contentHash: "h1",
        status: "active",
        createdBy: owner.id,
      });
      const config = resolveSecretaryConfig({ devMode: true, ownerTelegramId: owner.telegramId, masterKey: Buffer.alloc(32, 41), voiceDir: path.join(home, "voice") });
      const providers = new ProviderService(store, config, (async () => new Response("{}")) as typeof fetch);
      providers.create(owner, { kind: "deepseek", apiKey: "sk-test", models: { main: "deepseek-chat" } });
      const worker = new TurnWorker(store, providers, () => new Date());
      const executeTool = (worker as unknown as { executeTool: ExecuteTool }).executeTool.bind(worker);
      const ownerConv = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", title: "owner" });
      const ownerTurn = store.createTurn({ conversationId: ownerConv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", mode: "agent", idempotencyKey: "v409-owner" }).turn;
      const memberConv = store.createConversation({ tenantId: owner.tenantId, userId: member.id, channel: "pwa", title: "member" });
      const memberTurn = store.createTurn({ conversationId: memberConv.id, userId: member.id, tenantId: owner.tenantId, channel: "pwa", mode: "agent", idempotencyKey: "v409-member" }).turn;

      const own = await executeTool(ownerTurn, "skill_show", { name: "ws-show", workspaceId: "ws-1" });
      assert.equal(own.ok, true, JSON.stringify(own));
      const hidden = await executeTool(memberTurn, "skill_show", { name: "ws-show" });
      assert.equal(hidden.ok, false);
      assert.equal(hidden.error, "skill-not-found");
      const wrongWorkspace = await executeTool(memberTurn, "skill_show", { name: "ws-show", workspaceId: "ws-other" });
      assert.equal(wrongWorkspace.ok, false);
      const foreignMatching = await executeTool(memberTurn, "skill_show", { name: "ws-show", workspaceId: "ws-1" });
      assert.equal(foreignMatching.ok, false, "F-01: non-member must not see workspace skill with the real foreign workspaceId");
      assert.equal(foreignMatching.error, "skill-not-found");

      const memberList = await executeTool(memberTurn, "skill_list", { workspaceId: "ws-1" });
      assert.equal((memberList.skills as Array<{ skill_name: string }>).some((skill) => skill.skill_name === "ws-show"), false);
      const ownerList = await executeTool(ownerTurn, "skill_list", { workspaceId: "ws-1" });
      assert.equal((ownerList.skills as Array<{ skill_name: string }>).some((skill) => skill.skill_name === "ws-show"), true);

      const memberRun = await executeTool(memberTurn, "skill_run", { name: "ws-show", operation: "get_items", workspaceId: "ws-1" });
      assert.equal(memberRun.ok, false, JSON.stringify(memberRun));
      assert.equal(memberRun.error, "policy-denied");
      const memberCode = await executeTool(memberTurn, "skill_run_code", { workspaceId: "ws-1", code: "async () => 1" });
      assert.equal(memberCode.ok, false, JSON.stringify(memberCode));
      assert.equal(memberCode.error, "policy-denied");
    } finally {
      store.close();
      if (prevHome === undefined) delete process.env.GRISH_AI_HOME;
      else process.env.GRISH_AI_HOME = prevHome;
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
