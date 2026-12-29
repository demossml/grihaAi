import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openSecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime } from "./app/index.js";

const OWNER_TG = "777000111";
const TOKEN = "test-ingest-token";
let home = "";
let prevHome: string | undefined;

before(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-w5-10-"));
  prevHome = process.env.GRISH_AI_HOME;
  process.env.GRISH_AI_HOME = home;
});

after(() => {
  if (prevHome === undefined) delete process.env.GRISH_AI_HOME;
  else process.env.GRISH_AI_HOME = prevHome;
  fs.rmSync(home, { recursive: true, force: true });
});

describe("usage ingest tenant binding (EVR-10)", () => {
  it("binds the ingest token to one tenant, rejects foreign users and inflated costUsd", async () => {
    const { Hono } = await import("hono");
    const store = openSecretaryStore(":memory:");
    try {
      const owner = store.ensureOwner(OWNER_TG, "Owner");
      const foreign = store.createUser({ tenantId: "tenant-foreign", displayName: "Foreign", role: "member" });
      const runtime = createSecretaryRuntime({
        store,
        config: { enabled: true, devMode: true, ownerTelegramId: OWNER_TG, masterKey: Buffer.alloc(32, 5) },
      });
      const app = new Hono().route("/api/app", runtime.routes);
      process.env.GRIHA_USAGE_INGEST_TOKEN = TOKEN;
      process.env.GRIHA_USAGE_INGEST_TENANT_ID = owner.tenantId;
      const post = (body: Record<string, unknown>) =>
        app.request("/api/app/usage/record", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKEN}` },
          body: JSON.stringify(body),
        });

      const foreignRes = await post({ model: "deepseek-flash", inputTokens: 10, outputTokens: 5, userId: foreign.id });
      assert.equal(foreignRes.status, 403);

      const explicitForeign = await post({
        model: "deepseek-flash",
        inputTokens: 10,
        outputTokens: 5,
        userId: foreign.id,
        tenantId: "tenant-foreign",
      });
      assert.equal(explicitForeign.status, 403);

      const inflated = await post({ model: "deepseek-flash", inputTokens: 1_000, outputTokens: 500, userId: owner.id, costUsd: 999 });
      assert.equal(inflated.status, 400);

      const gap = await post({ model: "deepseek-flash", inputTokens: 1_000, outputTokens: 500, userId: owner.id });
      assert.equal(gap.status, 200);
    } finally {
      delete process.env.GRIHA_USAGE_INGEST_TOKEN;
      delete process.env.GRIHA_USAGE_INGEST_TENANT_ID;
      store.close();
    }
  });

  it("is disabled without GRIHA_USAGE_INGEST_TENANT_ID", async () => {
    const { Hono } = await import("hono");
    const store = openSecretaryStore(":memory:");
    try {
      const owner = store.ensureOwner(OWNER_TG, "Owner");
      const runtime = createSecretaryRuntime({
        store,
        config: { enabled: true, devMode: true, ownerTelegramId: OWNER_TG, masterKey: Buffer.alloc(32, 5) },
      });
      const app = new Hono().route("/api/app", runtime.routes);
      process.env.GRIHA_USAGE_INGEST_TOKEN = TOKEN;
      delete process.env.GRIHA_USAGE_INGEST_TENANT_ID;
      const res = await app.request("/api/app/usage/record", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKEN}` },
        body: JSON.stringify({ model: "deepseek-flash", inputTokens: 10, outputTokens: 5, userId: owner.id }),
      });
      assert.equal(res.status, 404);
    } finally {
      delete process.env.GRIHA_USAGE_INGEST_TOKEN;
      delete process.env.GRIHA_USAGE_INGEST_TENANT_ID;
      store.close();
    }
  });
});
