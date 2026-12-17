import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { createWidgetRepository, parseWidgetRoute } from "@griha/widgets";
import telegramMiniWidgets from "../../.pi/extensions/telegram-mini-widgets/index.js";
import {
  setTelegramMiniAppSender,
  type TelegramMiniAppSendInput,
} from "../../.pi/extensions/telegram-bot/mini-app-bridge.js";
import { clearSessionContext, setSessionContext } from "../../.pi/extensions/user-rules/context.js";

const OWNER_ID = "777000111";
const SESSION_ID = "sess-widgets";
const ENV_KEYS = [
  "GRISH_AI_HOME",
  "GRISH_AI_WIDGETS_DB",
  "GRIHA_MINI_OWNER_IDS",
  "GRIHA_MINI_APP_URL",
  "GRIHA_BOT_USERNAME",
  "GRIHA_MINI_APP_SHORT_NAME",
] as const;
const savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
let home = "";

interface CapturedTool {
  name: string;
  execute: (
    toolCallId: string,
    params: Record<string, unknown>,
    signal: unknown,
    onUpdate: unknown,
    ctx: ExtensionContext,
  ) => Promise<{ content: Array<{ type: string; text?: string }>; details?: Record<string, unknown> }>;
}

function loadTools(): Map<string, CapturedTool> {
  const tools = new Map<string, CapturedTool>();
  const pi = {
    registerTool: (tool: unknown) => {
      const captured = tool as CapturedTool;
      tools.set(captured.name, captured);
    },
  } as unknown as ExtensionAPI;
  telegramMiniWidgets(pi);
  return tools;
}

const ctx = {
  sessionManager: { getSessionId: () => SESSION_ID },
} as unknown as ExtensionContext;

function restoreEnv(): void {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-agent-widgets-"));
  process.env.GRISH_AI_HOME = home;
  delete process.env.GRISH_AI_WIDGETS_DB;
  delete process.env.GRIHA_MINI_OWNER_IDS;
  process.env.GRIHA_MINI_APP_URL = "https://mini.example";
  process.env.GRIHA_BOT_USERNAME = "griha_bot";
  process.env.GRIHA_MINI_APP_SHORT_NAME = "app";
  const dir = path.join(home, ".grish-ai");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "config.json"),
    JSON.stringify({
      version: 1,
      provider: "deepseek",
      model: "deepseek-chat",
      apiKey: "sk-test",
      ownerUserId: OWNER_ID,
      aclMode: "closed",
      telegram: { botToken: "123456:TEST" },
    }),
  );
  setSessionContext(SESSION_ID, { chatId: "-1001", userId: OWNER_ID });
});

afterEach(() => {
  setTelegramMiniAppSender(null);
  clearSessionContext(SESSION_ID);
  restoreEnv();
  fs.rmSync(home, { recursive: true, force: true });
});

