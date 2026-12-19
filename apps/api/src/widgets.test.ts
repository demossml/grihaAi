import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createApp } from "./index.js";
import { buildSignedInitData } from "./mini-app/auth.js";
import { parseWidgetRoute } from "@griha/widgets";
import type { MiniWidgetSendResult, MiniWidgetTelegramSender } from "./routes/mini.js";
import type { MembershipCheck } from "./routes/widgets.js";

const KEY = "widgets-test-key";
const BOT_TOKEN = "123456:WIDGETS_TEST_TOKEN";
const OWNER_ID = "777000111";
const MEMBER_ID = "222000333";
const OUTSIDER_ID = "999000444";

let home = "";
let dir = "";
let app: ReturnType<typeof createApp>;
const sent: Array<Parameters<MiniWidgetTelegramSender>[0]> = [];
let membership: Record<string, MembershipCheck> = {};

function writeConfig(): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "config.json"),
    JSON.stringify({
      version: 1,
      provider: "deepseek",
      model: "deepseek-chat",
      apiKey: "sk-test-secret",
      ownerUserId: OWNER_ID,
      aclMode: "closed",
      telegram: { botToken: BOT_TOKEN },
    }),
  );
}

function initDataFor(userId: string): string {
  return buildSignedInitData({
    botToken: BOT_TOKEN,
    user: { id: userId, first_name: "User", username: `u${userId.slice(-4)}` },
  });
}

async function ownerToken(): Promise<string> {
  const res = await app.request("/api/mini/auth/telegram", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ initData: initDataFor(OWNER_ID) }),
  });
  assert.equal(res.status, 200);
  return ((await res.json()) as { token: string }).token;
}

async function widgetTokenFor(userId: string): Promise<string> {
  const res = await app.request("/api/widgets/auth", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ initData: initDataFor(userId) }),
  });
  assert.equal(res.status, 200);
  return ((await res.json()) as { token: string }).token;
}

