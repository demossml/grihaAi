import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";
import { COLLECT_DEBOUNCE_MS, mergeCollectedMessages, shouldFlushCollect } from "./routes/app/chat.js";

const OWNER = "777500033";
const MASTER = Buffer.alloc(32, 83);

describe("G5-21 queue modes collect followup and send-now", () => {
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

  function makeConversation(title: string): string {
    return runtime.store.createConversation({ tenantId, userId: ownerId, channel: "pwa", title }).id;
  }

  before(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-v5-queue-"));
    process.env.GRISH_AI_HOME = home;
    const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    runtime = createSecretaryRuntime({ store, config: { devMode: true, ownerTelegramId: OWNER, masterKey: MASTER } });
    const owner = store.ensureOwner(OWNER, "Owner");
    ownerId = owner.id;
    tenantId = owner.tenantId;
    const provider = runtime.providers.create(owner, { kind: "mock", label: "Mock", models: { main: "mock" } });
    runtime.providers.activate(owner, provider.id);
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

  it("collect merges queued messages after debounce", async () => {
    assert.equal(COLLECT_DEBOUNCE_MS, 1500);
    assert.equal(shouldFlushCollect({ firstQueuedAtMs: 0, active: false, nowMs: 1500 }), true);
    assert.equal(shouldFlushCollect({ firstQueuedAtMs: 0, active: true, nowMs: 5000 }), false);
    assert.equal(mergeCollectedMessages(["первое", "второе"]), "первое\n\nвторое");
    const conv = makeConversation("Collect chat");
    const active = runtime.store.createTurn({ conversationId: conv, userId: ownerId, tenantId, channel: "pwa", idempotencyKey: "collect-active" }).turn;
    const first = await api(`/api/app/chat/${encodeURIComponent(conv)}/messages`, { method: "POST", body: JSON.stringify({ text: "первое collect", mode: "collect" }) });
    const second = await api(`/api/app/chat/${encodeURIComponent(conv)}/messages`, { method: "POST", body: JSON.stringify({ text: "второе collect", mode: "collect" }) });
    assert.equal(first.status, 202);
    assert.equal(second.status, 202);
    assert.equal(runtime.store.listTurns(conv, 10).length, 1);
    runtime.store.finishTurn(active.id, "completed");
    await new Promise((resolve) => setTimeout(resolve, 1750));
    const turns = runtime.store.listTurns(conv, 10);
    assert.equal(turns.length, 2);
    const created = turns.find((turn) => turn.id !== active.id);
    assert.ok(created);
    const userMessage = runtime.store.listMessages(conv, { limit: 20 }).find((message) => message.turnId === created!.id && message.role === "user");
    assert.equal(userMessage?.content, "первое collect\n\nвторое collect");
  });

  it("followup processes queued messages one by one", async () => {
    const conv = makeConversation("Followup chat");
    const first = await api(`/api/app/chat/${encodeURIComponent(conv)}/messages`, { method: "POST", body: JSON.stringify({ text: "Первый followup", mode: "followup", dialogueMode: "chat" }) });
    const second = await api(`/api/app/chat/${encodeURIComponent(conv)}/messages`, { method: "POST", body: JSON.stringify({ text: "Второй followup", mode: "followup", dialogueMode: "chat" }) });
    assert.equal(first.status, 202);
    assert.equal(second.status, 202);
    const turns = runtime.store.listTurns(conv, 10);
    assert.equal(turns.length, 2);
    let guard = 0;
    while (runtime.store.listTurns(conv, 10).some((turn) => turn.status === "queued" || turn.status === "running") && guard < 5) {
      await runtime.worker.tick();
      guard += 1;
    }
    const assistants = runtime.store.listMessages(conv, { limit: 20 }).filter((message) => message.role === "assistant");
    assert.equal(assistants.length, 2);
    assert.ok(assistants.some((message) => message.content.includes("Первый followup")));
    assert.ok(assistants.some((message) => message.content.includes("Второй followup")));
  });

  it("send-now applies pending steering immediately", async () => {
    const conv = makeConversation("Send now chat");
    const turn = runtime.store.createTurn({ conversationId: conv, userId: ownerId, tenantId, channel: "pwa", idempotencyKey: "send-now-turn" }).turn;
    const steer = await api(`/api/app/chat/turns/${encodeURIComponent(turn.id)}/steer`, { method: "POST", body: JSON.stringify({ text: "Срочное уточнение" }) });
    assert.equal(steer.status, 202);
    assert.equal(runtime.store.listSteering(turn.id, "pending").length, 1);
    const now = await api(`/api/app/chat/turns/${encodeURIComponent(turn.id)}/send-now`, { method: "POST", body: "{}" });
    assert.equal(now.status, 200);
    const body = (await now.json()) as { ok: boolean; applied: boolean };
    assert.equal(body.ok, true);
    assert.equal(body.applied, true);
    assert.equal(runtime.store.listSteering(turn.id, "pending").length, 0);
    assert.ok(runtime.store.listMessages(conv, { limit: 20 }).some((message) => message.content === "Срочное уточнение"));
    const again = await api(`/api/app/chat/turns/${encodeURIComponent(turn.id)}/send-now`, { method: "POST", body: "{}" });
    assert.equal(((await again.json()) as { applied: boolean }).applied, false);
  });

  it("steer still works as before", async () => {
    const conv = makeConversation("Steer chat");
    const turn = runtime.store.createTurn({ conversationId: conv, userId: ownerId, tenantId, channel: "pwa", idempotencyKey: "steer-turn" }).turn;
    const res = await api(`/api/app/chat/${encodeURIComponent(conv)}/messages`, { method: "POST", body: JSON.stringify({ text: "Уточнение по ходу", mode: "steer" }) });
    assert.equal(res.status, 202);
    const body = (await res.json()) as { ok: boolean; steered: boolean; turnId: string };
    assert.equal(body.steered, true);
    assert.equal(body.turnId, turn.id);
    assert.equal(runtime.store.listSteering(turn.id, "pending").length, 1);
  });
});
