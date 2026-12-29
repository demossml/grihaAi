import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { openSecretaryStore, AppSecretVault, type SecretaryStore } from "@griha/secretary-data";
import { resolveSecretaryConfig } from "./app/config.js";
import { ProviderService } from "./app/providers/service.js";
import { TurnWorker } from "./app/turns/worker.js";

type ExecuteTool = (turn: unknown, name: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>;

const ENV_KEYS = [
  "GRISH_AI_HOME",
  "GRIHA_CLI_SKILL_TEST_MODE",
  "GRIHA_CLI_SKILL_TEST_BASE_URL",
  "GRIHA_COFFEE_BASE_URL",
  "GRIHA_COFFEE_STORE_UUID",
  "GRIHA_COFFEE_TOKEN",
  "GRIHA_COFFEE_TIMEOUT_MS",
  "GRIHA_APP_API_TOKEN",
  "GRIHA_SKILL_SANDBOX",
  "GRIHA_SANDBOX_ALLOW_HOST",
  "GRIHA_SANDBOX_BACKEND",
  "GRIHA_HTTP_ALLOW_PRIVATE",
  "GRIHA_HTTP_ALLOW_HTTP",
  "GRIHA_HTTP_ALLOWED_PORTS",
] as const;

interface Harness {
  store: SecretaryStore;
  tenantId: string;
  turn: unknown;
  executeTool: ExecuteTool;
  calls: { count: number; auth: string | undefined };
  setResponseDelay: (ms: number) => void;
  close: () => Promise<void>;
}

/** D6: каждый тест явно задаёт sandbox-режим (enforce — «как в проде», shadow — исполнение навыка на хосте). */
async function harness(opts: { sandbox: "enforce" | "shadow"; savedSecret?: boolean; envToken?: string; forceNoBackend?: boolean }): Promise<Harness> {
  let responseDelayMs = 0;
  const prev = new Map<string, string | undefined>();
  for (const key of ENV_KEYS) {
    prev.set(key, process.env[key]);
    delete process.env[key];
  }
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-w2-cof02-"));
  const calls = { count: 0, auth: undefined as string | undefined };
  const server = http.createServer(async (req, res) => {
    calls.count += 1;
    calls.auth = req.headers.authorization;
    if (responseDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, responseDelayMs));
    if (res.destroyed) return;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ items: [{ seller: "Ann", total: 10 }], ok: true }));
  });
  const listening = Promise.withResolvers<void>();
  server.listen(0, "127.0.0.1", listening.resolve);
  await listening.promise;
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("mock server address unavailable");
  const baseUrl = `http://127.0.0.1:${address.port}`;

  process.env.GRISH_AI_HOME = home;
  process.env.GRIHA_CLI_SKILL_TEST_MODE = "1";
  process.env.GRIHA_CLI_SKILL_TEST_BASE_URL = baseUrl;
  process.env.GRIHA_COFFEE_BASE_URL = baseUrl;
  process.env.GRIHA_COFFEE_STORE_UUID = "store-env-1";
  process.env.GRIHA_SKILL_SANDBOX = opts.sandbox; // D6: явно, не полагаемся на окружение
  if (opts.sandbox === "shadow") process.env.GRIHA_SANDBOX_ALLOW_HOST = "1"; // W1-06: host-фолбэк требует явного opt-in
  if (opts.envToken) process.env.GRIHA_COFFEE_TOKEN = opts.envToken;
  // D6: сценарий «backend недоступен» не должен зависеть от того, установлен ли bwrap/docker на хосте.
  if (opts.forceNoBackend) process.env.GRIHA_SANDBOX_BACKEND = "none";
  process.env.GRIHA_HTTP_ALLOW_PRIVATE = "1"; // мок на loopback
  process.env.GRIHA_HTTP_ALLOW_HTTP = "1";
  process.env.GRIHA_HTTP_ALLOWED_PORTS = String(address.port);

  const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
  const owner = store.ensureOwner("777002007", "AutoSeed Owner");
  const vault = new AppSecretVault(store, Buffer.alloc(32, 43));
  if (opts.savedSecret) {
    vault.save({ tenantId: owner.tenantId, userId: owner.id, name: "API_APP_67COFFEE_RU", value: "saved-coffee-token" });
  }
  const config = resolveSecretaryConfig({ enabled: true, devMode: true, ownerTelegramId: owner.telegramId, masterKey: Buffer.alloc(32, 43), voiceDir: path.join(home, "voice") });
  const providers = new ProviderService(store, config, (async () => new Response("{}")) as typeof fetch);
  providers.create(owner, { kind: "deepseek", apiKey: "sk-test", models: { main: "deepseek-chat" } });
  const worker = new TurnWorker(store, providers, () => new Date(), undefined, undefined, vault);
  const conv = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", title: "cof-02" });
  const turn = store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", mode: "agent", idempotencyKey: "w2-cof02-1" }).turn;
  const executeTool = (worker as unknown as { executeTool: ExecuteTool }).executeTool.bind(worker);

  return {
    store,
    tenantId: owner.tenantId,
    turn,
    executeTool,
    calls,
    setResponseDelay: (ms: number) => {
      responseDelayMs = ms;
    },
    close: async () => {
      store.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      fs.rmSync(home, { recursive: true, force: true });
      for (const key of ENV_KEYS) {
        const value = prev.get(key);
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    },
  };
}