async function authed(owner: string, pathName: string, init: RequestInit = {}): Promise<Response> {
  return app.request(pathName, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${owner}`,
      ...(init.headers ?? {}),
    },
  });
}

before(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-widgets-"));
  process.env.GRISH_AI_HOME = home;
  dir = path.join(home, ".grish-ai");
  writeConfig();
  process.env.GRIHA_MINI_APP_URL = "https://mini.example";
  process.env.GRIHA_BOT_USERNAME = "griha_bot";
  process.env.GRIHA_MINI_APP_SHORT_NAME = "app";
  membership = {
    [`-1001:${MEMBER_ID}`]: { isMember: true, isAdmin: false },
    [`-1001:${OUTSIDER_ID}`]: { isMember: false, isAdmin: false },
  };
  app = createApp({
    apiKey: KEY,
    miniApp: { auth: { botToken: BOT_TOKEN, ownerUserId: OWNER_ID } },
    widgets: {
      membershipChecker: async (chatId, userId) => membership[`${chatId}:${userId}`] ?? null,
      telegramSender: async (input): Promise<MiniWidgetSendResult> => {
        sent.push(input);
        return { ok: true, url: input.url, messageId: 500 + sent.length, buttonKind: input.buttonKind };
      },
      actionHandler: async ({ widget, action }) => ({
        ok: true,
        result: { status: "handled", actionId: action.id, widgetId: widget.id },
      }),
    },
  });
});

after(() => {
  delete process.env.GRISH_AI_HOME;
  delete process.env.GRIHA_MINI_APP_URL;
  delete process.env.GRIHA_BOT_USERNAME;
  delete process.env.GRIHA_MINI_APP_SHORT_NAME;
  fs.rmSync(home, { recursive: true, force: true });
});

describe("widget templates and owner API", () => {
  it("creates a timesheet widget from real rows, validates and updates it", async () => {
    const owner = await ownerToken();
    const created = await authed(owner, "/api/mini/widgets", {
      method: "POST",
      body: JSON.stringify({
        template: "timesheet",
        chatId: "-1001",
        data: {
          title: "Табель 6.7 Coffee — декабрь",
          rows: [
            { date: "2026-12-01", employee: "Иван", shift: "09:00–18:00", hours: 8, status: "Подтверждено" },
            { date: "2026-12-02", employee: "Анна", shift: "12:00–21:00", hours: 8, status: "Ожидает" },
          ],
        },
        expiresInHours: 24,
      }),
    });
    assert.equal(created.status, 200);
    const body = (await created.json()) as {
      ok: true;
      widget: { id: string; kind: string; title: string; access: { mode: string; chatId?: string } };
      route: string;
    };
    assert.equal(body.widget.kind, "timesheet");
    assert.equal(body.widget.access.mode, "chat");
    assert.equal(body.widget.access.chatId, "-1001");
    assert.match(body.widget.id, /^w_[a-z0-9]+$/);
    assert.equal(body.route, body.widget.id);

    const detail = await authed(owner, `/api/mini/widgets/${body.widget.id}`);
    assert.equal(detail.status, 200);
    const detailBody = (await detail.json()) as {
      widget: {
        document: {
          blocks: Array<{
            type: string;
            rows?: unknown[];
            events?: unknown[];
            tabs?: Array<{ blocks: Array<{ type: string; rows?: unknown[]; events?: unknown[] }> }>;
          }>;
        };
      };
    };
    const tabsBlock = detailBody.widget.document.blocks.find((b) => b.type === "tabs");
    const nested = tabsBlock?.tabs?.flatMap((tab) => tab.blocks) ?? [];
    const table = nested.find((b) => b.type === "table");
    const calendar = nested.find((b) => b.type === "calendar");
    assert.equal(table?.rows?.length, 2);
    assert.equal(calendar?.events?.length, 2);

    const invalid = await authed(owner, "/api/mini/widgets", {
      method: "POST",
      body: JSON.stringify({ document: { schemaVersion: 1, kind: "custom", title: "X", blocks: [{ type: "html", text: "<script>alert(1)</script>" }] } }),
    });
    assert.equal(invalid.status, 400);
    const invalidBody = (await invalid.json()) as { error: string; errors?: string[] };
    assert.equal(invalidBody.error, "widget_invalid");
    assert.ok(invalidBody.errors && invalidBody.errors.length > 0);

    const patched = await authed(owner, `/api/mini/widgets/${body.widget.id}`, {
      method: "PATCH",
      body: JSON.stringify({ title: "Табель — обновлён", data: { title: "Табель — обновлён", rows: [{ date: "2026-12-03", employee: "Иван", hours: 6, status: "Ожидает" }] }, template: "timesheet" }),
    });
    assert.equal(patched.status, 200);
    const patchedBody = (await patched.json()) as { widget: { title: string; version: number } };
    assert.equal(patchedBody.widget.title, "Табель — обновлён");
    assert.equal(patchedBody.widget.version, 2);
  });

  it("sends to private via web_app and to group via t.me URL with launch token", async () => {
    const owner = await ownerToken();
    const created = await authed(owner, "/api/mini/widgets", {
      method: "POST",
      body: JSON.stringify({
        template: "report",
        chatId: "-1001",
        data: {
          title: "Отчёт",
          columns: [{ key: "name", label: "Имя" }],
          rows: [{ name: "Иван" }],
        },
      }),
    });
    const widget = ((await created.json()) as { widget: { id: string } }).widget;
    const privateSend = await authed(owner, `/api/mini/widgets/${widget.id}/send`, {
      method: "POST",
      body: JSON.stringify({ chatId: OWNER_ID, caption: "Отчёт готов" }),
    });
    assert.equal(privateSend.status, 200);
    const privateBody = (await privateSend.json()) as { ok: true; url: string; buttonKind: string; messageId: number };
    assert.equal(privateBody.buttonKind, "web_app");
    assert.equal(privateBody.url, `https://mini.example/#/w/${widget.id}`);

    const groupSend = await authed(owner, `/api/mini/widgets/${widget.id}/send`, {
      method: "POST",
      body: JSON.stringify({ chatId: "-1001", caption: "Отчёт в группе" }),
    });
    assert.equal(groupSend.status, 200);
    const groupBody = (await groupSend.json()) as { ok: true; url: string; buttonKind: string };
    assert.equal(groupBody.buttonKind, "url");
    assert.match(groupBody.url, /^https:\/\/t\.me\/griha_bot\/app\?startapp=/);
    const route = decodeURIComponent(new URL(groupBody.url).searchParams.get("startapp") ?? "");
    const parsed = parseWidgetRoute(route);
    assert.equal(parsed?.widgetId, widget.id);
    assert.ok(parsed?.token);

    const wrongChat = await authed(owner, `/api/mini/widgets/${widget.id}/send`, {
      method: "POST",
      body: JSON.stringify({ chatId: "-2002" }),
    });
    assert.equal(wrongChat.status, 400);
  });
});

