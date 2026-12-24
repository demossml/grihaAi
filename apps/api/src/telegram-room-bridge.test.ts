import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime } from "./app/index.js";

const OWNER = "777000555";
const MASTER = Buffer.alloc(32, 44);

describe("room Telegram bridge", () => {
  it("binds a chat, mirrors PWA outbound and accepts idempotent inbound messages", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-tg-room-"));
    process.env.GRISH_AI_HOME = home;
    process.env.GRIHA_ROOM_TELEGRAM_SYNC = "1";
    process.env.GRIHA_ROOM_BRIDGE_TOKEN = "bridge-secret";
    process.env.TELEGRAM_BOT_TOKEN = "bot-token";
    process.env.TELEGRAM_API_BASE = "https://telegram.test";
    const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      requests.push({ url, body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown> });
      return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), { status: 200, headers: { "Content-Type": "application/json" } });
    };
    const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    const runtime = createSecretaryRuntime({
      store,
      fetchImpl,
      config: { enabled: true, devMode: true, ownerTelegramId: OWNER, masterKey: MASTER, voiceDir: path.join(home, "voice") },
    });
    const app = new Hono().route("/api/app", runtime.routes);
    try {
      const login = await app.request("/api/app/auth/dev-login", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      assert.equal(login.status, 200);
      const ownerCookie = login.headers.get("set-cookie")?.split(";")[0] ?? "";
      const spacesRes = await app.request("/api/app/spaces", { headers: { Cookie: ownerCookie } });
      const spaces = (await spacesRes.json()) as { spaces: Array<{ id: string }> };
      const spaceId = spaces.spaces[0]!.id;
      const roomRes = await app.request(`/api/app/spaces/${spaceId}/rooms`, {
        method: "POST",
        headers: { Cookie: ownerCookie, "Content-Type": "application/json" },
        body: JSON.stringify({ title: "Telegram bridge", visibility: "space" }),
      });
      assert.equal(roomRes.status, 201);
      const roomBody = (await roomRes.json()) as { room: { id: string } };
      const room = roomBody.room;

      const bindRes = await app.request(`/api/app/rooms/${room.id}/telegram`, {
        method: "PATCH",
        headers: { Cookie: ownerCookie, "Content-Type": "application/json" },
        body: JSON.stringify({ chatId: "-100123", mode: "both" }),
      });
      assert.equal(bindRes.status, 200);
      const bindBody = (await bindRes.json()) as { binding: { chatId: string; mode: string } };
      assert.equal(bindBody.binding.chatId, "-100123");
      assert.equal(bindBody.binding.mode, "both");

      const post = await app.request(`/api/app/rooms/${room.id}/messages`, {
        method: "POST",
        headers: { Cookie: ownerCookie, "Content-Type": "application/json" },
        body: JSON.stringify({ text: "Привет из PWA", clientMessageId: "pwa-msg-1" }),
      });
      assert.equal(post.status, 202);
      assert.equal(requests.length, 0, "outbound is queued for the worker, not sent in the HTTP request");
      await runtime.worker.tick();
      assert.equal(requests.length, 1);
      assert.match(requests[0]!.url, /\/sendMessage$/);
      assert.equal(requests[0]!.body.chat_id, "-100123");
      assert.equal(requests[0]!.body.text, "Привет из PWA");
      await runtime.worker.tick();
      assert.equal(requests.length, 1, "delivered message is not sent twice");

      const inboundBody = JSON.stringify({
        chatId: "-100123",
        telegramMessageId: "tg-msg-1",
        text: "Привет из Telegram",
        authorName: "Bob",
      });
      const firstInbound = await app.request("/api/app/rooms/bridge/inbound", {
        method: "POST",
        headers: { Authorization: "Bearer bridge-secret", "Content-Type": "application/json" },
        body: inboundBody,
      });
      assert.equal(firstInbound.status, 201);
      const repeatedInbound = await app.request("/api/app/rooms/bridge/inbound", {
        method: "POST",
        headers: { Authorization: "Bearer bridge-secret", "Content-Type": "application/json" },
        body: inboundBody,
      });
      assert.equal(repeatedInbound.status, 201);
      const messagesRes = await app.request(`/api/app/rooms/${room.id}/messages`, { headers: { Cookie: ownerCookie } });
      const messages = (await messagesRes.json()) as { messages: Array<{ content: string; authorType: string }> };
      assert.equal(messages.messages.filter((message) => message.content === "Привет из Telegram").length, 1);
      assert.ok(messages.messages.some((message) => message.content === "Привет из Telegram" && message.authorType === "telegram"));

      const wrongToken = await app.request("/api/app/rooms/bridge/inbound", {
        method: "POST",
        headers: { Authorization: "Bearer wrong", "Content-Type": "application/json" },
        body: inboundBody,
      });
      assert.equal(wrongToken.status, 401);
    } finally {
      store.close();
      delete process.env.GRISH_AI_HOME;
      delete process.env.GRIHA_ROOM_TELEGRAM_SYNC;
      delete process.env.GRIHA_ROOM_BRIDGE_TOKEN;
      delete process.env.TELEGRAM_BOT_TOKEN;
      delete process.env.TELEGRAM_API_BASE;
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
