import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { openSecretaryStore, AppSecretVault } from "@griha/secretary-data";
import { resolveSecretaryConfig } from "./app/config.js";
import { ProviderService } from "./app/providers/service.js";
import { CliSkillManager } from "./app/cli-skills/manager.js";
import { TurnWorker } from "./app/turns/worker.js";

type ExecuteTool = (turn: unknown, name: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>;

describe("W2-06 COF-03: coffee67 delegation keeps the env store uuid", () => {
  it("delegates coffee tools to coffee67 with the env store uuid", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-w2-cof03-"));
    const seen: string[] = [];
    const server = http.createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname === "/api/agent/v1/sales/sellers") {
        seen.push(String(url.searchParams.get("storeUuid") ?? ""));
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ items: [{ seller: "Ann", total: 10 }], ok: true }));
        return;
      }
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "not_found" }));
    });
    const listening = Promise.withResolvers<void>();
    server.listen(0, "127.0.0.1", listening.resolve);
    await listening.promise;
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("mock server address unavailable");
    const baseUrl = `http://127.0.0.1:${address.port}`;
    const prevHome = process.env.GRISH_AI_HOME;
    const prevTestMode = process.env.GRIHA_CLI_SKILL_TEST_MODE;
    const prevTestBase = process.env.GRIHA_CLI_SKILL_TEST_BASE_URL;
    const prevStoreUuid = process.env.GRIHA_COFFEE_STORE_UUID;
    const prevSandbox = process.env.GRIHA_SKILL_SANDBOX;
    const prevAllowHost = process.env.GRIHA_SANDBOX_ALLOW_HOST;
    process.env.GRISH_AI_HOME = home;
    process.env.GRIHA_CLI_SKILL_TEST_MODE = "1";
    process.env.GRIHA_CLI_SKILL_TEST_BASE_URL = baseUrl;
    process.env.GRIHA_COFFEE_STORE_UUID = "store-env-1";
    process.env.GRIHA_SKILL_SANDBOX = "shadow";
    process.env.GRIHA_SANDBOX_ALLOW_HOST = "1";
    const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    try {
      const owner = store.ensureOwner("777002004", "Coffee Owner");
      const vault = new AppSecretVault(store, Buffer.alloc(32, 37));
      vault.save({ tenantId: owner.tenantId, userId: owner.id, name: "API_APP_67COFFEE_RU", value: "test-secret", host: "app.67coffee.ru" });
      const config = resolveSecretaryConfig({ enabled: true, devMode: true, ownerTelegramId: owner.telegramId, masterKey: Buffer.alloc(32, 37), voiceDir: path.join(home, "voice") });
      const providers = new ProviderService(store, config, (async () => new Response("{}")) as typeof fetch);
      providers.create(owner, { kind: "deepseek", apiKey: "sk-test", models: { main: "deepseek-chat" } });
      const manager = new CliSkillManager(store, vault, { root: path.join(home, "cli-skills"), artifactsRoot: path.join(home, "artifacts", "skills"), testMode: true, testBaseUrl: baseUrl });
      const seeded = manager.seedCoffeeSkill({ tenantId: owner.tenantId, userId: owner.id });
      assert.equal(seeded.ok, true, JSON.stringify(seeded));
      const tested = await manager.test(owner.tenantId, owner.id, "coffee67");
      assert.equal(tested.ok, true, JSON.stringify(tested));
      assert.equal(manager.activate(owner.tenantId, owner.id, "coffee67", undefined, { userRole: owner.role }).ok, true);

      const worker = new TurnWorker(store, providers, () => new Date(), undefined, undefined, vault);
      const conv = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", title: "cof-03" });
      const turn = store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", mode: "agent", idempotencyKey: "w2-cof03-1" }).turn;
      const executeTool = (worker as unknown as { executeTool: ExecuteTool }).executeTool.bind(worker);
      const result = await executeTool(turn, "coffee_sales_sellers", { month: "2026-12" });
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.deepEqual(seen, ["store-env-1"]);
    } finally {
      store.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      if (prevHome === undefined) delete process.env.GRISH_AI_HOME;
      else process.env.GRISH_AI_HOME = prevHome;
      if (prevTestMode === undefined) delete process.env.GRIHA_CLI_SKILL_TEST_MODE;
      else process.env.GRIHA_CLI_SKILL_TEST_MODE = prevTestMode;
      if (prevTestBase === undefined) delete process.env.GRIHA_CLI_SKILL_TEST_BASE_URL;
      else process.env.GRIHA_CLI_SKILL_TEST_BASE_URL = prevTestBase;
      if (prevStoreUuid === undefined) delete process.env.GRIHA_COFFEE_STORE_UUID;
      else process.env.GRIHA_COFFEE_STORE_UUID = prevStoreUuid;
      if (prevSandbox === undefined) delete process.env.GRIHA_SKILL_SANDBOX;
      else process.env.GRIHA_SKILL_SANDBOX = prevSandbox;
      if (prevAllowHost === undefined) delete process.env.GRIHA_SANDBOX_ALLOW_HOST;
      else process.env.GRIHA_SANDBOX_ALLOW_HOST = prevAllowHost;
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
