import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";

const OWNER = "777000111";
const MASTER = Buffer.alloc(32, 16);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}

describe("company shared chat: mention-only and chat reminders", () => {
  let home = "";
  let store: ReturnType<typeof openSecretaryStore>;
  let runtime: SecretaryRuntime;
  let app: Hono;
  let cookie = "";

  async function jsonRequest(pathname: string, method: string, body?: unknown): Promise<Response> {
    return app.request(pathname, {
      method,
      headers: { Cookie: cookie, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  }

  async function createGroup(): Promise<string> {
    const res = await jsonRequest("/api/app/chat", "POST", { title: "Команда", kind: "group" });
    assert.equal(res.status, 200);
    const body: unknown = await res.json();
    assert.ok(isRecord(body) && isRecord(body.conversation) && typeof body.conversation.id === "string");
    return body.conversation.id;
  }

  before(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-company-"));
    process.env.GRISH_AI_HOME = home;
    store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    runtime = createSecretaryRuntime({ store, config: { enabled: true, devMode: true, ownerTelegramId: OWNER, masterKey: MASTER } });
    app = new Hono();
    app.route("/api/app", runtime.routes);
    const login = await app.request("/api/app/auth/dev-login", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    cookie = login.headers.get("set-cookie")?.split(";")[0] ?? "";
  });

  after(() => {
    store.close();
    fs.rmSync(home, { recursive: true, force: true });
  });

  it("stores ordinary group messages without an LLM turn and triggers on address or reply", async () => {
    const conversationId = await createGroup();
    const plain = await jsonRequest(`/api/app/chat/${conversationId}/messages`, "POST", { text: "Привет, коллеги" });
    assert.equal(plain.status, 202);
    const plainBody: unknown = await plain.json();
    assert.ok(isRecord(plainBody));
    assert.equal(plainBody.aiTriggered, false);
    assert.equal(plainBody.stored, true);
    assert.equal(store.listTurns(conversationId, 10).length, 0);

    const addressed = await jsonRequest(`/api/app/chat/${conversationId}/messages`, "POST", { text: "Гриша, что нового?" });
    assert.equal(addressed.status, 202);
    const addressedBody: unknown = await addressed.json();
    assert.ok(isRecord(addressedBody) && addressedBody.aiTriggered === true && typeof addressedBody.turnId === "string");
    const tick = await jsonRequest("/api/app/dev/tick", "POST", {});
    assert.equal(tick.status, 200);
    const history = await app.request(`/api/app/chat/${conversationId}/messages`, { headers: { Cookie: cookie } });
    const historyBody: unknown = await history.json();
    assert.ok(isRecord(historyBody) && Array.isArray(historyBody.messages));
    const assistant = historyBody.messages.find((m: unknown) => isRecord(m) && m.role === "assistant");
    assert.ok(isRecord(assistant) && typeof assistant.id === "string");

    const reply = await jsonRequest(`/api/app/chat/${conversationId}/messages`, "POST", { text: "А подробнее?", replyToMessageId: assistant.id });
    const replyBody: unknown = await reply.json();
    assert.ok(isRecord(replyBody) && replyBody.aiTriggered === true);
  });

  it("delivers chat reminders into the conversation and respects owner chat settings", async () => {
    const conversationId = await createGroup();
    const at = new Date(Date.now() - 1000).toISOString();
    const reminder = await jsonRequest(`/api/app/chat/${conversationId}/reminders`, "POST", { text: "Созвон по проекту", at });
    assert.equal(reminder.status, 201);
    await jsonRequest("/api/app/dev/tick", "POST", {});
    const history = await app.request(`/api/app/chat/${conversationId}/messages`, { headers: { Cookie: cookie } });
    const historyBody: unknown = await history.json();
    assert.ok(isRecord(historyBody) && Array.isArray(historyBody.messages));
    assert.ok(historyBody.messages.some((m: unknown) => isRecord(m) && m.kind === "reminder" && String(m.content).includes("Созвон по проекту")));

    const always = await jsonRequest(`/api/app/chat/${conversationId}/settings`, "PATCH", { aiMode: "always" });
    assert.equal(always.status, 200);
    const plain = await jsonRequest(`/api/app/chat/${conversationId}/messages`, "POST", { text: "Без имени" });
    const plainBody: unknown = await plain.json();
    assert.ok(isRecord(plainBody) && plainBody.aiTriggered === true);

    const silent = await jsonRequest(`/api/app/chat/${conversationId}/settings`, "PATCH", { aiMode: "silent" });
    assert.equal(silent.status, 200);
    const silentSend = await jsonRequest(`/api/app/chat/${conversationId}/messages`, "POST", { text: "Гриша, ответь" });
    const silentBody: unknown = await silentSend.json();
    assert.ok(isRecord(silentBody) && silentBody.aiTriggered === false);
  });
});
