import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore } from "@griha/secretary-data";
import { getToolCatalogEntry } from "@griha/tool-catalog";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";
import { buildDialogueContext } from "./app/turns/context-builder.js";

const OWNER = "777500101";
const MASTER = Buffer.alloc(32, 101);

describe("secretary cross-room context access (owner opt-in, read-only)", () => {
  let home = "";
  let runtime: SecretaryRuntime;
  let app: Hono;
  let ownerCookie = "";
  let adminCookie = "";
  let ownerId = "";
  let adminId = "";
  let tenantId = "";
  let roomId = "";
  let memberMessageId = "";
  let replyMessageId = "";
  let oldMessageId = "";
  let attachmentId = "";

  async function api(pathname: string, init: RequestInit = {}, cookie = ownerCookie): Promise<Response> {
    return app.request(pathname, {
      ...init,
      headers: {
        Cookie: cookie,
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...(init.headers ?? {}),
      },
    });
  }

  before(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-secretary-rooms-"));
    process.env.GRISH_AI_HOME = home;
    const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    runtime = createSecretaryRuntime({ store, config: { devMode: true, ownerTelegramId: OWNER, masterKey: MASTER } });
    const owner = store.ensureOwner(OWNER, "Owner");
    ownerId = owner.id;
    tenantId = owner.tenantId;
    const admin = store.createUser({ tenantId, displayName: "Админ Комнаты", role: "admin" });
    adminId = admin.id;
    adminCookie = `griha_app_session=${store.createSession(admin.id).token}`;
    app = new Hono();
    app.route("/api/app", runtime.routes);
    const login = await app.request("/api/app/auth/dev-login", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    assert.equal(login.status, 200);
    ownerCookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

    // Owner is intentionally NOT a member of this space/room: cross-room access must come from the owner flag.
    const space = store.createSpace({ tenantId, ownerUserId: admin.id, name: "Ops", kind: "business" });
    const room = store.createRoom({ tenantId, spaceId: space.id, creatorId: admin.id, title: "Маркетинг", visibility: "members", aiMode: "off" });
    roomId = room.id;
    const oldMessage = store.appendMessage({ conversationId: room.id, role: "user", authorId: admin.id, authorType: "user", content: "Старое обсуждение бюджета" });
    oldMessageId = oldMessage.id;
    store.db.prepare(`UPDATE messages SET created_at = ? WHERE id = ?`).run("2025-01-10T10:00:00.000Z", oldMessageId);
    const message = store.appendMessage({ conversationId: room.id, role: "user", authorId: admin.id, authorType: "user", content: "Обсуждали договор аренды склада" });
    memberMessageId = message.id;
    const reply = store.appendMessage({ conversationId: room.id, role: "user", authorId: admin.id, authorType: "user", content: "Прикрепил скан" });
    replyMessageId = reply.id;
    const attachmentPath = path.join(home, "scan.png");
    fs.writeFileSync(attachmentPath, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    const scan = store.createAttachment({
      tenantId,
      userId: admin.id,
      name: "scan.png",
      mime: "image/png",
      kind: "image",
      sizeBytes: 123,
      path: attachmentPath,
      textContent: "ООО Ромашка договор №42 сумма 100500",
      conversationId: room.id,
      messageId: reply.id,
      status: "attached",
    });
    attachmentId = scan.id;
  });

  after(() => {
    runtime.store.close();
    delete process.env.GRISH_AI_HOME;
    fs.rmSync(home, { recursive: true, force: true });
  });

  it("exposes owner-only settings flag and keeps it off by default", async () => {
    const status = await api("/api/app/settings/secretary-access");
    assert.equal(status.status, 200);
    const body = (await status.json()) as { enabled: boolean; available: boolean };
    assert.equal(body.enabled, false);
    assert.equal(body.available, true);

    const forbidden = await api("/api/app/settings/secretary-access", { method: "PATCH", body: JSON.stringify({ enabled: true }) }, adminCookie);
    assert.equal(forbidden.status, 403);
    assert.equal(((await forbidden.json()) as { error?: string }).error, "capability_denied");

    const blocked = await api("/api/app/secretary/rooms");
    assert.equal(blocked.status, 403);
    assert.equal(((await blocked.json()) as { error?: string }).error, "cross_room_access_disabled");

    const enabled = await api("/api/app/settings/secretary-access", { method: "PATCH", body: JSON.stringify({ enabled: true }) });
    assert.equal(enabled.status, 200);
    assert.equal(runtime.store.getSecretaryCrossRoomAccess(ownerId), true);
    const audit = runtime.store.listAudit({ tenantId, action: "settings.secretary_cross_room_access.updated", limit: 10 });
    assert.ok(audit.some((entry) => JSON.stringify(entry).includes("true")));
    assert.equal(runtime.store.getSecretaryCrossRoomAccess(adminId), false);
  });

  it("lists rooms available to the owner even without space membership, tenant-scoped", async () => {
    const res = await api("/api/app/secretary/rooms");
    assert.equal(res.status, 200);
    const body = (await res.json()) as { rooms: Array<{ id: string; title: string; type: string; spaceName?: string; messageCount: number; archived: boolean }> };
    const room = body.rooms.find((item) => item.id === roomId);
    assert.ok(room);
    assert.equal(room?.title, "Маркетинг");
    assert.equal(room?.type, "group");
    assert.equal(room?.spaceName, "Ops");
    assert.equal(room?.messageCount, 3);
    assert.equal(room?.archived, false);
    assert.equal(runtime.store.getSecretaryRoom(roomId, "other-tenant"), null);
    assert.equal(runtime.store.listSecretaryRooms({ tenantId: "other-tenant" }).length, 0);

    const forbidden = await api("/api/app/secretary/rooms", {}, adminCookie);
    assert.equal(forbidden.status, 403);
    assert.equal(((await forbidden.json()) as { error?: string }).error, "capability_denied");
  });

  it("returns room history with author/time/attachments and supports from/to/limit filters", async () => {
    const res = await api(`/api/app/secretary/rooms/${encodeURIComponent(roomId)}/context?limit=10`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { messages: Array<{ id: string; content: string; authorName?: string; createdAt: string; attachments?: Array<{ name: string; hasText: boolean; text?: string; hasOcrText?: boolean }> }>; room: { title: string }; hasMore: boolean };
    assert.equal(body.room.title, "Маркетинг");
    assert.equal(body.messages.length, 3);
    assert.equal(body.messages[0]?.id, oldMessageId);
    assert.equal(body.messages[1]?.id, memberMessageId);
    assert.equal(body.messages[1]?.content, "Обсуждали договор аренды склада");
    assert.equal(body.messages[1]?.authorName, "Админ Комнаты");
    const withAttachment = body.messages[2];
    assert.equal(withAttachment?.attachments?.[0]?.name, "scan.png");
    assert.equal(withAttachment?.attachments?.[0]?.hasText, true);
    assert.equal(withAttachment?.attachments?.[0]?.hasOcrText, true);
    assert.match(withAttachment?.attachments?.[0]?.text ?? "", /Ромашка/);

    const limited = await api(`/api/app/secretary/rooms/${encodeURIComponent(roomId)}/context?limit=1`);
    const limitedBody = (await limited.json()) as { messages: Array<{ id: string }>; hasMore: boolean; nextBefore?: string };
    assert.equal(limitedBody.messages.length, 1);
    assert.notEqual(limitedBody.messages[0]?.id, oldMessageId);
    assert.equal(limitedBody.hasMore, true);
    assert.ok(limitedBody.nextBefore);

    const ranged = await api(`/api/app/secretary/rooms/${encodeURIComponent(roomId)}/context?from=${encodeURIComponent("2025-01-01T00:00:00.000Z")}&to=${encodeURIComponent("2025-01-11T00:00:00.000Z")}`);
    assert.equal(ranged.status, 200);
    const rangedBody = (await ranged.json()) as { messages: Array<{ id: string }> };
    assert.deepEqual(rangedBody.messages.map((item) => item.id), [oldMessageId]);

    const badDate = await api(`/api/app/secretary/rooms/${encodeURIComponent(roomId)}/context?from=not-a-date`);
    assert.equal(badDate.status, 400);
    const missing = await api(`/api/app/secretary/rooms/room-missing/context`);
    assert.equal(missing.status, 404);
    const audit = runtime.store.listAudit({ tenantId, action: "secretary.room_context.read", limit: 10 });
    assert.ok(audit.some((entry) => JSON.stringify(entry).includes(roomId)));
  });

  it("searches room messages and attachment OCR text across accessible rooms", async () => {
    const byAttachment = await api("/api/app/secretary/rooms/search?q=" + encodeURIComponent("ромашка"));
    assert.equal(byAttachment.status, 200);
    const attachmentBody = (await byAttachment.json()) as { results: Array<{ matchedIn: string; room: { id: string; title: string }; message: { content: string; attachments?: Array<{ name: string }> }; snippet: string }> };
    assert.equal(attachmentBody.results.length, 1);
    assert.equal(attachmentBody.results[0]?.room.id, roomId);
    assert.equal(attachmentBody.results[0]?.matchedIn, "attachment");
    assert.match(attachmentBody.results[0]?.snippet ?? "", /Ромашка/);

    const byText = await api("/api/app/secretary/rooms/search?q=" + encodeURIComponent("ДОГОВОР"));
    const textBody = (await byText.json()) as { results: Array<{ matchedIn: string }> };
    assert.ok(textBody.results.length >= 1);
    assert.equal(textBody.results.some((item) => item.matchedIn === "text" || item.matchedIn === "both"), true);

    const scoped = await api("/api/app/secretary/rooms/search?q=" + encodeURIComponent("бюджета") + `&roomId=${encodeURIComponent(roomId)}&from=${encodeURIComponent("2025-01-01T00:00:00.000Z")}&to=${encodeURIComponent("2025-01-11T00:00:00.000Z")}`);
    assert.equal(scoped.status, 200);
    const scopedBody = (await scoped.json()) as { results: Array<{ message: { id: string } }> };
    assert.equal(scopedBody.results[0]?.message.id, oldMessageId);

    const otherRoom = await api("/api/app/secretary/rooms/search?q=бюджета&roomId=room-missing");
    assert.equal(otherRoom.status, 404);
    const badRange = await api(
      "/api/app/secretary/rooms/search?q=бюджета" +
      `&from=${encodeURIComponent("2025-01-11T00:00:00.000Z")}&to=${encodeURIComponent("2025-01-01T00:00:00.000Z")}`,
    );
    assert.equal(badRange.status, 400);
    const forbidden = await api("/api/app/secretary/rooms/search?q=договор", {}, adminCookie);
    assert.equal(forbidden.status, 403);
    const audit = runtime.store.listAudit({ tenantId, action: "secretary.room_context.search", limit: 10 });
    assert.ok(audit.length >= 1);
  });

  it("returns attachment text for a room message and hides deleted/missing messages", async () => {
    const res = await api(`/api/app/secretary/rooms/${encodeURIComponent(roomId)}/messages/${encodeURIComponent(replyMessageId)}/media`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { attachments: Array<{ name: string; hasText: boolean; ocrText: string | null; text: string | null; textSource: string }> };
    assert.equal(body.attachments.length, 1);
    assert.equal(body.attachments[0]?.name, "scan.png");
    assert.equal(body.attachments[0]?.hasText, true);
    assert.equal(body.attachments[0]?.ocrText, "ООО Ромашка договор №42 сумма 100500");
    assert.equal(body.attachments[0]?.textSource, "extracted_text");
    const missing = await api(`/api/app/secretary/rooms/${encodeURIComponent(roomId)}/messages/msg-missing/media`);
    assert.equal(missing.status, 404);

    // Owner with the flag can download a room attachment without space membership.
    runtime.store.setSecretaryCrossRoomAccess(ownerId, true);
    const download = await api(`/api/app/attachments/${encodeURIComponent(attachmentId)}`);
    assert.equal(download.status, 200);
    assert.deepEqual(Buffer.from(await download.arrayBuffer()), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    const mediaAudit = runtime.store.listAudit({ tenantId, action: "secretary.room_context.media", limit: 20 });
    assert.ok(mediaAudit.some((entry) => JSON.stringify(entry).includes("attachment_download")));
    runtime.store.setSecretaryCrossRoomAccess(ownerId, false);
    const blockedDownload = await api(`/api/app/attachments/${encodeURIComponent(attachmentId)}`);
    assert.equal(blockedDownload.status, 404);
    runtime.store.setSecretaryCrossRoomAccess(ownerId, true);
  });

  it("executes room tools through the worker as read-only external data with permission guards", async () => {
    const worker = runtime.worker as unknown as { executeTool: (turn: unknown, name: string, args: Record<string, unknown>) => Promise<Record<string, unknown>> };
    const conv = runtime.store.createConversation({ tenantId, userId: ownerId, channel: "pwa", title: "Owner personal" });
    const turn = runtime.store.createTurn({ conversationId: conv.id, userId: ownerId, tenantId, channel: "pwa", idempotencyKey: "secretary-room-tools" }).turn;
    const listed = await worker.executeTool(turn, "room_list", {});
    assert.equal(listed.ok, true);
    assert.ok((listed.rooms as Array<{ id: string }>).some((room) => room.id === roomId));
    assert.ok((listed.rooms as Array<{ title: string }>).every((room) => room.title.includes("<external_content")));
    const history = await worker.executeTool(turn, "room_history", { roomId, limit: 10 });
    assert.equal(history.ok, true);
    const messages = history.messages as Array<{ content: string }>;
    assert.ok(messages.some((message) => message.content.includes("external_content")));
    assert.ok(messages.some((message) => message.content.includes("Обсуждали договор")));
    const searched = await worker.executeTool(turn, "room_search", { query: "Ромашка" });
    assert.equal(searched.ok, true);
    assert.equal((searched.results as Array<{ matchedIn: string }>)[0]?.matchedIn, "attachment");
    const badRange = await worker.executeTool(turn, "room_search", {
      query: "договор",
      from: "2025-01-11T00:00:00.000Z",
      to: "2025-01-01T00:00:00.000Z",
    });
    assert.deepEqual(badRange, { ok: false, error: "validation_error" });
    const badRoomId = await worker.executeTool(turn, "room_search", { query: "договор", roomId: 123 });
    assert.deepEqual(badRoomId, { ok: false, error: "validation_error" });

    // Cross-room tools must not surface in shared/group conversations.
    const sharedConv = runtime.store.createConversation({ tenantId, userId: ownerId, channel: "pwa", kind: "group", title: "Shared room" });
    const sharedTurn = runtime.store.createTurn({ conversationId: sharedConv.id, userId: ownerId, tenantId, channel: "pwa", idempotencyKey: "secretary-room-tools-shared" }).turn;
    const sharedDenied = await worker.executeTool(sharedTurn, "room_list", {});
    assert.deepEqual(sharedDenied, { ok: false, error: "cross_room_tools_private_only" });

    const beforeMessages = runtime.store.listMessages(roomId, { limit: 100 }).length;
    runtime.store.setSecretaryCrossRoomAccess(ownerId, false);
    const disabled = await worker.executeTool(turn, "room_history", { roomId });
    assert.deepEqual(disabled, { ok: false, error: "cross_room_access_disabled" });
    runtime.store.setSecretaryCrossRoomAccess(ownerId, true);

    const adminTurn = runtime.store.createTurn({ conversationId: conv.id, userId: adminId, tenantId, channel: "pwa", idempotencyKey: "secretary-room-tools-admin" }).turn;
    const denied = await worker.executeTool(adminTurn, "room_list", {});
    assert.deepEqual(denied, { ok: false, error: "capability_denied" });
    assert.equal(runtime.store.listMessages(roomId, { limit: 100 }).length, beforeMessages, "tools must stay read-only");
  });

  it("advertises room tools in the owner dialogue context only when the flag is enabled", () => {
    const owner = runtime.store.getUser(ownerId)!;
    const conv = runtime.store.createConversation({ tenantId, userId: ownerId, channel: "pwa", title: "Owner room tools context" });
    const turn = runtime.store.createTurn({ conversationId: conv.id, userId: ownerId, tenantId, channel: "pwa", idempotencyKey: "secretary-room-context-advert" }).turn;
    runtime.store.setSecretaryCrossRoomAccess(ownerId, true);
    const enabled = buildDialogueContext({ store: runtime.store, turn, user: owner, userMessage: "Что писали в комнате Маркетинг про договор?" });
    assert.ok(enabled.advertisedToolNames.includes("room_history"), `expected room_history in ${enabled.advertisedToolNames.join(",")}`);
    assert.ok(enabled.advertisedToolNames.includes("room_list"));
    assert.ok(enabled.messages.some((message) => String(message.content).includes("Владелец разрешил доступ к контексту комнат")));

    const sharedConv = runtime.store.createConversation({ tenantId, userId: ownerId, channel: "pwa", visibility: "shared", title: "Shared context" });
    const sharedTurn = runtime.store.createTurn({ conversationId: sharedConv.id, userId: ownerId, tenantId, channel: "pwa", idempotencyKey: "secretary-room-context-advert-shared" }).turn;
    const shared = buildDialogueContext({ store: runtime.store, turn: sharedTurn, user: owner, userMessage: "Что писали в комнате Маркетинг про договор?" });
    assert.equal(shared.advertisedToolNames.some((name) => name.startsWith("room_")), false);
    assert.equal(shared.messages.some((message) => String(message.content).includes("Владелец разрешил доступ к контексту комнат")), false);

    runtime.store.setSecretaryCrossRoomAccess(ownerId, false);
    const disabled = buildDialogueContext({ store: runtime.store, turn, user: owner, userMessage: "Что писали в комнате Маркетинг про договор?" });
    assert.equal(disabled.advertisedToolNames.some((name) => name.startsWith("room_")), false);
  });

  it("paginates room history without gaps when messages share the same timestamp", async () => {
    runtime.store.setSecretaryCrossRoomAccess(ownerId, true);
    const space = runtime.store.createSpace({ tenantId, ownerUserId: adminId, name: "Pagination Space", kind: "business" });
    const room = runtime.store.createRoom({ tenantId, spaceId: space.id, creatorId: adminId, title: "Pagination Room", visibility: "members", aiMode: "off" });
    const sameInstant = "2025-02-01T12:00:00.000Z";
    const created = [0, 1, 2].map((index) =>
      runtime.store.appendMessage({
        conversationId: room.id,
        role: "user",
        authorId: adminId,
        authorType: "user",
        content: `same time ${index}`,
      }),
    );
    for (const message of created) {
      runtime.store.db.prepare(`UPDATE messages SET created_at = ? WHERE id = ?`).run(sameInstant, message.id);
    }
    const first = await api(`/api/app/secretary/rooms/${encodeURIComponent(room.id)}/context?limit=2`);
    assert.equal(first.status, 200);
    const firstBody = (await first.json()) as { messages: Array<{ id: string }>; hasMore: boolean; nextBefore?: string; nextBeforeId?: string };
    assert.equal(firstBody.messages.length, 2);
    assert.equal(firstBody.hasMore, true);
    assert.equal(firstBody.nextBefore, sameInstant);
    assert.ok(firstBody.nextBeforeId);
    const second = await api(
      `/api/app/secretary/rooms/${encodeURIComponent(room.id)}/context?limit=2` +
      `&before=${encodeURIComponent(firstBody.nextBefore ?? "")}&beforeId=${encodeURIComponent(firstBody.nextBeforeId ?? "")}`,
    );
    assert.equal(second.status, 200);
    const secondBody = (await second.json()) as { messages: Array<{ id: string }>; hasMore: boolean };
    assert.equal(secondBody.messages.length, 1);
    assert.equal(secondBody.hasMore, false);
    const seen = new Set([...firstBody.messages, ...secondBody.messages].map((message) => message.id));
    assert.equal(seen.size, 3);
  });

  it("declares room tools as read-only owner-only catalog entries", () => {
    for (const name of ["room_list", "room_history", "room_search"]) {
      const entry = getToolCatalogEntry(name);
      assert.ok(entry, name);
      assert.equal(entry?.ownerOnly, true, name);
      assert.equal(entry?.write, false, name);
      assert.equal(entry?.risk, "low", name);
    }
  });
});
