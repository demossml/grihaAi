import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createApp } from "./index.js";
import { MockTtsProvider } from "@griha/tts";

const OWNER = "777000111";
const MASTER = Buffer.alloc(32, 7);

let home = "";
let app: ReturnType<typeof createApp>;
let cookie = "";
const providerCalls: Array<{ url: string; method: string }> = [];

function fakeFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  providerCalls.push({ url, method: init?.method ?? "GET" });
  if (url.endsWith("/models")) {
    return Promise.resolve(new Response(JSON.stringify({ data: [{ id: "deepseek-chat" }] }), { status: 200, headers: { "Content-Type": "application/json" } }));
  }
  return Promise.resolve(new Response(JSON.stringify({ error: "not found" }), { status: 404 }));
}

async function authed(pathname: string, init: RequestInit = {}): Promise<Response> {
  return app.request(pathname, {
    ...init,
    headers: { ...(init.headers ?? {}), Cookie: cookie, ...(init.body && typeof init.body === "string" ? { "Content-Type": "application/json" } : {}) },
  });
}

function cookieFrom(res: Response): string {
  const raw = res.headers.get("set-cookie") ?? "";
  return raw.split(";")[0] ?? "";
}

before(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-app-api-"));
  process.env.GRISH_AI_HOME = home;
  app = createApp({
    apiKey: "test-key",
    secretary: {
      config: { enabled: true, devMode: true, ownerTelegramId: OWNER, masterKey: MASTER, voiceDir: path.join(home, "voice") },
      fetchImpl: fakeFetch,
      transcribe: async () => "напомни завтра",
      tts: new MockTtsProvider(),
    },
  });
  const login = await app.request("/api/app/auth/dev-login", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  assert.equal(login.status, 200);
  cookie = cookieFrom(login);
  assert.ok(cookie.startsWith("griha_app_session="));
});

after(() => {
  delete process.env.GRISH_AI_HOME;
  fs.rmSync(home, { recursive: true, force: true });
});

describe("Secretary PWA auth and meta", () => {
  it("exposes meta and requires a session on protected endpoints", async () => {
    const meta = await app.request("/api/app/meta");
    assert.equal(meta.status, 200);
    const body = (await meta.json()) as { ok: boolean; name: string; devLogin: boolean; ownerConfigured: boolean };
    assert.equal(body.ok, true);
    assert.equal(body.name, "griha-secretary");
    assert.equal(body.devLogin, true);
    assert.equal(body.ownerConfigured, true);

    const noAuth = await app.request("/api/app/me");
    assert.equal(noAuth.status, 401);
    const me = await authed("/api/app/me");
    assert.equal(me.status, 200);
    const meBody = (await me.json()) as { user: { telegramId: string; role: string }; capabilities: string[] };
    assert.equal(meBody.user.telegramId, OWNER);
    assert.equal(meBody.user.role, "owner");
    assert.ok(meBody.capabilities.includes("*"));
    const catalog = await authed("/api/app/providers/catalog");
    assert.equal(catalog.status, 200);
    const catalogBody = (await catalog.json()) as { providers: Array<{ kind: string; capabilities: { implemented: boolean; audioIn: boolean } }> };
    const deepseek = catalogBody.providers.find((p) => p.kind === "deepseek");
    assert.equal(deepseek?.capabilities.implemented, true);
    assert.equal(deepseek?.capabilities.audioIn, false);
  });

  it("supports one-time pairing codes and logout", async () => {
    const request = await authed("/api/app/auth/pair/request", { method: "POST", body: "{}" });
    assert.equal(request.status, 200);
    const { code } = (await request.json()) as { code: string };
    assert.equal(code.length, 8);
    const claim = await app.request("/api/app/auth/pair/claim", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code }),
    });
    assert.equal(claim.status, 200);
    const sessionCookie = cookieFrom(claim);
    assert.ok(sessionCookie.startsWith("griha_app_session="));
    const reused = await app.request("/api/app/auth/pair/claim", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code }),
    });
    assert.equal(reused.status, 400);

    const sessions = await app.request("/api/app/auth/sessions", { headers: { Cookie: sessionCookie } });
    assert.equal(sessions.status, 200);
    const meBefore = await app.request("/api/app/me", { headers: { Cookie: sessionCookie } });
    assert.equal(meBefore.status, 200);
    const logout = await app.request("/api/app/auth/logout", { method: "POST", headers: { Cookie: sessionCookie } });
    assert.equal(logout.status, 200);
    const meAfter = await app.request("/api/app/me", { headers: { Cookie: sessionCookie } });
    assert.equal(meAfter.status, 401);
    const relogin = await app.request("/api/app/auth/dev-login", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    assert.equal(relogin.status, 200);
    cookie = cookieFrom(relogin);
  });

  it("blocks dev endpoints behind a proxy without a dev token", async () => {
    const res = await app.request("/api/app/auth/dev-login", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Forwarded-For": "203.0.113.10" },
      body: "{}",
    });
    assert.equal(res.status, 403);
    assert.equal(((await res.json()) as { error: string }).error, "dev_access_denied");
  });
});

