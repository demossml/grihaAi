import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openSecretaryStore, AppSecretVault } from "@griha/secretary-data";
import { resolveSecretaryConfig } from "./app/config.js";
import { ProviderService } from "./app/providers/service.js";
import { CliSkillManager } from "./app/cli-skills/manager.js";
import { TurnWorker } from "./app/turns/worker.js";

type ExecuteTool = (turn: unknown, name: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>;

describe("W2-10 CLI-10: workspaceId reaches skill tools", () => {
  it("lists and runs a workspace-scoped skill when workspaceId is passed", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-w2-cli10-"));
    const prevHome = process.env.GRISH_AI_HOME;
    const prevTestMode = process.env.GRIHA_CLI_SKILL_TEST_MODE;
    const prevTestBase = process.env.GRIHA_CLI_SKILL_TEST_BASE_URL;
    const prevSandbox = process.env.GRIHA_SKILL_SANDBOX;
    const prevAllowHost = process.env.GRIHA_SANDBOX_ALLOW_HOST;
    process.env.GRISH_AI_HOME = home;
    process.env.GRIHA_CLI_SKILL_TEST_MODE = "1";
    process.env.GRIHA_CLI_SKILL_TEST_BASE_URL = "http://127.0.0.1:9";
    process.env.GRIHA_SKILL_SANDBOX = "shadow";
    process.env.GRIHA_SANDBOX_ALLOW_HOST = "1";
    const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    try {
      const owner = store.ensureOwner("777002006", "Scope Owner");
      const vault = new AppSecretVault(store, Buffer.alloc(32, 41));
      vault.save({ tenantId: owner.tenantId, userId: owner.id, name: "W2_KEY", value: "test-secret", host: "api.example.com" });
      const manager = new CliSkillManager(store, vault, { root: path.join(home, "cli-skills"), artifactsRoot: path.join(home, "artifacts", "skills"), testMode: true, testBaseUrl: "http://127.0.0.1:9" });
      const created = manager.create({
        tenantId: owner.tenantId,
        userId: owner.id,
        name: "ws-api",
        displayName: "WS API",
        baseUrl: "https://api.example.com",
        secretRef: "secret:W2_KEY",
        scopeType: "workspace",
        scopeId: "ws-1",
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
      assert.equal(created.ok, true, JSON.stringify(created));
      assert.equal((await manager.test(owner.tenantId, owner.id, "ws-api")).ok, true);
      assert.equal(manager.activate(owner.tenantId, owner.id, "ws-api", undefined, { userRole: owner.role }).ok, true);

      const config = resolveSecretaryConfig({ enabled: true, devMode: true, ownerTelegramId: owner.telegramId, masterKey: Buffer.alloc(32, 41), voiceDir: path.join(home, "voice") });
      const providers = new ProviderService(store, config, (async () => new Response("{}")) as typeof fetch);
      providers.create(owner, { kind: "deepseek", apiKey: "sk-test", models: { main: "deepseek-chat" } });
      const worker = new TurnWorker(store, providers, () => new Date(), undefined, undefined, vault);
      const conv = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", title: "cli-10" });
      const turn = store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", mode: "agent", idempotencyKey: "w2-cli10-1" }).turn;
      const executeTool = (worker as unknown as { executeTool: ExecuteTool }).executeTool.bind(worker);

      const listed = await executeTool(turn, "skill_list", { workspaceId: "ws-1" }) as { skills: Array<{ skill_name: string; scope_type: string }> };
      assert.equal(listed.skills.some((skill) => skill.skill_name === "ws-api" && skill.scope_type === "workspace"), true, JSON.stringify(listed));

      const withoutWorkspace = await executeTool(turn, "skill_list", {}) as { skills: Array<{ skill_name: string }> };
      assert.equal(withoutWorkspace.skills.some((skill) => skill.skill_name === "ws-api"), false, JSON.stringify(withoutWorkspace));

      // scope check is literal: with the real workspaceId the skill must pass scope before hitting the (unreachable) mock.
      const run = await executeTool(turn, "skill_run", { name: "ws-api", operation: "get_items", workspaceId: "ws-1" });
      assert.notEqual(run.error, "skill-outside-scope", JSON.stringify(run));
    } finally {
      store.close();
      if (prevHome === undefined) delete process.env.GRISH_AI_HOME;
      else process.env.GRISH_AI_HOME = prevHome;
      if (prevTestMode === undefined) delete process.env.GRIHA_CLI_SKILL_TEST_MODE;
      else process.env.GRIHA_CLI_SKILL_TEST_MODE = prevTestMode;
      if (prevTestBase === undefined) delete process.env.GRIHA_CLI_SKILL_TEST_BASE_URL;
      else process.env.GRIHA_CLI_SKILL_TEST_BASE_URL = prevTestBase;
      if (prevSandbox === undefined) delete process.env.GRIHA_SKILL_SANDBOX;
      else process.env.GRIHA_SKILL_SANDBOX = prevSandbox;
      if (prevAllowHost === undefined) delete process.env.GRIHA_SANDBOX_ALLOW_HOST;
      else process.env.GRIHA_SANDBOX_ALLOW_HOST = prevAllowHost;
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
