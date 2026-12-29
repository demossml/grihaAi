import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openSecretaryStore, AppSecretVault } from "@griha/secretary-data";
import { resolveSecretaryConfig } from "./app/config.js";
import { ProviderService } from "./app/providers/service.js";
import { TurnWorker } from "./app/turns/worker.js";

type ExecuteTool = (turn: unknown, name: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>;

describe("W2-03 CLI-02: operations-based skill_create must ignore stale captures", () => {
  it("creates and tests an operations-based skill even when the turn already has http captures", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-w2-cli02-"));
    const prevHome = process.env.GRISH_AI_HOME;
    const prevTestMode = process.env.GRIHA_CLI_SKILL_TEST_MODE;
    const prevSandbox = process.env.GRIHA_SKILL_SANDBOX; // D6: исполняем навык в тесте — только явный shadow
    const prevAllowHost = process.env.GRIHA_SANDBOX_ALLOW_HOST;
    process.env.GRISH_AI_HOME = home;
    process.env.GRIHA_CLI_SKILL_TEST_MODE = "1";
    process.env.GRIHA_SKILL_SANDBOX = "shadow";
    process.env.GRIHA_SANDBOX_ALLOW_HOST = "1"; // W1-06: host-фолбэк в shadow требует явного opt-in
    const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    try {
      const owner = store.ensureOwner("777002001", "Fixture Owner");
      const vault = new AppSecretVault(store, Buffer.alloc(32, 31));
      vault.save({ tenantId: owner.tenantId, userId: owner.id, name: "W2_KEY", value: "test-secret", host: "api.example.com" });
      const config = resolveSecretaryConfig({ enabled: true, devMode: true, ownerTelegramId: owner.telegramId, masterKey: Buffer.alloc(32, 31), voiceDir: path.join(home, "voice") });
      const providers = new ProviderService(store, config, (async () => new Response("{}")) as typeof fetch);
      providers.create(owner, { kind: "deepseek", apiKey: "sk-test", models: { main: "deepseek-chat" } });
      const worker = new TurnWorker(store, providers, () => new Date(), undefined, undefined, vault);
      const conv = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", title: "cli-02" });
      const turn = store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", mode: "agent", idempotencyKey: "w2-cli02-1" }).turn;
      store.saveApiSkillCapture({
        id: "cap-w2-1",
        turnId: turn.id,
        tenantId: owner.tenantId,
        userId: owner.id,
        call: { method: "GET", url: "https://api.example.com/items", status: 200, responseBody: { items: [] } },
      });
      const executeTool = (worker as unknown as { executeTool: ExecuteTool }).executeTool.bind(worker);
      const created = await executeTool(turn, "skill_create", {
        name: "w2-fixture-api",
        displayName: "W2 Fixture API",
        baseUrl: "https://api.example.com",
        secretRef: "secret:W2_KEY",
        operations: [
          { id: "get_items", method: "GET", path: "/items" },
          { id: "get_other", method: "GET", path: "/other" },
        ],
      });
      assert.equal(created.ok, true, JSON.stringify(created));
      const tested = await executeTool(turn, "skill_test", { name: "w2-fixture-api" });
      assert.equal(tested.ok, true, JSON.stringify(tested));
      assert.equal(tested.status, "tested", JSON.stringify(tested));
    } finally {
      store.close();
      if (prevHome === undefined) delete process.env.GRISH_AI_HOME;
      else process.env.GRISH_AI_HOME = prevHome;
      if (prevTestMode === undefined) delete process.env.GRIHA_CLI_SKILL_TEST_MODE;
      else process.env.GRIHA_CLI_SKILL_TEST_MODE = prevTestMode;
      if (prevSandbox === undefined) delete process.env.GRIHA_SKILL_SANDBOX;
      else process.env.GRIHA_SKILL_SANDBOX = prevSandbox;
      if (prevAllowHost === undefined) delete process.env.GRIHA_SANDBOX_ALLOW_HOST;
      else process.env.GRIHA_SANDBOX_ALLOW_HOST = prevAllowHost;
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
