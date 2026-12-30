import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";

const OWNER = "777500032";
const MASTER = Buffer.alloc(32, 82);

describe("G5-20 bulk archive and undo", () => {
  let home = "";
  let runtime: SecretaryRuntime;
  let app: Hono;
  let cookie = "";
  let ownerId = "";
  let tenantId = "";

  async function api(pathname: string, init: RequestInit = {}): Promise<Response> {
    return app.request(pathname, {
      ...init,
      headers: {
        Cookie: cookie,
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...(init.headers ?? {}),
      },
    });
  }

  function makeConversation(title: string, userId = ownerId, targetTenant = tenantId): string {
    return runtime.store.createConversation({ tenantId: targetTenant, userId, channel: "pwa", title }).id;
  }

  before(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-v5-bulk-"));
    process.env.GRISH_AI_HOME = home;
    const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    runtime = createSecretaryRuntime({ store, config: { devMode: true, ownerTelegramId: OWNER, masterKey: MASTER } });
    const owner = store.ensureOwner(OWNER, "Owner");
    ownerId = owner.id;
    tenantId = owner.tenantId;
    app = new Hono();
    app.route("/api/app", runtime.routes);
    const login = await app.request("/api/app/auth/dev-login", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    assert.equal(login.status, 200);
    cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  });

  after(() => {
    runtime.store.close();
    delete process.env.GRISH_AI_HOME;
    fs.rmSync(home, { recursive: true, force: true });
  });

  it("soft-deletes own conversations", async () => {
    const a = makeConversation("Bulk delete A");
    const b = makeConversation("Bulk delete B");
    const res = await api("/api/app/chat/bulk", { method: "POST", body: JSON.stringify({ ids: [a, b], action: "delete" }) });
    assert.equal(res.status, 200);
    assert.equal(((await res.json()) as { updated: number }).updated, 2);
    assert.equal(runtime.store.getConversation(a), null);
    const list = await api("/api/app/chat");
    const ids = ((await list.json()) as { conversations: Array<{ id: string }> }).conversations.map((conv) => conv.id);
    assert.equal(ids.includes(a), false);
    assert.equal(ids.includes(b), false);
    const row = runtime.store.db.prepare(`SELECT deleted_at FROM conversations WHERE id = ?`).get(a) as { deleted_at?: string | null } | undefined;
    assert.ok(row?.deleted_at);
  });

  it("rejects more than 50 ids", async () => {
    const ids = Array.from({ length: 51 }, (_, index) => `fake-${index}`);
    const res = await api("/api/app/chat/bulk", { method: "POST", body: JSON.stringify({ ids, action: "archive" }) });
    assert.equal(res.status, 400);
    assert.equal(((await res.json()) as { error?: string }).error, "validation_error");
  });

  it("forbids foreign ids atomically", async () => {
    const mine = makeConversation("Bulk mine");
    const other = runtime.store.createUser({ tenantId: "tenant-other-bulk", telegramId: "777500082", displayName: "Other", role: "owner" });
    const foreign = makeConversation("Bulk foreign", other.id, "tenant-other-bulk");
    const res = await api("/api/app/chat/bulk", { method: "POST", body: JSON.stringify({ ids: [mine, foreign], action: "delete" }) });
    assert.equal(res.status, 403);
    assert.equal(((await res.json()) as { error?: string }).error, "conversation_forbidden");
    assert.ok(runtime.store.getConversation(mine));
    assert.ok(runtime.store.getConversation(foreign));
  });

  it("restores deleted conversations", async () => {
    const conv = makeConversation("Bulk restore");
    await api("/api/app/chat/bulk", { method: "POST", body: JSON.stringify({ ids: [conv], action: "delete" }) });
    assert.equal(runtime.store.getConversation(conv), null);
    const res = await api("/api/app/chat/bulk", { method: "POST", body: JSON.stringify({ ids: [conv], action: "restore" }) });
    assert.equal(res.status, 200);
    assert.equal(((await res.json()) as { updated: number }).updated, 1);
    assert.ok(runtime.store.getConversation(conv));
    const list = await api("/api/app/chat");
    const ids = ((await list.json()) as { conversations: Array<{ id: string }> }).conversations.map((item) => item.id);
    assert.ok(ids.includes(conv));
  });

  it("returns stale conversations older than 7 days", async () => {
    const oldId = makeConversation("Bulk stale old");
    const recentId = makeConversation("Bulk stale recent");
    runtime.store.db.prepare(`UPDATE conversations SET updated_at = ? WHERE id = ?`).run("2020-01-01T00:00:00.000Z", oldId);
    const res = await api("/api/app/chat/bulk/stale?days=7");
    assert.equal(res.status, 200);
    const stale = ((await res.json()) as { stale: Array<{ id: string }> }).stale;
    assert.ok(stale.some((conv) => conv.id === oldId));
    assert.equal(stale.some((conv) => conv.id === recentId), false);
  });
});
