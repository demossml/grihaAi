import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore, createSqliteRepositories } from "@griha/secretary-data";
import { createSecretaryRuntime } from "./app/index.js";

const OWNER_TG = "777000111";

describe("API depends on repository interfaces, not on the concrete store (R-42)", () => {
  it("serves /usage through the injected usage repository", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-repos-"));
    process.env.GRISH_AI_HOME = home;
    const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    try {
      const marker = {
        today: { inputTokens: 7, outputTokens: 3, totalTokens: 10, costUsd: 0.5, calls: 1 },
        month: { inputTokens: 7, outputTokens: 3, totalTokens: 10, costUsd: 0.5, calls: 1 },
        breakdown: { contextTokens: 1, summaryTokens: 0, memoryTokens: 0, toolSchemaTokens: 0, cacheHitTokens: 0 },
        breakdownMonth: { contextTokens: 1, summaryTokens: 0, memoryTokens: 0, toolSchemaTokens: 0, cacheHitTokens: 0 },
      };
      const runtime = createSecretaryRuntime({
        store,
        config: { enabled: true, devMode: true, ownerTelegramId: OWNER_TG, masterKey: Buffer.alloc(32, 111), voiceDir: path.join(home, "voice") },
        repositories: { usage: { summary: () => marker } },
      });
      // The default SQLite repositories are exposed on the runtime and cover every repository.
      assert.deepEqual(Object.keys(runtime.repositories).sort(), ["approvals", "attachments", "conversations", "messages", "notifications", "turns", "usage"]);
      assert.equal(createSqliteRepositories(store).conversations.canAccess("missing", "t", "u"), false);

      const app = new Hono().route("/api/app", runtime.routes);
      const login = await app.request("/api/app/auth/dev-login", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
      const usage = await app.request("/api/app/usage", { headers: { Cookie: cookie } });
      assert.equal(usage.status, 200);
      const body = (await usage.json()) as { usage: { today: { totalTokens: number; costUsd: number } } };
      assert.equal(body.usage.today.totalTokens, 10, "route must read through repositories.usage.summary");
      assert.equal(body.usage.today.costUsd, 0.5);

      // Non-overridden repositories keep the SQLite behaviour.
      const me = await app.request("/api/app/me", { headers: { Cookie: cookie } });
      assert.equal(me.status, 200);

      // Chat and attachment routes also go through injected repositories.
      const owner = store.getUserByTelegramId(OWNER_TG)!;
      const conv = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", title: "Repos" });
      const defaultAccess = await app.request(`/api/app/chat/${conv.id}/messages`, { headers: { Cookie: cookie } });
      assert.equal(defaultAccess.status, 200);

      const runtimeWithOverrides = createSecretaryRuntime({
        store,
        config: { enabled: true, devMode: true, ownerTelegramId: OWNER_TG, masterKey: Buffer.alloc(32, 111), voiceDir: path.join(home, "voice") },
        repositories: { conversations: { get: () => null } },
      });
      const app2 = new Hono().route("/api/app", runtimeWithOverrides.routes);
      const login2 = await app2.request("/api/app/auth/dev-login", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      const cookie2 = (login2.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
      // With conversations.get overridden to null, the chat route reports the conversation as missing.
      const hidden = await app2.request(`/api/app/chat/${conv.id}/messages`, { headers: { Cookie: cookie2 } });
      assert.equal(hidden.status, 404, "chat routes must read conversations via repositories.conversations.get");
      // The injected runtime shares the same underlying store, so nothing was deleted.
      assert.ok(store.getConversation(conv.id));
    } finally {
      store.close();
      delete process.env.GRISH_AI_HOME;
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
