import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime } from "./app/index.js";

const OWNER_TG = "777000111";

async function setup(env: Record<string, string> = {}): Promise<{
  home: string;
  store: ReturnType<typeof openSecretaryStore>;
  app: Hono;
  cookie: string;
  ownerId: string;
  cleanup: () => void;
}> {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-sse-"));
  process.env.GRISH_AI_HOME = home;
  for (const [key, value] of Object.entries(env)) process.env[key] = value;
  const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
  const runtime = createSecretaryRuntime({ store, config: { enabled: true, devMode: true, ownerTelegramId: OWNER_TG, masterKey: Buffer.alloc(32, 22), voiceDir: path.join(home, "voice") } });
  const app = new Hono().route("/api/app", runtime.routes);
  const login = await app.request("/api/app/auth/dev-login", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  const body = (await login.json()) as { user: { id: string } };
  return {
    home,
    store,
    app,
    cookie,
    ownerId: body.user.id,
    cleanup: () => {
      delete process.env.GRIHA_APP_MAX_SSE_PER_USER;
      store.close();
      delete process.env.GRISH_AI_HOME;
      fs.rmSync(home, { recursive: true, force: true });
    },
  };
}

function readWithTimeout(reader: ReadableStreamDefaultReader<Uint8Array>, ms: number): Promise<string> {
  const decoder = new TextDecoder();
  return new Promise<string>((resolve) => {
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      resolve("");
    }, ms);
    void reader.read().then((chunk) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(chunk.done ? "" : decoder.decode(chunk.value));
    });
  });
}

