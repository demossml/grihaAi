import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime } from "./app/index.js";

const OWNER = "777000111";
const MASTER = Buffer.alloc(32, 11);
let home = "";
let runtime: ReturnType<typeof createSecretaryRuntime>;
let app: Hono;
let cookie = "";

async function authed(pathname: string, init: RequestInit = {}): Promise<Response> {
  return app.request(pathname, {
    ...init,
    headers: {
      Cookie: cookie,
      ...(init.body && typeof init.body === "string" ? { "Content-Type": "application/json" } : {}),
      ...(init.headers ?? {}),
    },
  });
}

function cookieFrom(res: Response): string {
  const value = res.headers.get("set-cookie");
  assert.ok(value);
  return value.split(";")[0] ?? value;
}

before(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-features-"));
  process.env.GRISH_AI_HOME = home;
  const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
  runtime = createSecretaryRuntime({
    store,
    config: { enabled: true, devMode: true, ownerTelegramId: OWNER, masterKey: MASTER, appBaseUrl: "https://app.example.com/app" },
    now: () => new Date("2026-12-19T10:00:00.000Z"),
  });
  app = new Hono();
  app.route("/api/app", runtime.routes);
  const login = await app.request("/api/app/auth/dev-login", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  assert.equal(login.status, 200);
  cookie = cookieFrom(login);
});

after(() => {
  runtime.store.close();
  fs.rmSync(home, { recursive: true, force: true });
});

describe("five assistant features", () => {
  it("searches conversations, messages, tasks and memory", async () => {
    const conv = await authed("/api/app/chat", { method: "POST", body: JSON.stringify({ title: "Кофе-чат" }) });
    assert.equal(conv.status, 200);
    const convBody = (await conv.json()) as { conversation: { id: string } };
    const msg = await authed(`/api/app/chat/${convBody.conversation.id}/messages`, { method: "POST", headers: { "Idempotency-Key": "search-msg-1" }, body: JSON.stringify({ text: "Обсудим кофе" }) });
    assert.equal(msg.status, 202);
    const task = await authed("/api/app/tasks", { method: "POST", body: JSON.stringify({ title: "Купить кофе" }) });
    assert.equal(task.status, 200);
    const memory = await authed("/api/app/memory", { method: "POST", body: JSON.stringify({ text: "Люблю кофе по утрам", kind: "preference" }) });
    assert.equal(memory.status, 200);
    const search = await authed("/api/app/search?q=%D0%BA%D0%BE%D1%84%D0%B5");
    assert.equal(search.status, 200);
    const body = (await search.json()) as { total: number; groups: { conversations: Array<{ title?: string }>; messages: Array<{ content: string }>; tasks: Array<{ title: string }>; memory: Array<{ text: string }> } };
    assert.ok(body.total >= 4);
    assert.ok(body.groups.conversations.some((c) => c.title === "Кофе-чат"));
    assert.ok(body.groups.messages.some((m) => m.content.includes("кофе")));
    assert.ok(body.groups.tasks.some((t) => t.title === "Купить кофе"));
    assert.ok(body.groups.memory.some((m) => m.text.includes("кофе")));
  });

  it("builds a daily digest with due tasks and reminders", async () => {
    const due = new Date("2026-12-19T12:00:00.000Z").toISOString();
    const task = await authed("/api/app/tasks", { method: "POST", body: JSON.stringify({ title: "Позвонить Ивану", dueAt: due }) });
    assert.equal(task.status, 200);
    const reminder = await authed("/api/app/reminders", { method: "POST", body: JSON.stringify({ text: "Проверить почту", schedule: { kind: "once", at: due }, channel: "both" }) });
    assert.equal(reminder.status, 200);
    const digest = await authed("/api/app/digest");
    assert.equal(digest.status, 200);
    const body = (await digest.json()) as { tasks: { dueSoon: Array<{ title: string }> }; reminders: Array<{ text: string }>; usage: { today: { totalTokens: number } } };
    assert.ok(body.tasks.dueSoon.some((t) => t.title === "Позвонить Ивану"));
    assert.ok(body.reminders.some((r) => r.text === "Проверить почту"));
    assert.equal(typeof body.usage.today.totalTokens, "number");
  });

  it("renames, pins and archives a conversation", async () => {
    const created = await authed("/api/app/chat", { method: "POST", body: JSON.stringify({ title: "Старый чат" }) });
    const conv = ((await created.json()) as { conversation: { id: string } }).conversation;
    const patched = await authed(`/api/app/chat/${conv.id}/settings`, { method: "PATCH", body: JSON.stringify({ title: "Новый чат", pinned: true }) });
    assert.equal(patched.status, 200);
    const patchedBody = (await patched.json()) as { conversation: { title: string; pinned: boolean } };
    assert.equal(patchedBody.conversation.title, "Новый чат");
    assert.equal(patchedBody.conversation.pinned, true);
    const list = await authed("/api/app/chat");
    const listBody = (await list.json()) as { conversations: Array<{ id: string; pinned?: boolean }> };
    assert.equal(listBody.conversations.find((c) => c.id === conv.id)?.pinned, true);
    const archived = await authed(`/api/app/chat/${conv.id}`, { method: "DELETE" });
    assert.equal(archived.status, 200);
    const listAfter = await authed("/api/app/chat");
    const afterBody = (await listAfter.json()) as { conversations: Array<{ id: string }> };
    assert.equal(afterBody.conversations.some((c) => c.id === conv.id), false);
  });

  it("toggles http-client skill and exposes it by default", async () => {
    const list = await authed("/api/app/skills");
    assert.equal(list.status, 200);
    const listBody = (await list.json()) as { skills: Array<{ name: string; enabled?: boolean }> };
    assert.equal(listBody.skills.find((s) => s.name === "http-client")?.enabled, true);
    const off = await authed("/api/app/skills/http-client", { method: "PATCH", body: JSON.stringify({ enabled: false }) });
    assert.equal(off.status, 200);
    const offBody = (await off.json()) as { skill: { enabled: boolean } };
    assert.equal(offBody.skill.enabled, false);
    const listOff = await authed("/api/app/skills");
    const listOffBody = (await listOff.json()) as { skills: Array<{ name: string; enabled?: boolean }> };
    assert.equal(listOffBody.skills.find((s) => s.name === "http-client")?.enabled, false);
    const on = await authed("/api/app/skills/http-client", { method: "PATCH", body: JSON.stringify({ enabled: true }) });
    assert.equal(on.status, 200);
  });

  it("regenerates the last assistant message", async () => {
    const created = await authed("/api/app/chat", { method: "POST", body: JSON.stringify({ title: "Regenerate" }) });
    const conv = ((await created.json()) as { conversation: { id: string } }).conversation;
    const owner = runtime.store.ensureOwner(OWNER, "Owner");
    runtime.store.appendMessage({ conversationId: conv.id, role: "user", authorId: owner.id, content: "Расскажи про кофе" });
    const assistant = runtime.store.appendMessage({ conversationId: conv.id, role: "assistant", content: "Старый ответ" });
    const res = await authed(`/api/app/chat/${conv.id}/messages/${assistant.id}/regenerate`, { method: "POST", body: JSON.stringify({ dialogueMode: "chat" }) });
    assert.equal(res.status, 202);
    const body = (await res.json()) as { turnId: string; regeneratedFrom: string };
    assert.equal(body.regeneratedFrom, assistant.id);
    assert.equal(runtime.store.getMessage(assistant.id), null);
    assert.equal(runtime.store.getTurn(body.turnId)?.status, "queued");
  });
});
