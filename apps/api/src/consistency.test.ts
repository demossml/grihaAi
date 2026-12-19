import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore } from "@griha/secretary-data";
import { detectGrishaAddress } from "@griha/secretary-core";
import { createSecretaryRuntime } from "./app/index.js";
import { buildDialogueContext } from "./app/turns/context-builder.js";
import { resolveSecretaryConfig } from "./app/config.js";
import { ProviderService } from "./app/providers/service.js";
import { TurnWorker } from "./app/turns/worker.js";

const OWNER_TG = "777000111";

async function setup(): Promise<{ home: string; store: ReturnType<typeof openSecretaryStore>; app: Hono; cookie: string; cleanup: () => void }> {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-consistency-"));
  process.env.GRISH_AI_HOME = home;
  const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
  const runtime = createSecretaryRuntime({ store, config: { enabled: true, devMode: true, ownerTelegramId: OWNER_TG, masterKey: Buffer.alloc(32, 91), voiceDir: path.join(home, "voice") } });
  const app = new Hono().route("/api/app", runtime.routes);
  const login = await app.request("/api/app/auth/dev-login", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  return {
    home,
    store,
    app,
    cookie,
    cleanup: () => {
      store.close();
      delete process.env.GRISH_AI_HOME;
      fs.rmSync(home, { recursive: true, force: true });
    },
  };
}

describe("business-logic consistency (R-36)", () => {
  it("recognises Гриша? and Гриша. as addressing and ignores words like Гришечка", () => {
    for (const text of ["Гриша?", "Гриша.", "Гриша, привет", "гриша!", "Гриша", "@griha hi", "Гриш, сделай"]) {
      assert.equal(detectGrishaAddress(text).addressed, true, `should be addressed: ${text}`);
    }
    for (const text of ["Гришечка, привет", "привет Гриша", "игриша", "Гриша2"]) {
      assert.equal(detectGrishaAddress(text).addressed, false, `should not be addressed: ${text}`);
    }
    assert.equal(detectGrishaAddress("Гриша, привет").cleaned, "привет");
    assert.equal(detectGrishaAddress("Гриша?").cleaned, "Гриша?");
  });

  it("lets members of a shared conversation read an attachment attached there, but not strangers", async () => {
    const ctx = await setup();
    try {
      const owner = ctx.store.getUserByTelegramId(OWNER_TG)!;
      const member = ctx.store.createUser({ tenantId: owner.tenantId, telegramId: "777000444", displayName: "Member", role: "employee" });
      const stranger = ctx.store.createUser({ tenantId: owner.tenantId, telegramId: "777000445", displayName: "Stranger", role: "employee" });
      const conv = ctx.store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", kind: "group", title: "Shared" });
      ctx.store.addConversationMember({ conversationId: conv.id, tenantId: owner.tenantId, userId: member.id, role: "editor" });

      const filePath = path.join(ctx.home, "report.txt");
      fs.writeFileSync(filePath, "hello");
      const attachment = ctx.store.createAttachment({ tenantId: owner.tenantId, userId: owner.id, name: "report.txt", mime: "text/plain", kind: "text", sizeBytes: 5, path: filePath });
      ctx.store.appendMessage({
        conversationId: conv.id,
        role: "user",
        authorId: owner.id,
        content: "смотри файл",
        attachments: [{ id: attachment.id, kind: "text", mime: "text/plain", url: `/api/app/attachments/${attachment.id}`, name: "report.txt", sizeBytes: 5 }],
      });

      const memberSession = ctx.store.createSession(member.id);
      const memberRes = await ctx.app.request(`/api/app/attachments/${attachment.id}`, { headers: { Cookie: `griha_app_session=${memberSession.token}` } });
      assert.equal(memberRes.status, 200, "conversation member can download the shared attachment");
      assert.equal(await memberRes.text(), "hello");

      const strangerSession = ctx.store.createSession(stranger.id);
      const strangerRes = await ctx.app.request(`/api/app/attachments/${attachment.id}`, { headers: { Cookie: `griha_app_session=${strangerSession.token}` } });
      assert.equal(strangerRes.status, 404, "a user outside the conversation cannot read it");
      assert.equal(ctx.store.canAccessAttachment(attachment.id, owner.tenantId, stranger.id), false);
      assert.equal(ctx.store.canAccessAttachment(attachment.id, owner.tenantId, member.id), true);
    } finally {
      ctx.cleanup();
    }
  });

  it("shows a key hint derived from the plaintext key, not from ciphertext", async () => {
    const ctx = await setup();
    try {
      const created = await ctx.app.request("/api/app/providers", {
        method: "POST",
        headers: { Cookie: ctx.cookie, "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "deepseek", apiKey: "sk-plaintext-key-9876xyz" }),
      });
      assert.equal(created.status, 200);
      const body = (await created.json()) as { provider: { keyHint?: string; hasApiKey: boolean } };
      assert.equal(body.provider.hasApiKey, true);
      assert.equal(body.provider.keyHint, "••••6xyz");
    } finally {
      ctx.cleanup();
    }
  });

  it("revokes a single session without logging out the others", async () => {
    const ctx = await setup();
    try {
      const owner = ctx.store.getUserByTelegramId(OWNER_TG)!;
      const sessionA = ctx.store.createSession(owner.id);
      const sessionB = ctx.store.createSession(owner.id);
      assert.equal(ctx.store.listSessions(owner.id).length, 3, "dev-login session + A + B");
      const res = await ctx.app.request(`/api/app/auth/sessions/${sessionB.session.id}/revoke`, {
        method: "POST",
        headers: { Cookie: `griha_app_session=${sessionA.token}` },
      });
      assert.equal(res.status, 200);
      assert.equal(ctx.store.getSession(sessionB.token), null, "revoked session is gone");
      assert.ok(ctx.store.getSession(sessionA.token), "the calling session stays valid");
      const me = await ctx.app.request("/api/app/me", { headers: { Cookie: `griha_app_session=${sessionA.token}` } });
      assert.equal(me.status, 200);
      const again = await ctx.app.request(`/api/app/auth/sessions/${sessionB.session.id}/revoke`, {
        method: "POST",
        headers: { Cookie: `griha_app_session=${sessionA.token}` },
      });
      assert.equal(again.status, 404);
    } finally {
      ctx.cleanup();
    }
  });

  it("excludes ambient group messages when passiveContext=false", () => {
    const store = openSecretaryStore(":memory:");
    try {
      const owner = store.ensureOwner(OWNER_TG, "Owner");
      const conv = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", kind: "group", passiveContext: false, title: "Quiet" });
      store.appendMessage({ conversationId: conv.id, role: "user", authorId: "someone-else", content: "Флуд коллег" });
      store.appendMessage({ conversationId: conv.id, role: "assistant", authorId: "grisha", content: "Ответ Гриши" });
      store.appendMessage({ conversationId: conv.id, role: "user", authorId: owner.id, content: "Моё сообщение" });
      const turn = store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "passive-1" }).turn;
      const ctx = buildDialogueContext({ store, turn, user: owner, userMessage: "Что пишут?" });
      const historyText = ctx.messages.filter((m) => m.role === "user" || m.role === "assistant").map((m) => m.content).join("\n");
      assert.equal(historyText.includes("Флуд коллег"), false, "ambient messages from others are excluded");
      assert.ok(historyText.includes("Ответ Гриши"));
      assert.ok(historyText.includes("Моё сообщение"), "own messages stay in context");

      // passiveContext=true (default) keeps everything.
      const loud = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", kind: "group", title: "Loud" });
      store.appendMessage({ conversationId: loud.id, role: "user", authorId: "someone-else", content: "Флуд коллег" });
      const turn2 = store.createTurn({ conversationId: loud.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "passive-2" }).turn;
      const ctx2 = buildDialogueContext({ store, turn: turn2, user: owner, userMessage: "Что пишут?" });
      assert.ok(ctx2.messages.some((m) => m.content.includes("Флуд коллег")));
    } finally {
      store.close();
    }
  });

  it("runs the legacy shared→group migration only once via schema_meta", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-meta-"));
    const dbPath = path.join(home, "secretary.sqlite");
    try {
      const first = openSecretaryStore(dbPath);
      const owner = first.ensureOwner(OWNER_TG, "Owner");
      first.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", title: "Shared legacy" });
      first.close();
      const second = openSecretaryStore(dbPath);
      try {
        const db = (second as unknown as { db: { prepare: (sql: string) => { all: (...args: unknown[]) => Array<Record<string, unknown>>; run: (...args: unknown[]) => unknown } } }).db;
        const rows = db.prepare("SELECT key, value FROM schema_meta WHERE key = 'migration.shared_to_group_v1'").all();
        assert.equal(rows.length, 1);
        assert.equal(rows[0]?.value, "done");
        // Re-opening keeps the marker (no repeated global UPDATE).
        db.prepare("UPDATE schema_meta SET value = 'keep' WHERE key = 'migration.shared_to_group_v1'").run();
      } finally {
        second.close();
      }
      const third = openSecretaryStore(dbPath);
      try {
        const db = (third as unknown as { db: { prepare: (sql: string) => { get: (...args: unknown[]) => Record<string, unknown> | undefined } } }).db;
        const row = db.prepare("SELECT value FROM schema_meta WHERE key = 'migration.shared_to_group_v1'").get();
        assert.equal(row?.value, "keep", "migration must not re-run on later starts");
      } finally {
        third.close();
      }
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("assistant reply linking (R-33)", () => {
  it("the assistant message points at the user message of its turn", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-reply-"));
    process.env.GRISH_AI_HOME = home;
    const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    try {
      const owner = store.ensureOwner(OWNER_TG, "Owner");
      const config = resolveSecretaryConfig({ enabled: true, devMode: true, ownerTelegramId: OWNER_TG, masterKey: Buffer.alloc(32, 91), voiceDir: path.join(home, "voice") });
      const encoder = new TextEncoder();
      const body = `data: ${JSON.stringify({ choices: [{ delta: { content: "Ответ Гриши." } }] })}\n\ndata: ${JSON.stringify({ usage: { prompt_tokens: 10, completion_tokens: 3 } })}\n\ndata: [DONE]\n\n`;
      const fetchImpl: typeof fetch = async () => new Response(new ReadableStream({ start(c) { c.enqueue(encoder.encode(body)); c.close(); } }), { status: 200, headers: { "Content-Type": "text/event-stream" } });
      const providers = new ProviderService(store, config, fetchImpl);
      providers.create(owner, { kind: "deepseek", apiKey: "sk-test" });
      const worker = new TurnWorker(store, providers);
      const conv = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", title: "Reply" });
      const turn = store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "reply-1" }).turn;
      const userMessage = store.appendMessage({ conversationId: conv.id, turnId: turn.id, role: "user", authorId: owner.id, content: "Привет, Гриша" });
      assert.equal(await worker.tick(), true);
      const messages = store.listMessages(conv.id, { limit: 10 });
      const reply = messages.find((m) => m.role === "assistant");
      assert.ok(reply);
      assert.equal(reply?.replyToMessageId, userMessage.id, "assistant reply quotes the user message");
    } finally {
      store.close();
      delete process.env.GRISH_AI_HOME;
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
