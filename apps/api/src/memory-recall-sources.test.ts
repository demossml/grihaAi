import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";

const OWNER = "777500005";
const MASTER = Buffer.alloc(32, 55);

describe("G5-06 memory recall sources and citations", () => {
  let home = "";
  let runtime: SecretaryRuntime;
  let app: Hono;
  let cookie = "";
  let ownerId = "";
  let tenantId = "";
  let trustedMemoryId = "";
  let unverifiedMemoryId = "";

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

  async function createTurnMessage(text: string): Promise<{ conversationId: string; assistant: { content: string; citations?: Array<{ id: string; type: string }> } }> {
    const convRes = await api("/api/app/chat", { method: "POST", body: JSON.stringify({ title: `Citations ${Date.now()}` }) });
    assert.equal(convRes.status, 200);
    const conv = (await convRes.json()) as { conversation: { id: string } };
    const post = await api(`/api/app/chat/${encodeURIComponent(conv.conversation.id)}/messages`, {
      method: "POST",
      body: JSON.stringify({ text, dialogueMode: "chat" }),
    });
    assert.equal(post.status, 202);
    assert.equal(await runtime.worker.tick(), true);
    const messages = await api(`/api/app/chat/${encodeURIComponent(conv.conversation.id)}/messages?limit=20`);
    assert.equal(messages.status, 200);
    const body = (await messages.json()) as { messages: Array<{ role: string; content: string; citations?: Array<{ id: string; type: string }> }> };
    const assistant = body.messages.find((message) => message.role === "assistant");
    assert.ok(assistant);
    return { conversationId: conv.conversation.id, assistant: assistant! };
  }

  before(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-v5-citations-"));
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
    const conv = store.createConversation({ tenantId, userId: ownerId, channel: "pwa", title: "Source conv" });
    const msg = store.appendMessage({ conversationId: conv.id, role: "user", content: "Запомни про кофе" });
    trustedMemoryId = store.addMemory({
      tenantId,
      userId: ownerId,
      kind: "fact",
      text: "Пользователь любит кофе с корицей по утрам",
      trust: "trusted",
      sourceChannel: "pwa",
      sourceConversationId: conv.id,
      sourceMessageId: msg.id,
    }).id;
    unverifiedMemoryId = store.addMemory({
      tenantId,
      userId: ownerId,
      kind: "fact",
      text: "Непроверенная запись про кофе с корицей",
      trust: "unverified",
      trustReason: "auto_capture_group",
      status: "candidate",
    }).id;
  });

  after(() => {
    runtime.store.close();
    delete process.env.GRISH_AI_HOME;
    fs.rmSync(home, { recursive: true, force: true });
  });

  it("attaches memory citations to assistant message metadata", async () => {
    const { conversationId } = await createTurnMessage("Что я люблю пить про кофе с корицей?");
    const stored = runtime.store.listMessages(conversationId, { limit: 20 }).find((message) => message.role === "assistant");
    assert.ok(stored);
    const citations = stored?.metadata?.citations as Array<Record<string, unknown>> | undefined;
    assert.ok(Array.isArray(citations) && citations.length > 0);
    const citation = citations?.find((item) => item.id === trustedMemoryId);
    assert.ok(citation);
    assert.equal(citation?.type, "memory");
    assert.match(String(citation?.text ?? ""), /кофе/);
  });

  it("does not cite unverified memory", async () => {
    const { conversationId } = await createTurnMessage("Расскажи про кофе с корицей");
    const assistant = runtime.store.listMessages(conversationId, { limit: 20 }).find((message) => message.role === "assistant");
    const citations = (assistant?.metadata?.citations ?? []) as Array<{ id?: string }>;
    assert.equal(citations.some((item) => item.id === unverifiedMemoryId), false);
    assert.equal(citations.some((item) => item.id === trustedMemoryId), true);
  });

  it("returns citations in messages API", async () => {
    const { assistant } = await createTurnMessage("Что я люблю пить по кофе?");
    assert.ok(Array.isArray(assistant.citations) && assistant.citations.length > 0);
    assert.ok(assistant.citations?.some((item) => item.id === trustedMemoryId && item.type === "memory"));
    assert.equal(assistant.citations?.some((item) => item.id === unverifiedMemoryId), false);
  });

  it("does not leak citations across tenants", async () => {
    const other = runtime.store.createUser({ tenantId: "tenant-other-citations", telegramId: "777500096", displayName: "Other", role: "owner" });
    const foreignMemory = runtime.store.addMemory({ tenantId: "tenant-other-citations", userId: other.id, kind: "fact", text: "Чужой кофе другого тенанта" });
    const foreignConv = runtime.store.createConversation({ tenantId: "tenant-other-citations", userId: other.id, channel: "pwa", title: "Foreign conv" });
    runtime.store.appendMessage({
      conversationId: foreignConv.id,
      role: "assistant",
      content: "Чужой ответ",
      metadata: { citations: [{ type: "memory", id: foreignMemory.id, text: foreignMemory.text }] },
    });
    const res = await api(`/api/app/chat/${encodeURIComponent(foreignConv.id)}/messages`);
    assert.equal(res.status, 404);
    const { assistant } = await createTurnMessage("Расскажи про кофе");
    assert.equal(assistant.citations?.some((item) => item.id === foreignMemory.id), false);
  });
});
