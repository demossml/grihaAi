import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mirrorTelegramMessageToRoom } from "../../src/services/telegram/RoomMirrorClient.js";

describe("Telegram room mirror client", () => {
  it("posts to the bridge endpoint when enabled", async () => {
    process.env.GRIHA_ROOM_TELEGRAM_SYNC = "1";
    process.env.GRIHA_ROOM_BRIDGE_TOKEN = "bridge";
    process.env.GRIHA_API_URL = "https://api.example.test/";
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      calls.push({ url: String(input), ...(init ? { init } : {}) });
      return new Response(JSON.stringify({ ok: true }), { status: 201 });
    };
    try {
      const ok = await mirrorTelegramMessageToRoom(
        { chatId: "-1001", messageId: "m1", userId: "42", text: "hello", displayName: "Bob" },
        { fetchImpl },
      );
      assert.equal(ok, true);
      assert.equal(calls.length, 1);
      assert.equal(calls[0]!.url, "https://api.example.test/api/app/rooms/bridge/inbound");
      assert.equal(calls[0]!.init?.method, "POST");
      const headers = calls[0]!.init?.headers as Record<string, string>;
      assert.equal(headers.Authorization, "Bearer bridge");
      assert.deepEqual(JSON.parse(String(calls[0]!.init?.body)), {
        chatId: "-1001",
        telegramMessageId: "m1",
        text: "hello",
        authorName: "Bob",
      });
    } finally {
      delete process.env.GRIHA_ROOM_TELEGRAM_SYNC;
      delete process.env.GRIHA_ROOM_BRIDGE_TOKEN;
      delete process.env.GRIHA_API_URL;
    }
  });

  it("is a no-op when the feature flag is off", async () => {
    delete process.env.GRIHA_ROOM_TELEGRAM_SYNC;
    let calls = 0;
    const ok = await mirrorTelegramMessageToRoom(
      { chatId: "-1001", messageId: "m1", userId: "42", text: "hello" },
      { fetchImpl: async () => { calls++; return new Response("{}"); } },
    );
    assert.equal(ok, false);
    assert.equal(calls, 0);
  });
});