describe("telegram mini widgets tools", () => {
  it("creates a timesheet widget from data with chat access", async () => {
    const tools = loadTools();
    const create = tools.get("mini_widget_create");
    const update = tools.get("mini_widget_update");
    if (!create) throw new Error("mini_widget_create missing");
    const res = await create.execute("call-1", {
      template: "timesheet",
      chatId: "-1001",
      data: {
        title: "Табель 6.7 Coffee",
        rows: [
          { date: "2026-12-01", employee: "Иван", shift: "09:00–18:00", hours: 8, status: "Подтверждено" },
          { date: "2026-12-02", employee: "Анна", shift: "12:00–21:00", hours: 8, status: "Ожидает" },
        ],
      },
    }, null, null, ctx);
    const details = res.details ?? {};
    assert.match(String(details.widgetId), /^w_[a-z0-9]+$/);
    assert.equal(details.kind, "timesheet");
    assert.equal(details.title, "Табель 6.7 Coffee");

    const repo = createWidgetRepository();
    try {
      const widget = repo.get(String(details.widgetId));
      assert.equal(widget?.access.mode, "chat");
      assert.equal(widget?.access.chatId, "-1001");
      const tabs = widget?.document.blocks.find((b) => b.type === "tabs");
      const nested = tabs && tabs.type === "tabs" ? tabs.tabs.flatMap((tab) => tab.blocks) : [];
      const table = nested.find((b) => b.type === "table");
      const calendar = nested.find((b) => b.type === "calendar");
      assert.equal(table && table.type === "table" ? table.rows.length : -1, 2);
      assert.equal(calendar && calendar.type === "calendar" ? calendar.events.length : -1, 2);
    } finally {
      repo.close();
    }

    const renamed = await update?.execute("call-upd", { widgetId: String(details.widgetId), title: "Табель — обновлён" }, null, null, ctx);
    assert.ok(renamed);
    const repo2 = createWidgetRepository();
    try {
      const updated = repo2.get(String(details.widgetId));
      assert.equal(updated?.title, "Табель — обновлён");
      assert.equal(updated?.version, 2);
      const tabs = updated?.document.blocks.find((b) => b.type === "tabs");
      const nested = tabs && tabs.type === "tabs" ? tabs.tabs.flatMap((tab) => tab.blocks) : [];
      const table = nested.find((b) => b.type === "table");
      assert.equal(table && table.type === "table" ? table.rows.length : -1, 2);
    } finally {
      repo2.close();
    }
  });

  it("sends a group widget with launch token and records the message", async () => {
    const tools = loadTools();
    const create = tools.get("mini_widget_create");
    const send = tools.get("mini_widget_send");
    if (!create || !send) throw new Error("widget tools missing");
    const created = await create.execute("call-1", {
      template: "timesheet",
      chatId: "-1001",
      data: { title: "Табель в группе", rows: [{ date: "2026-12-01", employee: "Иван", hours: 8, status: "Ожидает" }] },
    }, null, null, ctx);
    const widgetId = String((created.details ?? {}).widgetId);
    const sent: TelegramMiniAppSendInput[] = [];
    setTelegramMiniAppSender(async (input) => {
      sent.push(input);
      return { ok: true, url: "https://t.me/griha_bot/app?startapp=w_test", messageId: 321, buttonKind: "url" };
    });
    const res = await send.execute("call-2", { widgetId }, null, null, ctx);
    assert.equal(res.details?.chatId, "-1001");
    assert.equal(res.details?.messageId, 321);
    assert.equal(res.details?.buttonKind, "url");
    assert.equal(sent.length, 1);
    const input = sent[0]!;
    assert.equal(input.chatType, "group");
    assert.ok(input.route);
    const parsed = parseWidgetRoute(input.route);
    assert.equal(parsed?.widgetId, widgetId);
    assert.ok(parsed?.token);
    assert.match(input.caption ?? "", /Табель в группе/);
    assert.equal(input.buttonText, "Открыть виджет");

    const repo = createWidgetRepository();
    try {
      const messages = repo.listMessages(widgetId);
      assert.equal(messages.length, 1);
      assert.equal(messages[0]?.chatId, "-1001");
      const events = repo.listEvents(widgetId);
      assert.ok(events.some((e) => e.event === "sent"));
    } finally {
      repo.close();
    }
  });

  it("sends a private widget with a plain widget route and enforces owner", async () => {
    clearSessionContext(SESSION_ID);
    setSessionContext(SESSION_ID, { chatId: OWNER_ID, userId: OWNER_ID });
    const tools = loadTools();
    const create = tools.get("mini_widget_create");
    const send = tools.get("mini_widget_send");
    if (!create || !send) throw new Error("widget tools missing");
    const created = await create.execute("call-1", {
      title: "Мой отчёт",
      description: "Личный виджет",
    }, null, null, ctx);
    const widgetId = String((created.details ?? {}).widgetId);
    const sent: TelegramMiniAppSendInput[] = [];
    setTelegramMiniAppSender(async (input) => {
      sent.push(input);
      return { ok: true, url: `https://mini.example/#/${input.route}`, messageId: 42, buttonKind: "web_app" };
    });
    const res = await send.execute("call-2", { widgetId, chatId: OWNER_ID }, null, null, ctx);
    assert.equal(res.details?.buttonKind, "web_app");
    assert.equal(sent[0]?.route, widgetId);
    assert.equal(sent[0]?.chatType, "private");

    clearSessionContext(SESSION_ID);
    setSessionContext(SESSION_ID, { chatId: "5700958253", userId: "111222333" });
    const denied = await create.execute("call-3", { title: "Чужой виджет" }, null, null, ctx);
    assert.match(String(denied.details?.error), /владелец/i);

    const repo = createWidgetRepository();
    try {
      const list = repo.list(OWNER_ID);
      assert.equal(list.length, 1);
    } finally {
      repo.close();
    }
  });

  it("rejects invalid documents and group send without chat access", async () => {
    const tools = loadTools();
    const create = tools.get("mini_widget_create");
    const send = tools.get("mini_widget_send");
    if (!create || !send) throw new Error("widget tools missing");
    const invalid = await create.execute("call-1", {
      document: { schemaVersion: 1, kind: "custom", title: "Bad", blocks: [{ type: "html", text: "<script>" }] },
    }, null, null, ctx);
    assert.match(String(invalid.details?.error), /проверку/i);

    const created = await create.execute("call-2", { title: "Без группы" }, null, null, ctx);
    const widgetId = String((created.details ?? {}).widgetId);
    setTelegramMiniAppSender(async () => ({ ok: true, url: "https://mini.example", buttonKind: "url" }));
    const sent = await send.execute("call-3", { widgetId, chatId: "-1001" }, null, null, ctx);
    assert.equal(sent.details?.chatId, "-1001");
    const repo = createWidgetRepository();
    try {
      const bound = repo.get(widgetId);
      assert.equal(bound?.access.mode, "chat");
      assert.equal(bound?.access.chatId, "-1001");
    } finally {
      repo.close();
    }
  });
});
