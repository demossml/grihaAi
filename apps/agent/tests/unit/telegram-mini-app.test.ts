import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import telegramMiniAppTool from "../../.pi/extensions/telegram-mini-app/index.js";
import {
  setTelegramMiniAppSender,
  type TelegramMiniAppSendInput,
} from "../../.pi/extensions/telegram-bot/mini-app-bridge.js";
import { clearSessionContext, setSessionContext } from "../../.pi/extensions/user-rules/context.js";
import {
  buildMiniAppButton,
  buildMiniAppDirectUrl,
  buildMiniAppTelegramLink,
  resolveTelegramMiniAppConfig,
} from "../../src/services/telegram/TelegramMiniAppService.js";
import { TelegramBotController } from "../../.pi/extensions/telegram-bot/TelegramBotController.js";
import type { InlineButton } from "../../src/utils/telegram/session-files.js";

const ENV_KEYS = [
  "GRIHA_MINI_APP_URL",
  "GRIHA_MINI_APP",
  "GRIHA_MINI_APP_SHORT_NAME",
  "GRIHA_BOT_USERNAME",
  "TELEGRAM_BOT_USERNAME",
  "GRIHA_MINI_APP_STARTAPP",
] as const;
const savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));

function restoreEnv() {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
}

interface CapturedTool {
  name: string;
  execute: (
    toolCallId: string,
    params: { route?: string; text?: string },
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
  telegramMiniAppTool(pi);
  if (!captured) throw new Error("tool not registered");
  return captured;
}

const ctx = {
  sessionManager: { getSessionId: () => "sess-mini" },
} as unknown as ExtensionContext;

afterEach(() => {
  setTelegramMiniAppSender(null);
  clearSessionContext("sess-mini");
  restoreEnv();
});

describe("TelegramMiniAppService", () => {
  it("без GRIHA_MINI_APP_URL → null", () => {
    assert.equal(resolveTelegramMiniAppConfig({ env: {} }), null);
  });

  it("URL нормализуется, username без @, дефолтный startapp", () => {
    const config = resolveTelegramMiniAppConfig({
      env: {
        GRIHA_MINI_APP_URL: "https://mini.67coffee.ru/",
        GRIHA_BOT_USERNAME: "@griha_bot",
      },
    });
    assert.equal(config?.url, "https://mini.67coffee.ru");
    assert.equal(config?.shortName, "app");
    assert.equal(config?.botUsername, "griha_bot");
    assert.equal(config?.defaultStartapp, "griha");
  });

  it("private → web_app-кнопка, group → URL-кнопка t.me", () => {
    const config = resolveTelegramMiniAppConfig({
      env: {
        GRIHA_MINI_APP_URL: "https://mini.67coffee.ru",
        GRIHA_BOT_USERNAME: "griha_bot",
      },
    });
    if (!config) throw new Error("config expected");

    const privateButton = buildMiniAppButton({ chatType: "private", config, route: "timesheet" });
    assert.equal(privateButton?.webAppUrl, "https://mini.67coffee.ru/#/timesheet");
    assert.equal(privateButton?.url, undefined);

    const groupButton = buildMiniAppButton({ chatType: "supergroup", config, route: "timesheet" });
    assert.equal(groupButton?.webAppUrl, undefined);
    assert.equal(groupButton?.url, "https://t.me/griha_bot/app?startapp=timesheet");
    assert.equal(buildMiniAppTelegramLink(config), "https://t.me/griha_bot/app?startapp=griha");
    assert.equal(buildMiniAppDirectUrl(config), "https://mini.67coffee.ru/#/griha");
  });

  it("группа без username → null (нужен текстовый URL)", () => {
    const config = resolveTelegramMiniAppConfig({
      env: { GRIHA_MINI_APP_URL: "https://mini.67coffee.ru" },
    });
    if (!config) throw new Error("config expected");
    assert.equal(buildMiniAppButton({ chatType: "group", config }), null);
  });
});

describe("send_mini_app tool", () => {
  it("в личке вызывает sender с chatType=private и возвращает URL", async () => {
    process.env.GRIHA_MINI_APP_URL = "https://mini.67coffee.ru";
    setSessionContext("sess-mini", { chatId: "5700958253", userId: "5700958253" });
    const calls: TelegramMiniAppSendInput[] = [];
    setTelegramMiniAppSender(async (input) => {
      calls.push(input);
      return { ok: true, url: "https://mini.67coffee.ru/#/griha" };
    });

    const res = await loadTool().execute("tc1", { route: "griha" }, null, null, ctx);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].chatId, 5700958253);
    assert.equal(calls[0].chatType, "private");
    assert.equal(calls[0].route, "griha");
    assert.match(res.content[0].text ?? "", /Mini App отправлен/);
  });

