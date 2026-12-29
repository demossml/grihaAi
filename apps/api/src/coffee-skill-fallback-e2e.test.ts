import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { AppSecretVault, openSecretaryStore } from "@griha/secretary-data";
import { resolveSecretaryConfig } from "./app/config.js";
import { ProviderService } from "./app/providers/service.js";
import { TurnWorker } from "./app/turns/worker.js";

type ExecuteTool = (turn: unknown, name: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>;

describe("V4-36 executeTool falls back to legacy coffee after skill failure", () => {
  it("uses the legacy HTTP handler when coffee67 returns a fallback failure code", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griha-v436-"));
    let hits = 0;
    const server = http.createServer((_req, res) => {
      hits += 1;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, items: [{ id: "legacy-1" }] }));
    });
    const listening = Promise.withResolvers<void>();
    server.listen(0, "127.0.0.1", listening.resolve);
    await listening.promise;
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const baseUrl = `http://127.0.0.1:${address.port}`;
    const keys = [
      "GRISH_AI_HOME", "GRIHA_SKILL_SANDBOX", "GRIHA_SANDBOX_ALLOW_HOST",
      "GRIHA_COFFEE_BASE_URL", "GRIHA_HTTP_ALLOW_PRIVATE", "GRIHA_HTTP_ALLOW_HTTP",
      "GRIHA_COFFEE_TOKEN", "GRIHA_APP_API_TOKEN", "GRIHA_COFFEE_AGENT_SECRET_REF", "GRIHA_HTTP_ALLOWED_PORTS",
    ] as const;
    const prev = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
    process.env.GRISH_AI_HOME = dir;
    process.env.GRIHA_SKILL_SANDBOX = "shadow";
    process.env.GRIHA_SANDBOX_ALLOW_HOST = "1";
    process.env.GRIHA_COFFEE_BASE_URL = baseUrl;
    process.env.GRIHA_HTTP_ALLOW_PRIVATE = "1";
    process.env.GRIHA_HTTP_ALLOW_HTTP = "1";
    process.env.GRIHA_HTTP_ALLOWED_PORTS = String(address.port);
    delete process.env.GRIHA_COFFEE_TOKEN;
    delete process.env.GRIHA_APP_API_TOKEN;
    delete process.env.GRIHA_COFFEE_AGENT_SECRET_REF;
    const store = openSecretaryStore(path.join(dir, "secretary.sqlite"));
    try {
      const owner = store.ensureOwner("777004801", "Owner");
      const vault = new AppSecretVault(store, Buffer.alloc(32, 36));
      vault.save({ tenantId: owner.tenantId, userId: owner.id, name: "API_APP_67COFFEE_RU", value: "agt_test" });
      store.upsertCliSkillVersion({
        tenantId: owner.tenantId,
        skillName: "coffee67",
        version: "1.0.0",
        manifestJson: JSON.stringify({ schema_version: 2, name: "coffee67", display_name: "Coffee", version: "1.0.0", base_url: baseUrl, auth: { type: "bearer", secret_ref: "secret:API_APP_67COFFEE_RU" }, risk: "read_only", operations: [] }),
        toolYaml: "name: coffee67\n",
        skillMd: "# coffee",
        packageDir: path.join(dir, "pkg"),
        entrypoint: "main.ts",
        contentHash: "h",
        status: "active",
        createdBy: owner.id,
      });
      const config = resolveSecretaryConfig({ devMode: true, ownerTelegramId: owner.telegramId, masterKey: Buffer.alloc(32, 36), voiceDir: path.join(dir, "voice") });
      const providers = new ProviderService(store, config, (async () => new Response("{}")) as typeof fetch);
      const worker = new TurnWorker(store, providers, () => new Date(), undefined, undefined, vault);
      const cli = (worker as unknown as { cliSkills: { run: (...args: unknown[]) => Promise<Record<string, unknown>> } }).cliSkills;
      cli.run = async () => ({ ok: false, errorCode: "skill-secret-missing" });
      const conv = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", title: "fallback" });
      const turn = store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", mode: "agent", idempotencyKey: "v436" }).turn;
      const executeTool = (worker as unknown as { executeTool: ExecuteTool }).executeTool.bind(worker);
      const result = await executeTool(turn, "coffee_sales_sellers", { month: "2026-12", storeUuid: "store-1" });
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.equal(hits, 1, "legacy handler performed the HTTP call after the skill failure");
      assert.deepEqual(result.items, [{ id: "legacy-1" }]);
    } finally {
      store.close();
      for (const key of keys) {
        if (prev[key] === undefined) delete process.env[key];
        else process.env[key] = prev[key]!;
      }
      await new Promise<void>((resolve) => server.close(() => resolve()));
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