describe("W2-05 COF-02: coffee67 auto-seed on first coffee call", () => {
  it("serves coffee through the legacy path when the sandbox backend is unavailable", async () => {
    const h = await harness({ sandbox: "enforce", savedSecret: true, forceNoBackend: true });
    try {
      assert.equal(h.store.getActiveCliSkill(h.tenantId, "coffee67"), null, "precondition");
      const first = await h.executeTool(h.turn, "coffee_sales_sellers", { month: "2026-12", storeUuid: "store-env-1" });
      assert.equal(first.ok, true, JSON.stringify(first));
      assert.equal(h.store.getActiveCliSkill(h.tenantId, "coffee67"), null, "enforce without backend must not seed");
      assert.equal(h.store.listCliSkillVersions(h.tenantId, "coffee67").length, 0);
      assert.equal(h.calls.count, 1, "legacy path answered the request");
    } finally {
      await h.close();
    }
  });

  it("auto-seeds coffee67 on the first coffee tool call and serves it through the skill", async () => {
    const h = await harness({ sandbox: "shadow", savedSecret: true });
    try {
      assert.equal(h.store.getActiveCliSkill(h.tenantId, "coffee67"), null, "precondition");
      const first = await h.executeTool(h.turn, "coffee_sales_sellers", { month: "2026-12", storeUuid: "store-env-1" });
      assert.equal(first.ok, true, JSON.stringify(first));
      const active = h.store.getActiveCliSkill(h.tenantId, "coffee67");
      assert.ok(active, "coffee67 must be auto-seeded, tested and activated on first call");
      const versionsAfterFirst = h.store.listCliSkillVersions(h.tenantId, "coffee67").length;
      const second = await h.executeTool(h.turn, "coffee_sales_sellers", { month: "2026-12", storeUuid: "store-env-1" });
      assert.equal(second.ok, true, JSON.stringify(second));
      assert.equal(h.store.listCliSkillVersions(h.tenantId, "coffee67").length, versionsAfterFirst, "second call must not seed another version");
    } finally {
      await h.close();
    }
  });

  it("keeps coffee working with an env-token-only configuration", async () => {
    const h = await harness({ sandbox: "shadow", envToken: "env-coffee-token" });
    try {
      const first = await h.executeTool(h.turn, "coffee_sales_sellers", { month: "2026-12", storeUuid: "store-env-1" });
      assert.equal(first.ok, true, JSON.stringify(first));
      assert.equal(h.store.getActiveCliSkill(h.tenantId, "coffee67"), null, "env-token-only must not seed (broker resolves secret: only)");
      assert.equal(h.calls.auth, "Bearer env-coffee-token", "legacy path used the trusted env token");
    } finally {
      await h.close();
    }
  });

  it("env token wins over a saved secret and skips auto-seed", async () => {
    const h = await harness({ sandbox: "shadow", savedSecret: true, envToken: "env-coffee-token" });
    try {
      const first = await h.executeTool(h.turn, "coffee_sales_sellers", { month: "2026-12", storeUuid: "store-env-1" });
      assert.equal(first.ok, true, JSON.stringify(first));
      assert.equal(h.store.getActiveCliSkill(h.tenantId, "coffee67"), null, "env token has priority; skill broker cannot use env, so do not seed");
      assert.equal(h.calls.auth, "Bearer env-coffee-token", "legacy path used the trusted env token over the saved secret");
    } finally {
      await h.close();
    }
  });

  it("seeds with the saved secret reference", async () => {
    const h = await harness({ sandbox: "shadow", savedSecret: true });
    try {
      const first = await h.executeTool(h.turn, "coffee_sales_sellers", { month: "2026-12", storeUuid: "store-env-1" });
      assert.equal(first.ok, true, JSON.stringify(first));
      assert.ok(h.store.getActiveCliSkill(h.tenantId, "coffee67"));
      assert.equal(h.calls.auth, "Bearer saved-coffee-token", "secret:API_APP_67COFFEE_RU resolves to the saved secret");
    } finally {
      await h.close();
    }
  });

  it("honours GRIHA_COFFEE_TIMEOUT_MS on the active coffee67 skill path", async () => {
    const h = await harness({ sandbox: "shadow", savedSecret: true });
    try {
      const first = await h.executeTool(h.turn, "coffee_sales_sellers", { month: "2026-12", storeUuid: "store-env-1" });
      assert.equal(first.ok, true, JSON.stringify(first));
      assert.ok(h.store.getActiveCliSkill(h.tenantId, "coffee67"), "coffee67 skill must be active");
      h.setResponseDelay(1200);
      const callsBefore = h.calls.count;
      process.env.GRIHA_COFFEE_TIMEOUT_MS = "100";
      const timedOut = await h.executeTool(h.turn, "coffee_sales_sellers", { month: "2026-12", storeUuid: "store-env-1" });
      assert.equal(timedOut.ok, false, JSON.stringify(timedOut));
      assert.equal(timedOut.error, "timeout");
      assert.equal(h.calls.count, callsBefore + 1, "timeout came from the skill path, without legacy fallback");
      process.env.GRIHA_COFFEE_TIMEOUT_MS = "5000";
      const ok = await h.executeTool(h.turn, "coffee_sales_sellers", { month: "2026-12", storeUuid: "store-env-1" });
      assert.equal(ok.ok, true, JSON.stringify(ok));
    } finally {
      await h.close();
    }
  });

  it("does not seed when no coffee token is configured", async () => {
    const h = await harness({ sandbox: "shadow" });
    try {
      const first = await h.executeTool(h.turn, "coffee_sales_sellers", { month: "2026-12", storeUuid: "store-env-1" });
      assert.equal(first.ok, false, JSON.stringify(first));
      assert.equal(first.error, "coffee_not_configured", JSON.stringify(first));
      assert.equal(h.store.getActiveCliSkill(h.tenantId, "coffee67"), null);
    } finally {
      await h.close();
    }
  });
});