describe("Secretary providers BYOK", () => {
  it("creates, tests and hides the API key", async () => {
    const created = await authed("/api/app/providers", {
      method: "POST",
      body: JSON.stringify({
        kind: "deepseek",
        label: "DeepSeek",
        baseUrl: "https://api.deepseek.com",
        models: { main: "deepseek-chat", fast: "deepseek-chat" },
        apiKey: "sk-test-secret-123456789",
      }),
    });
    assert.equal(created.status, 200);
    const createdBody = (await created.json()) as { provider: { id: string } };
    const list = await authed("/api/app/providers");
    const listText = await list.text();
    assert.ok(!listText.includes("sk-test-secret"));
    const listBody = (JSON.parse(listText) as { providers: Array<{ id: string; hasApiKey: boolean; apiKeyEncrypted?: string }> }).providers;
    assert.equal(listBody.length, 1);
    assert.equal(listBody[0]?.hasApiKey, true);
    assert.equal(listBody[0]?.apiKeyEncrypted, undefined);

    const test = await authed(`/api/app/providers/${createdBody.provider.id}/test`, { method: "POST" });
    assert.equal(test.status, 200);
    const testBody = (await test.json()) as { ok: boolean };
    assert.equal(testBody.ok, true);
    assert.ok(providerCalls.some((c) => c.url.endsWith("/models")));

    const bad = await authed("/api/app/providers", { method: "POST", body: JSON.stringify({ kind: "deepseek", models: { main: "deepseek-chat" } }) });
    assert.equal(bad.status, 400);
    const ssrfHttp = await authed("/api/app/providers", {
      method: "POST",
      body: JSON.stringify({ kind: "openai_compatible", baseUrl: "http://127.0.0.1:11434/v1", models: { main: "m" }, apiKey: "sk-x" }),
    });
    assert.equal(ssrfHttp.status, 400);
    assert.equal(((await ssrfHttp.json()) as { error: string }).error, "provider_base_url_forbidden");
    const ssrfPrivate = await authed("/api/app/providers", {
      method: "POST",
      body: JSON.stringify({ kind: "openai_compatible", baseUrl: "https://169.254.169.254/latest", models: { main: "m" }, apiKey: "sk-x" }),
    });
    assert.equal(ssrfPrivate.status, 400);
  });

  it("uses mock provider for chat and streams events", async () => {
    const mock = await authed("/api/app/providers", { method: "POST", body: JSON.stringify({ kind: "mock", label: "Mock", models: { main: "mock" }, enabled: true }) });
    assert.equal(mock.status, 200);
    const mockId = ((await mock.json()) as { provider: { id: string } }).provider.id;
    const activate = await authed(`/api/app/providers/${mockId}/activate`, { method: "POST" });
    assert.equal(activate.status, 200);

    const conv = await authed("/api/app/chat", { method: "POST", body: JSON.stringify({ title: "Тест" }) });
    assert.equal(conv.status, 200);
    const convId = ((await conv.json()) as { conversation: { id: string } }).conversation.id;
    const key = "idem-1";
    const send = await authed(`/api/app/chat/${convId}/messages`, { method: "POST", headers: { "Idempotency-Key": key }, body: JSON.stringify({ text: "Привет, Гриша" }) });
    assert.equal(send.status, 202);
    const sendBody = (await send.json()) as { turnId: string; idempotent: boolean };
    assert.equal(sendBody.idempotent, false);
    const repeat = await authed(`/api/app/chat/${convId}/messages`, { method: "POST", headers: { "Idempotency-Key": key }, body: JSON.stringify({ text: "Привет, Гриша" }) });
    assert.equal(repeat.status, 202);
    const repeatBody = (await repeat.json()) as { turnId: string; idempotent: boolean };
    assert.equal(repeatBody.turnId, sendBody.turnId);
    assert.equal(repeatBody.idempotent, true);

    const tick = await authed("/api/app/dev/tick", { method: "POST", body: "{}" });
    assert.equal(tick.status, 200);
    const tickBody = (await tick.json()) as { processed: boolean };
    assert.equal(tickBody.processed, true);

    const stream = await authed(`/api/app/chat/turns/${sendBody.turnId}/stream?afterSeq=0`);
    assert.equal(stream.status, 200);
    assert.match(stream.headers.get("content-type") ?? "", /text\/event-stream/);
    assert.match(stream.headers.get("cache-control") ?? "", /no-store, no-transform/);
    const text = await stream.text();
    assert.match(text, /^retry: 2000/);
    assert.match(text, /event: message\.delta/);
    assert.match(text, /event: done/);
    assert.match(text, /Mock-ответ/);

    const messages = await authed(`/api/app/chat/${convId}/messages`);
    const msgBody = (await messages.json()) as { messages: Array<{ role: string; content: string }> };
    assert.ok(msgBody.messages.some((m) => m.role === "user" && m.content === "Привет, Гриша"));
    assert.ok(msgBody.messages.some((m) => m.role === "assistant" && m.content.includes("Mock-ответ")));
  });

  it("queues turns and applies steering to an active turn", async () => {
    const conv = await authed("/api/app/chat", { method: "POST", body: JSON.stringify({ title: "Steer" }) });
    const convId = ((await conv.json()) as { conversation: { id: string } }).conversation.id;
    const send = await authed(`/api/app/chat/${convId}/messages`, { method: "POST", headers: { "Idempotency-Key": "steer-1" }, body: JSON.stringify({ text: "Сделай отчёт" }) });
    assert.equal(send.status, 202);
    const turnId = ((await send.json()) as { turnId: string }).turnId;
    const steer = await authed(`/api/app/chat/turns/${turnId}/steer`, { method: "POST", body: JSON.stringify({ text: "Уточнение: только за декабрь" }) });
    assert.equal(steer.status, 202);
    const queue = await authed(`/api/app/chat/${convId}/queue`);
    const queueBody = (await queue.json()) as { queue: Array<{ id: string; status: string }> };
    assert.ok(queueBody.queue.some((t) => t.id === turnId && t.status === "queued"));
    const tick = await authed("/api/app/dev/tick", { method: "POST", body: "{}" });
    assert.equal(((await tick.json()) as { processed: boolean }).processed, true);
    const messages = await authed(`/api/app/chat/${convId}/messages`);
    const msgBody = (await messages.json()) as { messages: Array<{ role: string; content: string }> };
    assert.ok(msgBody.messages.some((m) => m.role === "assistant" && m.content.includes("Уточнение: только за декабрь")));
    const stream = await authed(`/api/app/chat/turns/${turnId}/stream?afterSeq=0`);
    const text = await stream.text();
    assert.match(text, /event: steer\.consumed/);
    assert.match(text, /event: done/);
    // mode=steer on a new active turn
    const send2 = await authed(`/api/app/chat/${convId}/messages`, { method: "POST", headers: { "Idempotency-Key": "steer-2" }, body: JSON.stringify({ text: "Второй запрос" }) });
    const turn2 = ((await send2.json()) as { turnId: string }).turnId;
    const send3 = await authed(`/api/app/chat/${convId}/messages`, { method: "POST", headers: { "Idempotency-Key": "steer-3" }, body: JSON.stringify({ text: "Дополнение", mode: "steer" }) });
    const send3Body = (await send3.json()) as { steered?: boolean; turnId: string };
    assert.equal(send3Body.steered, true);
    assert.equal(send3Body.turnId, turn2);
  });

  it("cancels a queued turn and blocks foreign conversation access", async () => {
    const conv = await authed("/api/app/chat", { method: "POST", body: JSON.stringify({ title: "Cancel" }) });
    const convId = ((await conv.json()) as { conversation: { id: string } }).conversation.id;
    const send = await authed(`/api/app/chat/${convId}/messages`, { method: "POST", headers: { "Idempotency-Key": "cancel-1" }, body: JSON.stringify({ text: "Отмени меня" }) });
    const turnId = ((await send.json()) as { turnId: string }).turnId;
    const cancel = await authed(`/api/app/chat/turns/${turnId}/cancel`, { method: "POST", body: "{}" });
    assert.equal(cancel.status, 200);
    const cancelled = ((await cancel.json()) as { turn: { status: string } }).turn;
    assert.equal(cancelled.status, "cancelled");
    const foreign = await authed("/api/app/chat/unknown/messages");
    assert.equal(foreign.status, 404);
  });
});

