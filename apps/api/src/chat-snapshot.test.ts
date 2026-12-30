import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createAppWithRuntime } from "./index.js";
import type { SecretaryRuntime } from "./app/index.js";

const OWNER = "777500036";
const MASTER = Buffer.alloc(32, 86);

describe("G5-25 shareable chat snapshot", () => {
  let home = "";
  let app: ReturnType<typeof createAppWithRuntime>["app"];
  let runtime: SecretaryRuntime;
  let cookie = "";
  let ownerId = "";
  let tenantId = "";

  async function api(pathname: string, init: RequestInit = {}, cookieValue = cookie): Promise<Response> {
    return app.request(pathname, {
      ...init,
      headers: {
        ...(cookieValue ? { Cookie: cookieValue } : {}),
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...(init.headers ?? {}),
      },
    });
  }

  function makeConversation(title: string): { id: string; messages: string[] } {
    const conv = runtime.store.createConversation({ tenantId, userId: ownerId, channel: "pwa", title });
    const messages = ["Сообщение один", "Сообщение два", "Сообщение три"].map((content) => runtime.store.appendMessage({ conversationId: conv.id, role: "user", content }).id);
    runtime.store.appendMessage({ conversationId: conv.id, role: "assistant", content: "Ответ Гриши" });
    return { id: conv.id, messages };
  }

  before(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-v5-snapshot-"));
    process.env.GRISH_AI_HOME = home;
    const created = createAppWithRuntime({ secretary: { config: { devMode: true, ownerTelegramId: OWNER, masterKey: MASTER } } });
    app = created.app;
    runtime = created.secretaryRuntime!;
    const owner = runtime.store.ensureOwner(OWNER, "Owner");
    ownerId = owner.id;
    tenantId = owner.tenantId;
    const login = await app.request("/api/app/auth/dev-login", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    assert.equal(login.status, 200);
    cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  });

  after(() => {
    runtime.store.close();
    delete process.env.GRISH_AI_HOME;
    fs.rmSync(home, { recursive: true, force: true });
  });

  it("creates snapshot and returns public URL", async () => {
    const conv = makeConversation("Snapshot create");
    const res = await api(`/api/app/chat/${encodeURIComponent(conv.id)}/shares`, { method: "POST", body: "{}" });
    assert.equal(res.status, 201);
    const body = (await res.json()) as { ok: boolean; share: { id: string; token: string; url: string; expiresAt: string } };
    assert.equal(body.ok, true);
    assert.match(body.share.token, /^[0-9a-f]{32}$/);
    assert.equal(body.share.url, `/s/${body.share.token}`);
    assert.ok(Date.parse(body.share.expiresAt) > Date.now() + 6 * 24 * 60 * 60 * 1000);
    const list = await api(`/api/app/chat/${encodeURIComponent(conv.id)}/shares`);
    assert.equal(((await list.json()) as { shares: Array<{ id: string }> }).shares.some((share) => share.id === body.share.id), true);
  });

  it("serves snapshot without auth", async () => {
    const conv = makeConversation("Snapshot public");
    const created = (await (await api(`/api/app/chat/${encodeURIComponent(conv.id)}/shares`, { method: "POST", body: "{}" })).json()) as { share: { token: string } };
    const res = await app.request(`/s/${created.share.token}`);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /Сообщение один/);
    assert.match(html, /Ответ Гриши/);
    assert.equal(html.includes(ownerId), false);
    assert.equal(html.includes(tenantId), false);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.match(res.headers.get("content-security-policy") ?? "", /default-src 'none'/);
  });

  it("does not include messages after the cutoff", async () => {
    const conv = makeConversation("Snapshot cutoff");
    const created = (await (await api(`/api/app/chat/${encodeURIComponent(conv.id)}/shares`, { method: "POST", body: JSON.stringify({ uptoMessageId: conv.messages[1] }) })).json()) as { share: { token: string } };
    const html = await (await app.request(`/s/${created.share.token}`)).text();
    assert.match(html, /Сообщение один/);
    assert.match(html, /Сообщение два/);
    assert.equal(html.includes("Сообщение три"), false);
  });

  it("returns 404 after revoke", async () => {
    const conv = makeConversation("Snapshot revoke");
    const created = (await (await api(`/api/app/chat/${encodeURIComponent(conv.id)}/shares`, { method: "POST", body: "{}" })).json()) as { share: { id: string; token: string } };
    const del = await api(`/api/app/chat/${encodeURIComponent(conv.id)}/shares/${encodeURIComponent(created.share.id)}`, { method: "DELETE" });
    assert.equal(del.status, 200);
    const res = await app.request(`/s/${created.share.token}`);
    assert.equal(res.status, 404);
  });

  it("returns 404 after expiry", async () => {
    const conv = makeConversation("Snapshot expiry");
    const created = (await (await api(`/api/app/chat/${encodeURIComponent(conv.id)}/shares`, { method: "POST", body: "{}" })).json()) as { share: { id: string; token: string } };
    runtime.store.db.prepare(`UPDATE chat_snapshots SET expires_at = ? WHERE id = ?`).run("2020-01-01T00:00:00.000Z", created.share.id);
    const res = await app.request(`/s/${created.share.token}`);
    assert.equal(res.status, 404);
  });

  it("is tenant-scoped for create/revoke", async () => {
    const conv = makeConversation("Snapshot tenant");
    const created = (await (await api(`/api/app/chat/${encodeURIComponent(conv.id)}/shares`, { method: "POST", body: "{}" })).json()) as { share: { id: string } };
    const other = runtime.store.createUser({ tenantId: "tenant-other-snapshot", telegramId: "777500078", displayName: "Other", role: "owner" });
    const otherCookie = `griha_app_session=${runtime.store.createSession(other.id).token}`;
    const create = await api(`/api/app/chat/${encodeURIComponent(conv.id)}/shares`, { method: "POST", body: "{}" }, otherCookie);
    assert.equal(create.status, 404);
    const revoke = await api(`/api/app/chat/${encodeURIComponent(conv.id)}/shares/${encodeURIComponent(created.share.id)}`, { method: "DELETE" }, otherCookie);
    assert.equal(revoke.status, 404);
  });

  it("includes noindex header/meta", async () => {
    const conv = makeConversation("Snapshot noindex");
    const created = (await (await api(`/api/app/chat/${encodeURIComponent(conv.id)}/shares`, { method: "POST", body: "{}" })).json()) as { share: { token: string } };
    const res = await app.request(`/s/${created.share.token}`);
    assert.equal(res.status, 200);
    assert.match(await res.text(), /<meta name="robots" content="noindex">/);
    assert.match(res.headers.get("content-security-policy") ?? "", /style-src 'unsafe-inline'/);
  });
});
