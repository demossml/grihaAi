import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";
import { buildDialogueContext } from "./app/turns/context-builder.js";

const OWNER = "777500038";
const MASTER = Buffer.alloc(32, 88);

describe("G5-34 standing orders", () => {
  let home = "";
  let runtime: SecretaryRuntime;
  let app: Hono;
  let cookie = "";
  let ownerId = "";
  let tenantId = "";

  async function api(pathname: string, init: RequestInit = {}, cookieValue = cookie): Promise<Response> {
    return app.request(pathname, {
      ...init,
      headers: {
        Cookie: cookieValue,
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...(init.headers ?? {}),
      },
    });
  }

  function prompt(): string {
    const conv = runtime.store.createConversation({ tenantId, userId: ownerId, channel: "pwa", title: "Standing orders prompt" });
    const turn = runtime.store.createTurn({ conversationId: conv.id, userId: ownerId, tenantId, channel: "pwa", idempotencyKey: `order-${Date.now()}-${Math.random()}` }).turn;
    const owner = runtime.store.getUser(ownerId)!;
    const ctx = buildDialogueContext({ store: runtime.store, turn, user: owner, userMessage: "проверь счета" });
    return ctx.messages.filter((m) => m.role === "system").map((m) => String(m.content ?? "")).join("\n");
  }

  before(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-v5-orders-"));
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

  it("injects enabled standing orders into the prompt", async () => {
    const res = await api("/api/app/standing-orders", {
      method: "POST",
      body: JSON.stringify({ name: "Финансовый контроль", scope: "финансы компании", triggers: ["invoice"], approvalGates: ["payment"], escalationRules: "сообщать владельцу", enabled: true }),
    });
    assert.equal(res.status, 201);
    const text = prompt();
    assert.match(text, /Постоянные полномочия \(программы\):/);
    assert.match(text, /Финансовый контроль/);
    assert.match(text, /триггеры|triggers/i);
    assert.match(text, /approval gates/i);
    assert.match(text, /сообщать владельцу/);
  });

  it("does not inject disabled orders", async () => {
    const res = await api("/api/app/standing-orders", { method: "POST", body: JSON.stringify({ name: "Отключённая программа", scope: "архив", enabled: false }) });
    assert.equal(res.status, 201);
    const text = prompt();
    assert.equal(text.includes("Отключённая программа"), false);
  });

  it("enforces the 5-order limit", async () => {
    const existing = ((await (await api("/api/app/standing-orders")).json()) as { orders: Array<{ id: string; name: string }> }).orders;
    for (const order of existing) await api(`/api/app/standing-orders/${encodeURIComponent(order.id)}`, { method: "DELETE" });
    for (let i = 1; i <= 5; i += 1) {
      const res = await api("/api/app/standing-orders", { method: "POST", body: JSON.stringify({ name: `Программа ${i}`, scope: `scope ${i}` }) });
      assert.equal(res.status, 201);
    }
    const sixth = await api("/api/app/standing-orders", { method: "POST", body: JSON.stringify({ name: "Лишняя программа", scope: "scope 6" }) });
    assert.equal(sixth.status, 400);
    assert.equal(((await sixth.json()) as { error?: string }).error, "validation_error");
  });

  it("is tenant-scoped", async () => {
    const list = ((await (await api("/api/app/standing-orders")).json()) as { orders: Array<{ id: string }> }).orders;
    const other = runtime.store.createUser({ tenantId: "tenant-other-orders", telegramId: "777500076", displayName: "Other", role: "owner" });
    const otherCookie = `griha_app_session=${runtime.store.createSession(other.id).token}`;
    const otherList = (await (await api("/api/app/standing-orders", {}, otherCookie)).json()) as { orders: Array<{ id: string }> };
    assert.equal(otherList.orders.length, 0);
    const del = await api(`/api/app/standing-orders/${encodeURIComponent(list[0]!.id)}`, { method: "DELETE" }, otherCookie);
    assert.equal(del.status, 404);
    assert.equal(((await del.json()) as { error?: string }).error, "standing_order_not_found");
  });
});