describe("public widget API: auth, membership, actions, revoke", () => {
  it("checks launch token, chat membership and owner access", async () => {
    const owner = await ownerToken();
    const created = await authed(owner, "/api/mini/widgets", {
      method: "POST",
      body: JSON.stringify({
        template: "timesheet",
        chatId: "-1001",
        data: { title: "Табель", rows: [{ date: "2026-12-01", employee: "Иван", hours: 8, status: "Ожидает" }] },
      }),
    });
    const widget = ((await created.json()) as { widget: { id: string } }).widget;
    const sentRes = await authed(owner, `/api/mini/widgets/${widget.id}/send`, {
      method: "POST",
      body: JSON.stringify({ chatId: "-1001" }),
    });
    const sentBody = (await sentRes.json()) as { url: string };
    const route = decodeURIComponent(new URL(sentBody.url).searchParams.get("startapp") ?? "");
    const launch = parseWidgetRoute(route)?.token ?? "";
    assert.ok(launch);

    const memberToken = await widgetTokenFor(MEMBER_ID);
    const memberRes = await app.request(`/api/widgets/${widget.id}`, {
      headers: { Authorization: `Bearer ${memberToken}`, "X-Widget-Launch-Token": launch },
    });
    assert.equal(memberRes.status, 200);
    const memberBody = (await memberRes.json()) as { widget: { id: string; viewer: { isOwner: boolean; userId: string } } };
    assert.equal(memberBody.widget.viewer.isOwner, false);
    assert.equal(memberBody.widget.viewer.userId, MEMBER_ID);

    const noToken = await app.request(`/api/widgets/${widget.id}`, {
      headers: { Authorization: `Bearer ${memberToken}` },
    });
    assert.equal(noToken.status, 403);
    assert.equal(((await noToken.json()) as { error: string }).error, "launch_token_required");

    const outsiderToken = await widgetTokenFor(OUTSIDER_ID);
    const outsiderRes = await app.request(`/api/widgets/${widget.id}`, {
      headers: { Authorization: `Bearer ${outsiderToken}`, "X-Widget-Launch-Token": launch },
    });
    assert.equal(outsiderRes.status, 403);
    assert.equal(((await outsiderRes.json()) as { error: string }).error, "not_chat_member");

    membership[`-1001:${OUTSIDER_ID}`] = null;
    const unverifiedToken = await widgetTokenFor(OUTSIDER_ID);
    const unverifiedRes = await app.request(`/api/widgets/${widget.id}`, {
      headers: { Authorization: `Bearer ${unverifiedToken}`, "X-Widget-Launch-Token": launch },
    });
    // Strict chat widgets fail closed when membership cannot be verified.
    assert.equal(unverifiedRes.status, 403);
    assert.equal(((await unverifiedRes.json()) as { error: string }).error, "membership_unverified");

    const tokenWidgetCreated = await authed(owner, "/api/mini/widgets", {
      method: "POST",
      body: JSON.stringify({
        template: "timesheet",
        access: { mode: "chat", chatId: "-1001", membership: "token" },
        data: { title: "Публичный табель", rows: [{ date: "2026-12-01", employee: "Иван", hours: 8, status: "Ожидает" }] },
      }),
    });
    const tokenWidget = ((await tokenWidgetCreated.json()) as { widget: { id: string } }).widget;
    const tokenSent = await authed(owner, `/api/mini/widgets/${tokenWidget.id}/send`, {
      method: "POST",
      body: JSON.stringify({ chatId: "-1001" }),
    });
    const tokenRoute = decodeURIComponent(new URL(((await tokenSent.json()) as { url: string }).url).searchParams.get("startapp") ?? "");
    const tokenLaunch = parseWidgetRoute(tokenRoute)?.token ?? "";
    assert.ok(tokenLaunch);
    const tokenModeToken = await widgetTokenFor(OUTSIDER_ID);
    membership[`-1001:${OUTSIDER_ID}`] = null;
    const tokenModeRes = await app.request(`/api/widgets/${tokenWidget.id}`, {
      headers: { Authorization: `Bearer ${tokenModeToken}`, "X-Widget-Launch-Token": tokenLaunch },
    });
    assert.equal(tokenModeRes.status, 200);
    assert.equal(((await tokenModeRes.json()) as { widget: { viewer: { isOwner: boolean } } }).widget.viewer.isOwner, false);

    const ownerWidgetToken = await widgetTokenFor(OWNER_ID);
    const ownerPreview = await app.request(`/api/widgets/${widget.id}`, {
      headers: { Authorization: `Bearer ${ownerWidgetToken}` },
    });
    assert.equal(ownerPreview.status, 200);
    assert.equal(((await ownerPreview.json()) as { widget: { viewer: { isOwner: boolean } } }).widget.viewer.isOwner, true);
  });

  it("runs allowed actions with idempotency and enforces permissions", async () => {
    const owner = await ownerToken();
    const created = await authed(owner, "/api/mini/widgets", {
      method: "POST",
      body: JSON.stringify({
        template: "timesheet",
        chatId: "-1001",
        data: { title: "Табель действий", rows: [{ date: "2026-12-01", employee: "Иван", hours: 8, status: "Ожидает" }] },
      }),
    });
    const widget = ((await created.json()) as { widget: { id: string } }).widget;
    const ownerWidgetToken = await widgetTokenFor(OWNER_ID);
    const action = await app.request(`/api/widgets/${widget.id}/actions/timesheet.approve`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${ownerWidgetToken}`,
        "Content-Type": "application/json",
        "Idempotency-Key": "approve-1",
      },
      body: JSON.stringify({ payload: {} }),
    });
    assert.equal(action.status, 200);
    const actionBody = (await action.json()) as { ok: true; actionId: string; result: { status: string }; idempotent?: boolean };
    assert.equal(actionBody.result.status, "handled");
    assert.equal(actionBody.idempotent, undefined);

    const repeated = await app.request(`/api/widgets/${widget.id}/actions/timesheet.approve`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${ownerWidgetToken}`,
        "Content-Type": "application/json",
        "Idempotency-Key": "approve-1",
      },
      body: JSON.stringify({}),
    });
    assert.equal(repeated.status, 200);
    assert.equal(((await repeated.json()) as { idempotent?: boolean }).idempotent, true);

    const unknownAction = await app.request(`/api/widgets/${widget.id}/actions/nope`, {
      method: "POST",
      headers: { Authorization: `Bearer ${ownerWidgetToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(unknownAction.status, 404);

    const memberToken = await widgetTokenFor(MEMBER_ID);
    const forbidden = await app.request(`/api/widgets/${widget.id}/actions/timesheet.approve`, {
      method: "POST",
      headers: { Authorization: `Bearer ${memberToken}`, "Content-Type": "application/json", "X-Widget-Launch-Token": "x" },
      body: JSON.stringify({}),
    });
    assert.equal(forbidden.status, 403);
  });

  it("returns 410 after revoke and supports expiry/delete", async () => {
    const owner = await ownerToken();
    const created = await authed(owner, "/api/mini/widgets", {
      method: "POST",
      body: JSON.stringify({ title: "Временный виджет", description: "Проверка отзыва" }),
    });
    const widget = ((await created.json()) as { widget: { id: string } }).widget;
    const ownerWidgetToken = await widgetTokenFor(OWNER_ID);
    const before = await app.request(`/api/widgets/${widget.id}`, { headers: { Authorization: `Bearer ${ownerWidgetToken}` } });
    assert.equal(before.status, 200);

    await authed(owner, `/api/mini/widgets/${widget.id}`, { method: "PATCH", body: JSON.stringify({ status: "revoked" }) });
    const afterRevoke = await app.request(`/api/widgets/${widget.id}`, { headers: { Authorization: `Bearer ${ownerWidgetToken}` } });
    assert.equal(afterRevoke.status, 410);
    assert.equal(((await afterRevoke.json()) as { error: string }).error, "widget_revoked");

    const deleted = await authed(owner, `/api/mini/widgets/${widget.id}`, { method: "DELETE" });
    assert.equal(deleted.status, 200);
    const missing = await app.request(`/api/widgets/${widget.id}`, { headers: { Authorization: `Bearer ${ownerWidgetToken}` } });
    assert.equal(missing.status, 404);
  });
});
