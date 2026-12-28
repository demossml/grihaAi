import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore, type SecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";

const OWNER = "777000559";
const MASTER = Buffer.alloc(32, 59);

interface RoomMessageResponse {
  id: string;
  role: string;
  content: string;
  threadRootId?: string;
  replyToMessageId?: string;
  replyCount?: number;
}

describe("room Grisha replies stay in the correct timeline", () => {
  let home = "";
  let store: SecretaryStore;
  let runtime: SecretaryRuntime;
  let app: Hono;
  let cookie = "";
  let spaceId = "";

  async function request(pathname: string, init: RequestInit = {}, cookieValue = cookie): Promise<Response> {
    return app.request(pathname, {
      ...init,
      headers: {
        Cookie: cookieValue,
        ...(init.body && typeof init.body === "string" ? { "Content-Type": "application/json" } : {}),
        ...(init.headers ?? {}),
      },
    });
  }

  async function roomMessages(roomId: string): Promise<RoomMessageResponse[]> {
    const res = await request(`/api/app/rooms/${roomId}/messages?rootOnly=1&limit=100`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { messages: RoomMessageResponse[] };
    return body.messages;
  }

  before(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-room-ai-reply-"));
    process.env.GRISH_AI_HOME = home;
    store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    runtime = createSecretaryRuntime({
      store,
      config: { enabled: true, devMode: true, ownerTelegramId: OWNER, masterKey: MASTER },
    });
    const owner = store.ensureOwner(OWNER, "Owner");
    runtime.providers.create(owner, { kind: "mock", label: "Mock", models: { main: "mock" } });
    const space = store.createSpace({ tenantId: owner.tenantId, ownerUserId: owner.id, name: "Test", kind: "business" });
    spaceId = space.id;
    app = new Hono();
    app.route("/api/app", runtime.routes);
    const login = await app.request("/api/app/auth/dev-login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(login.status, 200);
    cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  });

  after(() => {
    store.close();
    delete process.env.GRISH_AI_HOME;
    fs.rmSync(home, { recursive: true, force: true });
  });

  it("keeps an answer to a root room prompt in the root timeline", async () => {
    const owner = store.ensureOwner(OWNER, "Owner");
    const room = store.createRoom({
      tenantId: owner.tenantId,
      spaceId,
      creatorId: owner.id,
      title: "Root AI room",
      aiMode: "always",
    });
    const posted = await request(`/api/app/rooms/${room.id}/messages`, {
      method: "POST",
      body: JSON.stringify({ text: "Гриша, расскажи, что ты умеешь?" }),
    });
    assert.equal(posted.status, 202);
    const postedBody = (await posted.json()) as { aiTriggered: boolean; turnId?: string; message: { id: string } };
    assert.equal(postedBody.aiTriggered, true);
    assert.ok(postedBody.turnId);
    assert.equal(await runtime.worker.tick(), true);

    const messages = await roomMessages(room.id);
    assert.deepEqual(messages.map((message) => message.role), ["user", "assistant"]);
    const userMessage = messages[0]!;
    const assistantMessage = messages[1]!;
    assert.equal(userMessage.id, postedBody.message.id);
    assert.equal(assistantMessage.threadRootId, undefined);
    assert.equal(assistantMessage.replyToMessageId, userMessage.id);
    assert.equal(userMessage.replyCount, 0);

    const thread = await request(`/api/app/rooms/${room.id}/messages/${userMessage.id}/thread`);
    assert.equal(thread.status, 200);
    const threadBody = (await thread.json()) as { replies: RoomMessageResponse[] };
    assert.equal(threadBody.replies.length, 0);
  });

  it("captures a token posted in a room into the author's encrypted vault", async () => {
    const owner = store.ensureOwner(OWNER, "Owner");
    const room = store.createRoom({
      tenantId: owner.tenantId,
      spaceId,
      creatorId: owner.id,
      title: "Coffee credentials",
      aiMode: "off",
    });
    const token = "agt_room_token_1234567890";
    const posted = await request(`/api/app/rooms/${room.id}/messages`, {
      method: "POST",
      body: JSON.stringify({ text: `Вот тебе токен для app.67coffee.ru: ${token}` }),
    });
    assert.equal(posted.status, 202);
    const body = (await posted.json()) as { message: { id: string; content: string } };
    assert.equal(body.message.content.includes(token), false);
    assert.match(body.message.content, /секрет сохранён: secret:API_APP_67COFFEE_RU/);
    const saved = store.listAppSecrets(owner.tenantId, owner.id).find((item) => item.name === "API_APP_67COFFEE_RU");
    assert.ok(saved);
    assert.equal(saved?.host, "app.67coffee.ru");
    assert.equal(saved?.usageMode, "reusable");
    assert.equal(
      runtime.secretVault.resolveRef({
        tenantId: owner.tenantId,
        userId: owner.id,
        ref: "secret:API_APP_67COFFEE_RU",
        targetHost: "app.67coffee.ru",
      }),
      token,
    );
  });

  it("returns author names for room messages, thread replies and Telegram guests", async () => {
    const owner = store.ensureOwner(OWNER, "Owner");
    const alice = store.createUser({ tenantId: owner.tenantId, displayName: "Алиса", role: "member" });
    store.addSpaceMember({ spaceId, tenantId: owner.tenantId, userId: alice.id, role: "member", addedBy: owner.id });
    const aliceCookie = `griha_app_session=${store.createSession(alice.id).token}`;
    const room = store.createRoom({
      tenantId: owner.tenantId,
      spaceId,
      creatorId: owner.id,
      title: "Names room",
      aiMode: "off",
      memberIds: [alice.id],
    });
    const posted = await request(`/api/app/rooms/${room.id}/messages`, {
      method: "POST",
      body: JSON.stringify({ text: "Привет от Алисы" }),
    }, aliceCookie);
    assert.equal(posted.status, 202);
    const postedBody = (await posted.json()) as { message: { id: string; authorName?: string } };
    assert.equal(postedBody.message.authorName, "Алиса");

    const list = await request(`/api/app/rooms/${room.id}/messages?rootOnly=1`);
    assert.equal(list.status, 200);
    const listBody = (await list.json()) as { messages: Array<{ id: string; authorName?: string }> };
    assert.equal(listBody.messages.find((message) => message.id === postedBody.message.id)?.authorName, "Алиса");

    const replied = await request(`/api/app/rooms/${room.id}/messages`, {
      method: "POST",
      body: JSON.stringify({ text: "Ответ владельца", replyToMessageId: postedBody.message.id }),
    });
    assert.equal(replied.status, 202);
    const thread = await request(`/api/app/rooms/${room.id}/messages/${postedBody.message.id}/thread`);
    assert.equal(thread.status, 200);
    const threadBody = (await thread.json()) as {
      root: { authorName?: string };
      replies: Array<{ authorName?: string }>;
    };
    assert.equal(threadBody.root.authorName, "Алиса");
    assert.equal(threadBody.replies[0]?.authorName, "Owner");

    const telegramMessage = store.appendMessage({
      conversationId: room.id,
      role: "user",
      authorType: "telegram",
      authorName: "Гость Telegram",
      content: "Сообщение из Telegram",
    });
    const afterTelegram = await request(`/api/app/rooms/${room.id}/messages?rootOnly=1`);
    const afterTelegramBody = (await afterTelegram.json()) as { messages: Array<{ id: string; authorName?: string }> };
    assert.equal(
      afterTelegramBody.messages.find((message) => message.id === telegramMessage.id)?.authorName,
      "Гость Telegram",
    );
  });

  it("keeps an answer to a thread prompt inside that thread", async () => {
    const owner = store.ensureOwner(OWNER, "Owner");
    const room = store.createRoom({
      tenantId: owner.tenantId,
      spaceId,
      creatorId: owner.id,
      title: "Thread AI room",
      aiMode: "mention_only",
    });
    const rootRes = await request(`/api/app/rooms/${room.id}/messages`, {
      method: "POST",
      body: JSON.stringify({ text: "Кто-нибудь пробовал новый профиль?" }),
    });
    assert.equal(rootRes.status, 202);
    const rootBody = (await rootRes.json()) as { aiTriggered: boolean; message: { id: string } };
    assert.equal(rootBody.aiTriggered, false);

    const replyRes = await request(`/api/app/rooms/${room.id}/messages`, {
      method: "POST",
      body: JSON.stringify({ text: "Гриша, что скажешь?", replyToMessageId: rootBody.message.id }),
    });
    assert.equal(replyRes.status, 202);
    const replyBody = (await replyRes.json()) as { aiTriggered: boolean; turnId?: string; message: { id: string; threadRootId?: string } };
    assert.equal(replyBody.aiTriggered, true);
    assert.equal(replyBody.message.threadRootId, rootBody.message.id);
    assert.ok(replyBody.turnId);
    assert.equal(await runtime.worker.tick(), true);

    const rootTimeline = await roomMessages(room.id);
    assert.ok(rootTimeline.some((message) => message.id === rootBody.message.id));
    assert.equal(rootTimeline.length, 1);

    const thread = await request(`/api/app/rooms/${room.id}/messages/${rootBody.message.id}/thread`);
    assert.equal(thread.status, 200);
    const threadBody = (await thread.json()) as { replies: RoomMessageResponse[] };
    const roles = threadBody.replies.map((message) => message.role);
    assert.deepEqual(roles, ["user", "assistant"]);
    const assistant = threadBody.replies[1]!;
    assert.equal(assistant.threadRootId, rootBody.message.id);
    assert.equal(assistant.replyToMessageId, replyBody.message.id);
  });
});
