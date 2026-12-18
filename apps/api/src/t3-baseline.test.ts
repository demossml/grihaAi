import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createApp } from "./index.js";
import { openSecretaryStore } from "@griha/secretary-data";
import { APP_SESSION_COOKIE } from "./app/auth/middleware.js";
import { normalizeAppPath, requiredCapabilityForRequest } from "./app/auth/permissions.js";
import { addStreamPayload, createStreamBudget, estimateJsonBytes, jsonStringBytes } from "./app/turns/stream-budget.js";

const OWNER = "777000111";
const MASTER = Buffer.alloc(32, 9);

describe("T3-aligned route capabilities", () => {
  it("maps app routes to required capabilities", () => {
    assert.equal(requiredCapabilityForRequest("GET", "/api/app/providers"), "providers.read");
    assert.equal(requiredCapabilityForRequest("POST", "/api/app/providers"), "providers.manage");
    assert.equal(requiredCapabilityForRequest("POST", "/pult/api/app/chat/abc/messages"), "chat");
    assert.equal(requiredCapabilityForRequest("GET", "/api/app/memory/search"), "memory.read");
    assert.equal(requiredCapabilityForRequest("POST", "/api/app/memory"), "memory.write");
    assert.equal(requiredCapabilityForRequest("GET", "/api/app/me"), null);
    assert.equal(normalizeAppPath("/pult/api/app/providers/catalog"), "/providers/catalog");
  });
});

describe("stream budget", () => {
  it("estimates JSON bytes and enforces event/byte limits", () => {
    assert.ok(jsonStringBytes("hello") >= 7);
    assert.ok(estimateJsonBytes({ a: [1, 2, "x"] }) > 10);
    const budget = createStreamBudget({ maxEvents: 1, maxBytes: 1024 });
    assert.equal(addStreamPayload(budget, { ok: true }), true);
    assert.equal(addStreamPayload(budget, { ok: true }), false);
    const small = createStreamBudget({ maxBytes: 1 });
    assert.equal(addStreamPayload(small, { text: "too big" }), false);
  });
});

describe("capability enforcement", () => {
  let home = "";
  let store: ReturnType<typeof openSecretaryStore>;

  before(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-t3-baseline-"));
    process.env.GRISH_AI_HOME = home;
    store = openSecretaryStore(undefined, () => new Date("2026-12-19T00:00:00Z"));
  });

  after(() => {
    store.close();
    delete process.env.GRISH_AI_HOME;
    fs.rmSync(home, { recursive: true, force: true });
  });

  it("blocks member from provider management but allows chat", async () => {
    const owner = store.ensureOwner(OWNER, "Owner");
    const member = store.createUser({ tenantId: owner.tenantId, telegramId: "777000222", displayName: "Member", role: "member" });
    const memberToken = store.createSession(member.id, 60_000);
    const app = createApp({
      apiKey: "test",
      secretary: {
        store,
        config: { enabled: true, devMode: true, ownerTelegramId: OWNER, masterKey: MASTER, voiceDir: path.join(home, "voice") },
      },
    });
    const cookie = `${APP_SESSION_COOKIE}=${memberToken.token}`;
    const providers = await app.request("/api/app/providers", { headers: { Cookie: cookie } });
    assert.equal(providers.status, 403);
    const body = (await providers.json()) as { error: string; details?: { capability?: string } };
    assert.equal(body.error, "capability_denied");
    assert.equal(body.details?.capability, "providers.read");
    const providerCreate = await app.request("/api/app/providers", { method: "POST", headers: { Cookie: cookie, "Content-Type": "application/json" }, body: "{}" });
    assert.equal(providerCreate.status, 403);
    const chat = await app.request("/api/app/chat", { headers: { Cookie: cookie } });
    assert.equal(chat.status, 200);
    const audit = store.listAudit(50).filter((entry) => entry.action === "capability.denied");
    assert.ok(audit.length >= 1);
  });
});
