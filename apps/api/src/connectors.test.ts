import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";

const OWNER = "777000111";
const MASTER = Buffer.alloc(32, 17);
let home = "";
let runtime: SecretaryRuntime;
let app: Hono;
let cookie = "";
const calls: string[] = [];
let gmailProfileAvailable = true;
let messageInFlight = 0;
let maxMessageInFlight = 0;

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
}

const fakeFetch: typeof fetch = async (input, init) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  calls.push(url);
  if (url.includes("oauth2.googleapis.com/token")) {
    const body = String(init?.body ?? "");
    if (body.includes("grant_type=refresh_token")) {
      return jsonResponse({ access_token: "access-refreshed", expires_in: 3600 });
    }
    return jsonResponse({ access_token: "access-1", refresh_token: "refresh-1", expires_in: 3600 });
  }
  if (url.includes("googleapis.com/calendar/v3/calendars/primary/events")) {
    return jsonResponse({
      items: [
        {
          id: "evt-1",
          summary: "Встреча с командой",
          start: { dateTime: "2026-12-20T10:00:00Z" },
          end: { dateTime: "2026-12-20T11:00:00Z" },
          location: "Онлайн",
        },
      ],
    });
  }
  if (url.includes("gmail.googleapis.com/gmail/v1/users/me/profile")) {
    if (!gmailProfileAvailable) return jsonResponse({ error: "not_found" }, 404);
    return jsonResponse({ emailAddress: "owner@example.com" });
  }
  if (url.includes("gmail.googleapis.com/gmail/v1/users/me/messages/")) {
    messageInFlight++;
    maxMessageInFlight = Math.max(maxMessageInFlight, messageInFlight);
    await new Promise((resolve) => setTimeout(resolve, 15));
    messageInFlight--;
    return jsonResponse({
      payload: {
        headers: [
          { name: "Subject", value: "Письмо от команды" },
          { name: "From", value: "team@example.com" },
          { name: "Date", value: "2026-12-19T09:00:00Z" },
        ],
      },
    });
  }
  if (url.includes("gmail.googleapis.com/gmail/v1/users/me/messages?")) {
    return jsonResponse({ messages: [{ id: "msg-1" }, { id: "msg-2" }, { id: "msg-3" }, { id: "msg-4" }, { id: "msg-5" }] });
  }
  return jsonResponse({ error: "unexpected" }, 404);
};

interface ConnectBody {
  url: string;
  state: string;
}

function isConnectBody(value: unknown): value is ConnectBody {
  return (
    value !== null &&
    typeof value === "object" &&
    "url" in value &&
    typeof value.url === "string" &&
    "state" in value &&
    typeof value.state === "string"
  );
}