describe("SSE push delivery and stream limits (R-26)", () => {
  it("delivers a new event to a subscriber much faster than the old 100 ms poll burst", async () => {
    const ctx = await setup();
    try {
      const conv = ctx.store.createConversation({ tenantId: ctx.store.getUser(ctx.ownerId)!.tenantId, userId: ctx.ownerId, channel: "pwa", title: "SSE push" });
      const tenantId = ctx.store.getUser(ctx.ownerId)!.tenantId;
      const turn = ctx.store.createTurn({ conversationId: conv.id, userId: ctx.ownerId, tenantId, channel: "pwa", idempotencyKey: "sse-push-1" }).turn;
      ctx.store.appendEvent(turn.id, "turn.queued", {});
      const res = await ctx.app.request(`/api/app/chat/turns/${turn.id}/stream`, { headers: { Cookie: ctx.cookie } });
      assert.equal(res.status, 200);
      const reader = res.body!.getReader();
      // Drain the initial retry + queued event.
      await readWithTimeout(reader, 500);
      const queued = await readWithTimeout(reader, 200);
      assert.ok(queued.includes("turn.queued") || queued.includes("id:"));

      const appendAt = Date.now();
      ctx.store.appendEvent(turn.id, "message.delta", { text: "пуш" });
      const received = await readWithTimeout(reader, 400);
      const elapsed = Date.now() - appendAt;
      assert.ok(received.includes("message.delta"), `expected pushed delta, got: ${received.slice(0, 200)}`);
      assert.ok(received.includes("пуш"));
      assert.ok(elapsed < 200, `push should arrive quickly, took ${elapsed} ms`);
      await reader.cancel();
    } finally {
      ctx.cleanup();
    }
  });

  it("closes room SSE and does not deliver events after membership revocation", async () => {
    const ctx = await setup();
    try {
      const owner = ctx.store.getUser(ctx.ownerId)!;
      const tenantId = owner.tenantId;
      const member = ctx.store.createUser({ tenantId, displayName: "SSE revoked member", role: "employee" });
      const session = ctx.store.createSession(member.id);
      const memberCookie = `griha_app_session=${session.token}`;
      const space = ctx.store.listSpacesForUser(tenantId, owner.id)[0]!;
      const room = ctx.store.createRoom({
        tenantId,
        spaceId: space.id,
        creatorId: owner.id,
        title: "SSE revocation",
        visibility: "members",
        memberIds: [member.id],
      });
      const res = await ctx.app.request(`/api/app/rooms/${room.id}/events`, { headers: { Cookie: memberCookie } });
      assert.equal(res.status, 200);
      const reader = res.body!.getReader();
      await readWithTimeout(reader, 300);
      ctx.store.removeRoomMember({ roomId: room.id, tenantId, actorId: owner.id, userId: member.id });
      ctx.store.appendMessage({ conversationId: room.id, role: "user", authorId: owner.id, content: "after-revoke-secret" });
      const text = `${await readWithTimeout(reader, 800)}${await readWithTimeout(reader, 200)}`;
      assert.ok(text.includes("room.access_revoked"), text);
      assert.equal(text.includes("after-revoke-secret"), false);
      await reader.cancel().catch(() => undefined);
    } finally {
      ctx.cleanup();
    }
  });

  it("does not poll the DB every 100 ms for idle subscribers", async () => {
    const ctx = await setup();
    const readers: Array<ReadableStreamDefaultReader<Uint8Array>> = [];
    try {
      const tenantId = ctx.store.getUser(ctx.ownerId)!.tenantId;
      const conv = ctx.store.createConversation({ tenantId, userId: ctx.ownerId, channel: "pwa", title: "SSE idle" });
      const turn = ctx.store.createTurn({ conversationId: conv.id, userId: ctx.ownerId, tenantId, channel: "pwa", idempotencyKey: "sse-idle-1" }).turn;
      ctx.store.appendEvent(turn.id, "turn.queued", {});

      let listEventsCalls = 0;
      const original = ctx.store.listEvents.bind(ctx.store);
      (ctx.store as unknown as { listEvents: typeof ctx.store.listEvents }).listEvents = ((...args: Parameters<typeof ctx.store.listEvents>) => {
        listEventsCalls++;
        return original(...args);
      }) as typeof ctx.store.listEvents;

      const subscribers = 20;
      for (let i = 0; i < subscribers; i++) {
        const res = await ctx.app.request(`/api/app/chat/turns/${turn.id}/stream`, { headers: { Cookie: ctx.cookie } });
        if (res.status === 429) break; // per-user limit reached (default 5)
        readers.push(res.body!.getReader());
      }
      // Wait 300 ms of idle time (the old loop polled every 100 ms → ~3x subscribers queries).
      await new Promise((resolve) => setTimeout(resolve, 300));
      assert.ok(readers.length >= 1);
      // Each subscriber does one initial query, then sleeps (500 ms idle fallback) unless woken.
      assert.ok(listEventsCalls <= subscribers * 2, `idle polling should be minimal, got ${listEventsCalls} listEvents calls for ${subscribers} subscribers`);
    } finally {
      for (const reader of readers) await reader.cancel().catch(() => undefined);
      ctx.cleanup();
    }
  });

  it("limits /chat/:id/events connections per user", async () => {
    const ctx = await setup({ GRIHA_APP_MAX_SSE_PER_USER: "2" });
    try {
      const tenantId = ctx.store.getUser(ctx.ownerId)!.tenantId;
      const conv = ctx.store.createConversation({ tenantId, userId: ctx.ownerId, channel: "pwa", kind: "group", title: "SSE limit" });
      const readers: Array<ReadableStreamDefaultReader<Uint8Array>> = [];
      for (let i = 0; i < 2; i++) {
        const res = await ctx.app.request(`/api/app/chat/${conv.id}/events`, { headers: { Cookie: ctx.cookie } });
        assert.equal(res.status, 200);
        readers.push(res.body!.getReader());
        // Give the stream a moment to register in the active map.
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      const third = await ctx.app.request(`/api/app/chat/${conv.id}/events`, { headers: { Cookie: ctx.cookie } });
      assert.equal(third.status, 429);
      const thirdBody = (await third.json()) as { error: string };
      assert.equal(thirdBody.error, "too_many_streams");
      for (const reader of readers) await reader.cancel().catch(() => undefined);
    } finally {
      ctx.cleanup();
    }
  });
  it("stream sends stream.truncated before closing when the budget is exhausted", async () => {
    const ctx = await setup();
    try {
      const owner = ctx.store.getUser(ctx.ownerId)!;
      const conv = ctx.store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", title: "SSE budget" });
      const turn = ctx.store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "sse-budget-1" }).turn;
      for (let i = 0; i < 5001; i++) ctx.store.appendEvent(turn.id, "message.delta", { text: "x" });
      const res = await ctx.app.request(`/api/app/chat/turns/${turn.id}/stream?afterSeq=0`, { headers: { Cookie: ctx.cookie } });
      assert.equal(res.status, 200);
      const body = await res.text();
      const marker = "event: stream.truncated\ndata: ";
      const markerIndex = body.lastIndexOf(marker);
      assert.ok(markerIndex >= 0, "budget exhaustion must emit stream.truncated");
      const after = body.slice(markerIndex + marker.length);
      const dataLine = after.split("\n")[0] ?? "";
      assert.equal(JSON.parse(dataLine).lastSeq, 5000);
      const tail = body.slice(body.lastIndexOf("event:"));
      assert.ok(tail.startsWith("event: stream.truncated"), "stream.truncated must be the last event before close");
    } finally {
      ctx.cleanup();
    }
  });

  it("room SSE replays no history when the client passes afterSeq", async () => {
    const ctx = await setup();
    try {
      const owner = ctx.store.getUser(ctx.ownerId)!;
      const tenantId = owner.tenantId;
      const space = ctx.store.listSpacesForUser(tenantId, owner.id)[0]!;
      const room = ctx.store.createRoom({
        tenantId,
        spaceId: space.id,
        creatorId: owner.id,
        title: "SSE afterSeq",
        visibility: "members",
        memberIds: [owner.id],
      });
      ctx.store.appendMessage({ conversationId: room.id, role: "user", authorId: owner.id, content: "first" });
      ctx.store.appendMessage({ conversationId: room.id, role: "user", authorId: owner.id, content: "second" });

      const full = await ctx.app.request(`/api/app/rooms/${room.id}/events`, { headers: { Cookie: ctx.cookie } });
      assert.equal(full.status, 200);
      const fullReader = full.body!.getReader();
      const history = (await readWithTimeout(fullReader, 400)) + (await readWithTimeout(fullReader, 400));
      assert.ok(history.includes("message.created"), `expected history replay without afterSeq, got: ${history.slice(0, 200)}`);
      await fullReader.cancel().catch(() => undefined);

      const tail = await ctx.app.request(`/api/app/rooms/${room.id}/events?afterSeq=999`, { headers: { Cookie: ctx.cookie } });
      assert.equal(tail.status, 200);
      const tailReader = tail.body!.getReader();
      const afterCursor = (await readWithTimeout(tailReader, 400)) + (await readWithTimeout(tailReader, 400));
      assert.equal(afterCursor.includes("message.created"), false, `afterSeq must suppress history replay, got: ${afterCursor.slice(0, 200)}`);
      await tailReader.cancel().catch(() => undefined);
    } finally {
      ctx.cleanup();
    }
  });

});
