import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore, type SecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";
import { notifyRoomMessage } from "./app/rooms/notifications.js";
import { NotificationDispatcher } from "./app/notifications/dispatcher.js";
import type { NotificationRecord } from "@griha/secretary-core";

const OWNER = "777000333";
const MASTER = Buffer.alloc(32, 44);

describe("room incoming message read state and badge", () => {
  let home = "";
  let store: SecretaryStore;
  let runtime: SecretaryRuntime;
  let app: Hono;
  let ownerCookie = "";
  let ownerId = "";
  let spaceId = "";

  async function request(pathname: string, cookie: string, init: RequestInit = {}): Promise<Response> {
    return app.request(pathname, {
      ...init,
      headers: { Cookie: cookie, ...(init.body && typeof init.body === "string" ? { "Content-Type": "application/json" } : {}), ...(init.headers ?? {}) },
    });
  }

  async function human(role: string, displayName: string): Promise<{ cookie: string; id: string }> {
    const owner = store.getUser(ownerId)!;
    const user = store.createUser({ tenantId: owner.tenantId, displayName, role: role as "admin" | "member" | "employee" });
    const session = store.createSession(user.id);
    return { cookie: `griha_app_session=${session.token}`, id: user.id };
  }

  async function createRoom(cookie: string, title: string, memberIds: string[]): Promise<{ id: string }> {
    const res = await request(`/api/app/spaces/${spaceId}/rooms`, cookie, {
      method: "POST",
      body: JSON.stringify({ title, visibility: "members", memberIds }),
    });
    assert.equal(res.status, 201);
    return ((await res.json()) as { room: { id: string } }).room;
  }

  async function postMessage(cookie: string, roomId: string, body: Record<string, unknown>): Promise<{ message?: { id: string; threadRootId?: string } }> {
    const res = await request(`/api/app/rooms/${roomId}/messages`, cookie, { method: "POST", body: JSON.stringify(body) });
    assert.ok(res.status === 202 || res.status === 201, `unexpected ${res.status}: ${await res.clone().text()}`);
    return (await res.json()) as { message?: { id: string; threadRootId?: string } };
  }

  before(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-read-state-"));
    process.env.GRISH_AI_HOME = home;
    store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    runtime = createSecretaryRuntime({ store, config: { enabled: true, devMode: true, ownerTelegramId: OWNER, masterKey: MASTER } });
    app = new Hono();
    app.route("/api/app", runtime.routes);
    const login = await app.request("/api/app/auth/dev-login", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    ownerCookie = login.headers.get("set-cookie")?.split(";")[0] ?? "";
    ownerId = ((await login.json()) as { user: { id: string } }).user.id;
    const spaces = await request("/api/app/spaces", ownerCookie);
    spaceId = ((await spaces.json()) as { spaces: Array<{ id: string }> }).spaces[0]!.id;
  });

  after(() => {
    store.close();
    delete process.env.GRISH_AI_HOME;
    fs.rmSync(home, { recursive: true, force: true });
  });

  it("tracks per-user unread messages, summary badge and read lifecycle", async () => {
    const b = await human("member", "Recipient");
    const room = await createRoom(ownerCookie, "Read state room", [b.id]);
    await postMessage(ownerCookie, room.id, { text: "Первое входящее" });

    const ownerSummary = (await (await request("/api/app/push/summary", ownerCookie)).json()) as { badgeCount: number; unreadRoomMessages: number };
    assert.equal(ownerSummary.unreadRoomMessages, 0);
    const bSummary = (await (await request("/api/app/push/summary", b.cookie)).json()) as {
      badgeCount: number;
      unreadRoomMessages: number;
      rooms: Array<{ roomId: string; unreadCount: number }>;
    };
    assert.equal(bSummary.unreadRoomMessages, 1);
    assert.equal(bSummary.badgeCount, 1);
    assert.equal(bSummary.rooms.find((item) => item.roomId === room.id)?.unreadCount, 1);

    const notice = store.listNotifications(store.getUser(b.id)!.tenantId, b.id).find((item) => item.kind === "chat" && item.payload.data?.roomId === room.id);
    assert.ok(notice);
    assert.equal(notice?.roomId, room.id);
    assert.ok(notice?.messageId);

    const mark = await request(`/api/app/rooms/${room.id}/read`, b.cookie, { method: "POST", body: JSON.stringify({ source: "room_open" }) });
    assert.equal(mark.status, 200);
    const marked = (await mark.json()) as { summary: { badgeCount: number; unreadMessages: number } };
    assert.equal(marked.summary.badgeCount, 0);
    assert.equal(marked.summary.unreadMessages, 0);
    const afterNotice = store.getNotification(notice!.id);
    assert.ok(afterNotice?.readAt);
    assert.equal(afterNotice?.nextReminderAt, undefined);

    const rooms = (await (await request(`/api/app/spaces/${spaceId}/rooms`, b.cookie)).json()) as { rooms: Array<{ id: string; unreadCount: number }> };
    assert.equal(rooms.rooms.find((item) => item.id === room.id)?.unreadCount, 0);
  });

  it("streams a per-user summary event over /push/events", async () => {
    const b = await human("member", "SSE reader");
    const res = await request("/api/app/push/events", b.cookie);
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") ?? "", /text\/event-stream/);
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    const first = await reader.read();
    assert.match(decoder.decode(first.value), /retry:/);
    const second = await reader.read();
    const chunk = decoder.decode(second.value);
    assert.match(chunk, /event: summary\.updated/);
    assert.match(chunk, /"badgeCount":0/);
    await reader.cancel();
  });

  it("marks a message read by notification click and by thread messageIds without moving room watermark backwards", async () => {
    const b = await human("member", "Click reader");
    const room = await createRoom(ownerCookie, "Thread read room", [b.id]);
    const root = await postMessage(ownerCookie, room.id, { text: "Корень" });
    assert.ok(root.message?.id);
    await request(`/api/app/rooms/${room.id}/read`, b.cookie, { method: "POST", body: "{}" });

    const reply = await postMessage(ownerCookie, room.id, { text: "Ответ в ветке", replyToMessageId: root.message.id });
    assert.ok(reply.message?.id);
    assert.ok(reply.message.threadRootId);
    const before = (await (await request("/api/app/push/summary", b.cookie)).json()) as { badgeCount: number; unreadRoomMessages: number };
    assert.equal(before.unreadRoomMessages, 1);

    const partial = await request(`/api/app/rooms/${room.id}/read`, b.cookie, {
      method: "POST",
      body: JSON.stringify({ messageIds: [reply.message.id], source: "thread_open" }),
    });
    assert.equal(partial.status, 200);
    const afterPartial = (await partial.json()) as { summary: { badgeCount: number } };
    assert.equal(afterPartial.summary.badgeCount, 0);

    const second = await postMessage(ownerCookie, room.id, { text: "Ещё одно" });
    assert.ok(second.message?.id);
    const notice = store
      .listNotifications(store.getUser(b.id)!.tenantId, b.id)
      .find((item) => item.kind === "chat" && item.payload.data?.messageId === second.message?.id);
    assert.ok(notice);
    const readNotice = await request(`/api/app/push/notifications/${notice!.id}/read`, b.cookie, { method: "POST" });
    assert.equal(readNotice.status, 200);
    const afterNotification = (await readNotice.json()) as { badgeCount: number; summary: { unreadMessages: number } };
    assert.equal(afterNotification.badgeCount, 0);
    assert.equal(afterNotification.summary.unreadMessages, 0);
  });

  it("aggregates room push with canonical badgeCount and stops reminders after read", async () => {
    const previousInterval = process.env.GRIHA_PUSH_REMINDER_INTERVAL_MS;
    const previousMax = process.env.GRIHA_PUSH_REMINDER_MAX;
    process.env.GRIHA_PUSH_REMINDER_INTERVAL_MS = "60000";
    process.env.GRIHA_PUSH_REMINDER_MAX = "5";
    try {
      const b = await human("member", "Push recipient");
      const room = await createRoom(ownerCookie, "Push room", [b.id]);
      store.addPushSubscription({
        tenantId: store.getUser(b.id)!.tenantId,
        userId: b.id,
        endpoint: "https://fcm.googleapis.com/fcm/send/read-state",
        p256dh: "p256dh-key-123456",
        auth: "auth-key-123456",
      });
      let clock = new Date("2026-12-28T10:00:00.000Z");
      const sent: Array<NotificationRecord["payload"]> = [];
      const dispatcher = new NotificationDispatcher(
        store,
        { webpush: { async send({ payload }) { sent.push(payload); return { ok: true }; } } },
        () => clock,
      );
      await postMessage(ownerCookie, room.id, { text: "Сообщение для push" });
      await dispatcher.dispatchDue(10);
      assert.equal(sent.length, 1);
      assert.equal(sent[0]?.tag, `room:${room.id}`);
      assert.equal(sent[0]?.data?.badgeCount, 1);
      assert.equal(sent[0]?.data?.roomId, room.id);

      clock = new Date(clock.getTime() + 60_000);
      await dispatcher.dispatchDue(10);
      assert.equal(sent.length, 2);
      assert.equal(sent[1]?.renotify, true);
      assert.equal(sent[1]?.requireInteraction, true);

      const read = await request(`/api/app/rooms/${room.id}/read`, b.cookie, { method: "POST", body: "{}" });
      assert.equal(read.status, 200);
      clock = new Date(clock.getTime() + 60_000);
      await dispatcher.dispatchDue(10);
      assert.equal(sent.length, 2);
    } finally {
      if (previousInterval === undefined) delete process.env.GRIHA_PUSH_REMINDER_INTERVAL_MS;
      else process.env.GRIHA_PUSH_REMINDER_INTERVAL_MS = previousInterval;
      if (previousMax === undefined) delete process.env.GRIHA_PUSH_REMINDER_MAX;
      else process.env.GRIHA_PUSH_REMINDER_MAX = previousMax;
    }
  });

  it("counts assistant room replies as incoming for all participants and rejects outsider read", async () => {
    const b = await human("member", "Assistant reader");
    const outsider = await human("admin", "Outsider");
    const room = await createRoom(ownerCookie, "Assistant room", [b.id]);
    const roomRecord = store.getRoom(room.id, store.getUser(ownerId)!.tenantId)!;
    const saved = store.appendMessage({
      conversationId: room.id,
      role: "assistant",
      authorType: "assistant",
      content: "Ответ Гриши в комнате",
    });
    notifyRoomMessage(store, {
      tenantId: roomRecord.tenantId,
      room: roomRecord,
      message: { ...saved, authorType: "assistant" },
      actorDisplayName: "Гриша",
    });
    const bSummary = (await (await request("/api/app/push/summary", b.cookie)).json()) as { unreadRoomMessages: number; badgeCount: number };
    assert.equal(bSummary.unreadRoomMessages, 1);
    assert.equal(bSummary.badgeCount, 1);
    const ownerSummary = (await (await request("/api/app/push/summary", ownerCookie)).json()) as { unreadRoomMessages: number };
    assert.equal(ownerSummary.unreadRoomMessages, 1);

    const denied = await request(`/api/app/rooms/${room.id}/read`, outsider.cookie, { method: "POST", body: "{}" });
    assert.equal(denied.status, 404);
    const stillUnread = (await (await request("/api/app/push/summary", b.cookie)).json()) as { unreadRoomMessages: number };
    assert.equal(stillUnread.unreadRoomMessages, 1);

    const readAll = await request("/api/app/push/notifications/read-all", b.cookie, { method: "POST", body: "{}" });
    assert.equal(readAll.status, 200);
    const afterAll = (await (await request("/api/app/push/summary", b.cookie)).json()) as { badgeCount: number };
    assert.equal(afterAll.badgeCount, 0);
  });
});