function firstCookie(response: Response): string {
  return (response.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
}

async function authed(pathname: string, init: RequestInit = {}): Promise<Response> {
  return app.request(pathname, {
    ...init,
    headers: {
      Cookie: cookie,
      ...(init.headers ?? {}),
    },
  });
}

async function connect(provider: string): Promise<ConnectBody> {
  const start = await authed(`/api/app/connectors/${provider}/connect`, { method: "POST", body: "{}" });
  assert.equal(start.status, 200);
  const body: unknown = await start.json();
  assert.ok(isConnectBody(body));
  const callback = await authed(
    `/api/app/connectors/${provider}/callback?code=test-code&state=${encodeURIComponent(body.state)}&format=json`,
  );
  assert.equal(callback.status, 200);
  return body;
}

before(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-connectors-"));
  process.env.GRISH_AI_HOME = home;
  process.env.GRIHA_GOOGLE_CLIENT_ID = "test-client";
  process.env.GRIHA_GOOGLE_CLIENT_SECRET = "test-secret";
  process.env.GRIHA_OAUTH_MOCK = "1";
  const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
  runtime = createSecretaryRuntime({
    store,
    config: {
      enabled: true,
      devMode: true,
      ownerTelegramId: OWNER,
      masterKey: MASTER,
      appBaseUrl: "https://app.example.com/app",
    },
    fetchImpl: fakeFetch,
  });
  app = new Hono();
  app.route("/api/app", runtime.routes);
  const login = await app.request("/api/app/auth/dev-login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  assert.equal(login.status, 200);
  cookie = firstCookie(login);
});

after(() => {
  runtime.store.close();
  fs.rmSync(home, { recursive: true, force: true });
  delete process.env.GRIHA_GOOGLE_CLIENT_ID;
  delete process.env.GRIHA_GOOGLE_CLIENT_SECRET;
  delete process.env.GRIHA_OAUTH_MOCK;
});

describe("OAuth connectors", () => {
  it("lists configured connectors and completes OAuth with encrypted tokens", async () => {
    const list = await authed("/api/app/connectors");
    assert.equal(list.status, 200);
    const body = await list.text();
    assert.match(body, /google_calendar/);
    assert.match(body, /gmail/);
    assert.match(body, /mock/);

    const start = await authed("/api/app/connectors/google_calendar/connect", { method: "POST", body: "{}" });
    assert.equal(start.status, 200);
    const parsed: unknown = await start.json();
    assert.ok(isConnectBody(parsed));
    assert.match(parsed.url, /accounts\.google\.com\/o\/oauth2\/v2\/auth/);
    const callback = await authed(
      `/api/app/connectors/google_calendar/callback?code=ok&state=${encodeURIComponent(parsed.state)}&format=json`,
    );
    assert.equal(callback.status, 200);
    const owner = runtime.store.getUserByTelegramId(OWNER);
    assert.ok(owner);
    const record = runtime.store.getConnector(owner.tenantId, owner.id, "google_calendar");
    assert.ok(record);
    assert.equal(record.status, "connected");
    assert.ok(record.accessTokenEncrypted && !record.accessTokenEncrypted.includes("access-1"));
    assert.ok(record.refreshTokenEncrypted && !record.refreshTokenEncrypted.includes("refresh-1"));

    const duplicateState = await authed(
      `/api/app/connectors/google_calendar/callback?code=ok&state=${encodeURIComponent(parsed.state)}&format=json`,
    );
    assert.equal(duplicateState.status, 400);
  });

  it("reads calendar events and email summary, then disconnects", async () => {
    await connect("google_calendar");
    const events = await authed("/api/app/connectors/google_calendar/calendar/events");
    assert.equal(events.status, 200);
    const eventsText = await events.text();
    assert.match(eventsText, /Встреча с командой/);
    assert.match(eventsText, /Онлайн/);

    await connect("gmail");
    const mail = await authed("/api/app/connectors/gmail/email/summary");
    assert.equal(mail.status, 200);
    const mailText = await mail.text();
    assert.match(mailText, /Письмо от команды/);
    assert.match(mailText, /team@example\.com/);

    const disconnect = await authed("/api/app/connectors/gmail/disconnect", { method: "POST", body: "{}" });
    assert.equal(disconnect.status, 200);
    const afterDisconnect = await authed("/api/app/connectors/gmail/email/summary");
    assert.equal(afterDisconnect.status, 409);
  });

  it("stores the connected Gmail account label, not the provider title", async () => {
    await connect("gmail");
    const owner = runtime.store.getUserByTelegramId(OWNER);
    assert.ok(owner);
    const record = runtime.store.getConnector(owner.tenantId, owner.id, "gmail");
    assert.equal(record?.accountLabel, "owner@example.com");
    gmailProfileAvailable = false;
    try {
      await connect("gmail");
      const fallback = runtime.store.getConnector(owner.tenantId, owner.id, "gmail");
      assert.equal(fallback?.accountLabel, "Gmail");
    } finally {
      gmailProfileAvailable = true;
    }
  });

  it("fetches Gmail message details concurrently", async () => {
    await connect("gmail");
    messageInFlight = 0;
    maxMessageInFlight = 0;
    const res = await authed("/api/app/connectors/gmail/email/summary?limit=5");
    assert.equal(res.status, 200);
    const body = (await res.json()) as { messages: Array<{ id: string; subject: string }> };
    assert.ok(maxMessageInFlight >= 2, `expected concurrent detail fetches, got max ${maxMessageInFlight}`);
    assert.deepEqual(
      body.messages.map((m) => m.id),
      ["msg-1", "msg-2", "msg-3", "msg-4", "msg-5"],
    );
    assert.equal(body.messages[0]?.subject, "Письмо от команды");
  });

  it("supports mock OAuth connector", async () => {
    await connect("mock");
    const events = await authed("/api/app/connectors/mock/calendar/events");
    assert.equal(events.status, 200);
    assert.match(await events.text(), /Встреча с командой/);
    const mail = await authed("/api/app/connectors/mock/email/summary");
    assert.equal(mail.status, 200);
    assert.match(await mail.text(), /Добро пожаловать/);
  });
});
