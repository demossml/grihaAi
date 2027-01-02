import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import telegramWidgetSend from "../../.pi/extensions/telegram-widget-send/index.js";
import { setTelegramWidgetRawCall } from "../../.pi/extensions/telegram-bot/widget-send-bridge.js";
import { clearSessionContext, setSessionContext } from "../../.pi/extensions/user-rules/context.js";
import {
  getLastTelegramWidgetBlocked,
  resetTelegramWidgetBlockedForTests,
} from "../../src/services/telegram/TelegramWidgetService.js";

const originalFlag = process.env.GRIHA_TG_WIDGETS;

interface CapturedTool {
  name: string;
  execute: (
    toolCallId: string,
    params: { html: string; caption?: string },
    signal: unknown,
    onUpdate: unknown,
    ctx: ExtensionContext,
  ) => Promise<{ content: Array<{ type: string; text?: string }>; details?: Record<string, unknown> }>;
}

function loadTool(): CapturedTool {
  let captured: CapturedTool | null = null;
  const pi = {
    registerTool: (t: unknown) => {
      captured = t as CapturedTool;
    },
  } as unknown as ExtensionAPI;
  telegramWidgetSend(pi);
  if (!captured) throw new Error("tool not registered");
  return captured;
}

const ctx = {
  sessionManager: { getSessionId: () => "sess-widget" },
} as unknown as ExtensionContext;

afterEach(() => {
  setTelegramWidgetRawCall(null);
  clearSessionContext("sess-widget");
  resetTelegramWidgetBlockedForTests();
  if (originalFlag === undefined) delete process.env.GRIHA_TG_WIDGETS;
  else process.env.GRIHA_TG_WIDGETS = originalFlag;
});

describe("send_widget tool", () => {
  it("отправляет HTML через sendWidget в личке и возвращает message_id", async () => {
    process.env.GRIHA_TG_WIDGETS = "1";
    setSessionContext("sess-widget", { chatId: "5700958253", userId: "5700958253" });
    const calls: Array<{ method: string; payload: Record<string, unknown> }> = [];
    setTelegramWidgetRawCall(() => async (method, payload) => {
      calls.push({ method, payload });
      return { message_id: 123, widget: { id: "w1" } };
    });

    const res = await loadTool().execute(
      "tc1",
      { html: "<!doctype html><html><body><h1>Привет</h1></body></html>", caption: "Моя страница" },
      null,
      null,
      ctx,
    );

    assert.equal(calls.length, 1);
    assert.equal(calls[0].method, "sendWidget");
    assert.equal(calls[0].payload.chat_id, 5700958253);
    assert.equal(calls[0].payload.caption, "Моя страница");
    assert.equal(calls[0].payload.allow_queries, false);
    assert.match(res.content[0].text ?? "", /HTML-виджет отправлен/);
    assert.match(res.content[0].text ?? "", /message_id=123/);
  });

  it("в группе отказывает до вызова API (production: только личка)", async () => {
    process.env.GRIHA_TG_WIDGETS = "1";
    setSessionContext("sess-widget", { chatId: "-100123", userId: "42" });
    let calls = 0;
    setTelegramWidgetRawCall(() => async () => {
      calls++;
      return { message_id: 1 };
    });

    const res = await loadTool().execute(
      "tc1",
      { html: "<!doctype html><html><body>group</body></html>" },
      null,
      null,
      ctx,
    );

    assert.equal(calls, 0);
    assert.match(res.content[0].text ?? "", /только в личке/);
  });

  it("Telegram INPUT_MEDIA_WIDGET_NOT_ALLOWED → один вызов, без ретрая, направляет в send_mini_app", async () => {
    process.env.GRIHA_TG_WIDGETS = "1";
    process.env.GRIHA_MINI_APP_URL = "https://mini.67coffee.ru";
    setSessionContext("sess-widget", { chatId: "5700958253", userId: "5700958253" });
    let calls = 0;
    setTelegramWidgetRawCall(() => async () => {
      calls++;
      throw new Error("Bad Request: INPUT_MEDIA_WIDGET_NOT_ALLOWED");
    });

    const res = await loadTool().execute(
      "tc1",
      { html: "<!doctype html><html><body>blocked</body></html>" },
      null,
      null,
      ctx,
    );

    assert.equal(calls, 1, "никаких повторов sendWidget");
    assert.match(res.content[0].text ?? "", /INPUT_MEDIA_WIDGET_NOT_ALLOWED/);
    assert.match(res.content[0].text ?? "", /send_mini_app/);
    assert.match(res.content[0].text ?? "", /https:\/\/mini\.67coffee\.ru/);
    assert.equal(getLastTelegramWidgetBlocked()?.code, "INPUT_MEDIA_WIDGET_NOT_ALLOWED");
    delete process.env.GRIHA_MINI_APP_URL;
  });

  it("отправляет без env-флага (флаги удалены)", async () => {
    delete process.env.GRIHA_TG_WIDGETS;
    setSessionContext("sess-widget", { chatId: "5700958253", userId: "5700958253" });
    let calls = 0;
    setTelegramWidgetRawCall(() => async () => {
      calls++;
      return { message_id: 7 };
    });

    const res = await loadTool().execute(
      "tc1",
      { html: "<!doctype html><html><body>always on</body></html>" },
      null,
      null,
      ctx,
    );

    assert.equal(calls, 1);
    assert.match(res.content[0].text ?? "", /message_id=7/);
  });
});