describe("Secretary tasks, reminders, memory, widgets, voice", () => {
  it("creates and completes tasks; creates and snoozes reminders", async () => {
    const task = await authed("/api/app/tasks", { method: "POST", body: JSON.stringify({ title: "Позвонить Ивану", dueAt: new Date(Date.now() + 3600_000).toISOString() }) });
    assert.equal(task.status, 200);
    const taskBody = (await task.json()) as { task: { id: string; status: string } };
    assert.equal(taskBody.task.status, "open");
    const done = await authed(`/api/app/tasks/${taskBody.task.id}`, { method: "PATCH", body: JSON.stringify({ status: "done" }) });
    assert.equal(done.status, 200);
    assert.equal(((await done.json()) as { task: { status: string } }).task.status, "done");

    const rem = await authed("/api/app/reminders", {
      method: "POST",
      body: JSON.stringify({ text: "Позвонить", schedule: { kind: "once", at: new Date(Date.now() + 3600_000).toISOString() } }),
    });
    assert.equal(rem.status, 200);
    const remBody = (await rem.json()) as { reminder: { id: string; status: string } };
    assert.equal(remBody.reminder.status, "active");
    const snooze = await authed(`/api/app/reminders/${remBody.reminder.id}/snooze`, { method: "POST", body: JSON.stringify({ minutes: 15 }) });
    assert.equal(snooze.status, 200);
  });

  it("manages memory and rejects secrets", async () => {
    const add = await authed("/api/app/memory", { method: "POST", body: JSON.stringify({ text: "Предпочитаю краткие ответы", kind: "preference" }) });
    assert.equal(add.status, 200);
    const item = ((await add.json()) as { item: { id: string } }).item;
    const search = await authed("/api/app/memory?query=краткие");
    const body = (await search.json()) as { items: Array<{ id: string; text: string }> };
    assert.ok(body.items.some((i) => i.id === item.id));
    const secret = await authed("/api/app/memory", { method: "POST", body: JSON.stringify({ text: "мой password: supersecret" }) });
    assert.equal(secret.status, 400);
    const del = await authed(`/api/app/memory/${item.id}`, { method: "DELETE" });
    assert.equal(del.status, 200);
  });

  it("creates a timesheet widget through the app API", async () => {
    const created = await authed("/api/app/widgets", {
      method: "POST",
      body: JSON.stringify({
        template: "timesheet",
        title: "Табель тест",
        data: { rows: [{ date: "2026-12-01", employee: "Иван", shift: "09-18", hours: 8, status: "Готово" }] },
      }),
    });
    assert.equal(created.status, 200);
    const id = ((await created.json()) as { widget: { id: string } }).widget.id;
    const detail = await authed(`/api/app/widgets/${id}`);
    const body = (await detail.json()) as { widget: { document: { blocks: unknown[] } } };
    assert.ok(body.widget.document.blocks.length > 0);
    const del = await authed(`/api/app/widgets/${id}`, { method: "DELETE" });
    assert.equal(del.status, 200);
  });

  it("transcribes audio and returns TTS bytes", async () => {
    const form = new FormData();
    form.append("audio", new File([new Uint8Array([1, 2, 3, 4])], "voice.webm", { type: "audio/webm" }));
    const res = await app.request("/api/app/voice/transcribe", { method: "POST", headers: { Cookie: cookie }, body: form });
    assert.equal(res.status, 200);
    const body = (await res.json()) as { text: string; assetId: string };
    assert.equal(body.text, "напомни завтра");
    assert.ok(body.assetId);
    const asset = await app.request(`/api/app/voice/assets/${body.assetId}`, { headers: { Cookie: cookie } });
    assert.equal(asset.status, 200);
    assert.equal(asset.headers.get("content-type"), "audio/webm");

    const tts = await authed("/api/app/voice/tts", { method: "POST", body: JSON.stringify({ text: "Привет", format: "wav" }) });
    assert.equal(tts.status, 200);
    assert.match(tts.headers.get("content-type") ?? "", /audio\/wav/);
    assert.ok((await tts.arrayBuffer()).byteLength > 44);
  });

  it("runs background jobs (digest and subagent) and cancels queued jobs", async () => {
    // Ensure a mock provider is active (created in the providers suite).
    const providers = await authed("/api/app/providers");
    const list = ((await providers.json()) as { providers: Array<{ id: string; kind: string; enabled: boolean }> }).providers;
    if (!list.some((p) => p.kind === "mock" && p.enabled)) {
      const created = await authed("/api/app/providers", { method: "POST", body: JSON.stringify({ kind: "mock", label: "Mock jobs" }) });
      if (created.status === 200) {
        const p = ((await created.json()) as { provider: { id: string } }).provider;
        await authed(`/api/app/providers/${p.id}/activate`, { method: "POST", body: "{}" });
      }
    }
    const digest = await authed("/api/app/jobs", { method: "POST", body: JSON.stringify({ kind: "digest" }) });
    assert.equal(digest.status, 200);
    const digestJob = ((await digest.json()) as { job: { id: string } }).job;
    const sub = await authed("/api/app/jobs", { method: "POST", body: JSON.stringify({ kind: "subagent", input: { prompt: "Кратко ответь" } }) });
    assert.equal(sub.status, 200);
    const subJob = ((await sub.json()) as { job: { id: string } }).job;
    for (let i = 0; i < 4; i++) {
      const tick = await authed("/api/app/dev/tick", { method: "POST", body: "{}" });
      if (!((await tick.json()) as { processed: boolean }).processed) break;
    }
    const jobs = await authed("/api/app/jobs");
    const body = (await jobs.json()) as { jobs: Array<{ id: string; status: string; result?: unknown }> };
    const d = body.jobs.find((j) => j.id === digestJob.id);
    const s = body.jobs.find((j) => j.id === subJob.id);
    assert.equal(d?.status, "completed");
    assert.ok(d?.result);
    assert.equal(s?.status, "completed");
    const queued = await authed("/api/app/jobs", { method: "POST", body: JSON.stringify({ kind: "noop", availableAt: "2099-01-01T00:00:00.000Z" }) });
    const queuedId = ((await queued.json()) as { job: { id: string } }).job.id;
    const cancel = await authed(`/api/app/jobs/${queuedId}/cancel`, { method: "POST", body: "{}" });
    assert.equal(((await cancel.json()) as { job: { status: string } }).job.status, "cancelled");
  });

  it("serves PWA static shell", async () => {
    const html = await app.request("/app/");
    assert.equal(html.status, 200);
    assert.match(await html.text(), /Гриша-Секретарь/);
    const manifest = await app.request("/app/manifest.webmanifest");
    assert.equal(manifest.status, 200);
    const js = await app.request("/app/app.js");
    assert.equal(js.status, 200);
    const nested = await app.request("/app/lib/html.js");
    assert.equal(nested.status, 200);
    assert.equal(nested.headers.get("content-type"), "text/javascript; charset=utf-8");
    const traversal = await app.request("/app/lib/../../package.json");
    assert.equal(traversal.status, 404);
    const icon = await app.request("/app/icons/icon-192.png");
    assert.equal(icon.status, 200);
    const sw = await app.request("/app/sw.js");
    assert.equal(sw.status, 200);
  });
});


describe("Secretary audit hardening", () => {
  it("reports readiness checks", async () => {
    const ready = await app.request("/ready");
    assert.equal(ready.status, 200);
    const body = (await ready.json()) as { ok: boolean; status: string; checks: Record<string, { ok: boolean }> };
    assert.equal(body.ok, true);
    assert.equal(body.status, "ready");
    assert.equal(body.checks.database?.ok, true);
    assert.equal(body.checks.masterKey?.ok, true);
    assert.equal(body.checks.storage?.ok, true);
  });

  it("rate-limits pairing requests", async () => {
    let limited = 0;
    for (let i = 0; i < 30; i++) {
      const res = await authed("/api/app/auth/pair/request", { method: "POST", body: "{}" });
      if (res.status === 429) {
        limited++;
        assert.ok(res.headers.get("Retry-After"));
      }
    }
    assert.ok(limited >= 1, "expected at least one 429");
  });
});