  it("в группе передаёт chatType=group", async () => {
    process.env.GRIHA_MINI_APP_URL = "https://mini.67coffee.ru";
    setSessionContext("sess-mini", { chatId: "-1005973582471", userId: "42" });
    const calls: TelegramMiniAppSendInput[] = [];
    setTelegramMiniAppSender(async (input) => {
      calls.push(input);
      return { ok: true, url: "https://t.me/griha_bot/app?startapp=griha" };
    });

    const res = await loadTool().execute("tc1", {}, null, null, ctx);
    assert.equal(calls[0].chatType, "group");
    assert.match(res.content[0].text ?? "", /t\.me\/griha_bot\/app/);
  });

  it("без настроенного Mini App → понятная ошибка", async () => {
    delete process.env.GRIHA_MINI_APP_URL;
    setSessionContext("sess-mini", { chatId: "5700958253", userId: "5700958253" });
    const res = await loadTool().execute("tc1", {}, null, null, ctx);
    assert.match(res.content[0].text ?? "", /GRIHA_MINI_APP_URL/);
  });
});

describe("TelegramBotController.sendMiniAppToChat", () => {
  function makeController(
    sent: Array<{ chatId: number; text: string; inlineButtons?: InlineButton[][] }>,
  ) {
    const fake = {
      on: () => undefined,
      start: async () => undefined,
      stop: async () => undefined,
      api: {
        sendMessage: async (
          chatId: number,
          text: string,
          extra?: { inlineButtons?: InlineButton[][] },
        ) => {
          sent.push({ chatId, text, ...(extra?.inlineButtons ? { inlineButtons: extra.inlineButtons } : {}) });
          return { message_id: 1 };
        },
        sendDocument: async () => undefined,
        sendChatAction: async () => undefined,
        setMyCommands: async () => undefined,
        setMessageReaction: async () => undefined,
        getChatMember: async () => ({ status: "member" }),
      },
    };
    const controller = new TelegramBotController(
      async () => ({ text: "ok" }),
      [42],
      () => fake,
      { getBotSelf: () => ({ id: 1, username: "griha_bot" }) },
    );
    Object.defineProperty(controller, "bot", { value: fake });
    return controller;
  }

  it("private → web_app-кнопка, group → URL-кнопка", async () => {
    process.env.GRIHA_MINI_APP_URL = "https://mini.67coffee.ru";
    const sent: Array<{ chatId: number; text: string; inlineButtons?: InlineButton[][] }> = [];
    const controller = makeController(sent);

    const priv = await controller.sendMiniAppToChat({
      chatId: 42,
      chatType: "private",
      route: "griha",
      text: "Пульт",
    });
    assert.equal(priv.ok, true);
    assert.equal(priv.url, "https://mini.67coffee.ru/#/griha");
    assert.equal(sent[0].inlineButtons?.[0][0].webAppUrl, "https://mini.67coffee.ru/#/griha");

    const group = await controller.sendMiniAppToChat({
      chatId: -100,
      chatType: "group",
      route: "griha",
      text: "Пульт",
    });
    assert.equal(group.ok, true);
    assert.equal(group.url, "https://t.me/griha_bot/app?startapp=griha");
    assert.equal(sent[1].inlineButtons?.[0][0].url, "https://t.me/griha_bot/app?startapp=griha");
    assert.equal(sent[1].inlineButtons?.[0][0].webAppUrl, undefined);
  });
});
