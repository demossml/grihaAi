import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { UserRule } from "@griha/shared-types";
import {
  evaluatePolicy,
  evaluateRulesForTurn,
  rulesToEffectivePolicy,
} from "../../src/services/policy/ChatPolicyEngine.js";
import {
  authorizeCommand,
  parseBotCommand,
} from "../../src/services/telegram/CommandRouter.js";
import { TelegramSessionRouter } from "../../src/services/telegram/SessionRouter.js";
import { TelegramBridge } from "../../.pi/extensions/telegram-bot/TelegramBridge.js";
import { UserRulesService } from "../../.pi/extensions/user-rules/UserRulesService.js";
import { runRulesCommand } from "../../.pi/extensions/user-rules/commands.js";
import { ChatSetupService } from "../../.pi/extensions/chat-setup/ChatSetupService.js";
import { normalizeTelegramUpdate } from "../../.pi/extensions/telegram-bot/normalizer.js";
import { makeGuardedRulesHandler } from "../../.pi/extensions/telegram-bot/rules-auth.js";

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

function tmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tg-v2-unit-"));
  dirs.push(dir);
  return dir;
}

const groupInput = (extra: Record<string, unknown> = {}) => ({
  chatId: "-100",
  fromUserId: "42",
  text: "привет",
  isGroup: true,
  groupConfigured: true,
  ...extra,
});

describe("ChatPolicyEngine visibility", () => {
  it("shared_group без admin/read-all → visibility-needs-admin", () => {
    const policy = rulesToEffectivePolicy([], { visibility: "shared_group" });
    const d = evaluatePolicy(policy, groupInput({ botCanReadAll: false, botIsAdmin: false }));
    assert.equal(d.process, false);
    assert.equal(d.blockReason, "visibility-needs-admin");
  });

  it("shared_group с admin → агент разрешён", () => {
    const policy = rulesToEffectivePolicy([], { visibility: "shared_group" });
    const d = evaluatePolicy(policy, groupInput({ botCanReadAll: true, botIsAdmin: true }));
    assert.equal(d.process, true);
    assert.equal(d.visibility, "shared_group");
  });

  it("archive_only → archive=true, process=false", () => {
    const policy = rulesToEffectivePolicy([], { visibility: "archive_only" });
    const d = evaluatePolicy(policy, groupInput());
    assert.equal(d.archive, true);
    assert.equal(d.process, false);
    assert.equal(d.suppressReply, true);
  });

  it("prefilter adapter preserves require_mention and listen_only blockReason", () => {
    const rules: UserRule[] = [
      {
        id: "r1",
        scope: "chat",
        chatId: "-100",
        text: "require_mention = true",
        kind: "hard",
        enabled: true,
        key: "require_mention",
        value: true,
        createdAt: "t",
        updatedAt: "t",
      },
    ];
    assert.equal(evaluateRulesForTurn(rules, groupInput()).reason, "require_mention");
    const listen = evaluateRulesForTurn(
      [],
      groupInput(),
      { listenOnly: true },
    );
    assert.equal(listen.reason, "listen_only");
    assert.equal(listen.archive, true);
    assert.equal(listen.suppressReply, true);
  });
});

describe("CommandRouter", () => {
  it("parses /cmd@bot and args; normalizes only self-addressed commands", () => {
    const self = parseBotCommand("/rules@Griha_Bot add не отвечай", "griha_bot");
    assert.equal(self?.name, "rules");
    assert.equal(self?.args, "add не отвечай");
    assert.equal(self?.addressedToOther, false);
    assert.equal(self?.normalized, "/rules add не отвечай");

    const other = parseBotCommand("/rules@other_bot add", "griha_bot");
    assert.equal(other?.addressedToOther, true);
    assert.equal(other?.normalized, "/rules@other_bot add");

    const deep = parseBotCommand("/start setup_-100", "griha_bot");
    assert.equal(deep?.args, "setup_-100");
    assert.equal(deep?.normalized, "/start setup_-100");
  });

  it("authorizer enforces pending group, management and ACL gates", () => {
    const base = {
      chatType: "supergroup",
      chatId: "-100",
      userId: "42",
      aclAllowed: true,
      canManage: true,
    };
    const setup = parseBotCommand("/setup", "bot")!;
    assert.equal(
      authorizeCommand({ ...base, command: setup, groupConfigured: false }).reason,
      "group-not-configured",
    );
    assert.equal(
      authorizeCommand({ ...base, command: setup, groupConfigured: true, canManage: false }).reason,
      "not-manager",
    );
    const cancel = parseBotCommand("/cancel", "bot")!;
    assert.equal(
      authorizeCommand({ ...base, command: cancel, groupConfigured: true, aclAllowed: false }).reason,
      "acl-denied",
    );
    assert.equal(
      authorizeCommand({ ...base, command: setup, groupConfigured: true }).allowed,
      true,
    );
  });
});

describe("TelegramSessionRouter", () => {
  it("per-user default and shared group key", () => {
    const perUser = new TelegramSessionRouter();
    assert.equal(
      perUser.key({ userId: 42, chatId: -100, threadId: "15", chatType: "supergroup" }),
      "tg:42:-100:t:15",
    );
    const shared = new TelegramSessionRouter({ groupScope: "shared_group" });
    assert.equal(
      shared.key({ userId: 42, chatId: -100, threadId: "15", chatType: "supergroup" }),
      "tg:group:-100:t:15",
    );
    assert.equal(
      shared.key({ userId: 42, chatId: 42, chatType: "private" }),
      "tg:42:42",
    );
  });
});

describe("TelegramBridge V2 integration", () => {
  it("handles /rules@bot and routes args to handler", async () => {
    let seenArgs = "";
    let sent = "";
    const bridge = new TelegramBridge(
      [123],
      async () => ({ text: "x" }),
      async (_c, text) => {
        sent = text;
      },
      {
        botUsername: "griha_bot",
        rulesHandler: (args) => {
          seenArgs = args;
          return "ok-rules";
        },
      },
    );
    const res = await bridge.handleUpdate({
      updateId: 1,
      message: {
        from: { id: 123 },
        chat: { id: -100, type: "supergroup" },
        groupConfigured: true,
        text: "/rules@griha_bot add кратко",
      },
    });
    assert.equal(res.handled, true);
    assert.equal(seenArgs, "add кратко");
    assert.equal(sent, "ok-rules");
  });

  it("ignores commands addressed to another bot", async () => {
    let called = false;
    const bridge = new TelegramBridge(
      [123],
      async () => {
        called = true;
        return { text: "x" };
      },
      async () => undefined,
      { botUsername: "griha_bot" },
    );
    const res = await bridge.handleUpdate({
      updateId: 2,
      message: {
        from: { id: 123 },
        chat: { id: -100, type: "supergroup" },
        groupConfigured: true,
        text: "/rules@other_bot list",
      },
    });
    assert.equal(res.reason, "other-bot-command");
    assert.equal(called, false);
  });

  it("commandAuthorizer denies pending group and sends its message", async () => {
    const sent: string[] = [];
    let agentCalled = false;
    const bridge = new TelegramBridge(
      [123],
      async () => {
        agentCalled = true;
        return { text: "x" };
      },
      async (_c, text) => {
        sent.push(text);
      },
      {
        botUsername: "griha_bot",
        commandAuthorizer: (input) =>
          authorizeCommand({
            ...input,
            groupConfigured: false,
            aclAllowed: true,
            canManage: true,
          }),
      },
    );
    const res = await bridge.handleUpdate({
      updateId: 3,
      message: {
        from: { id: 123 },
        chat: { id: -100, type: "supergroup" },
        groupConfigured: false,
        text: "/usage",
      },
    });
    assert.equal(res.reason, "command-denied:group-not-configured");
    assert.equal(agentCalled, false);
    assert.ok(sent[0]?.includes("не настроена"));
  });

  it("sessionKeyBuilder is used for shared group sessions", async () => {
    const seen: string[] = [];
    const bridge = new TelegramBridge(
      [123],
      async (input) => {
        seen.push(input.sessionKey);
        return { text: "ok" };
      },
      async () => undefined,
      {
        sessionKeyBuilder: ({ chatId, threadId, chatType }) =>
          chatType === "supergroup"
            ? `tg:group:${chatId}${threadId ? `:t:${threadId}` : ""}`
            : `tg:user:${chatId}`,
      },
    );
    await bridge.handleUpdate({
      updateId: 4,
      message: {
        from: { id: 123 },
        chat: { id: -100, type: "supergroup" },
        groupConfigured: true,
        threadId: "7",
        text: "привет",
      },
    });
    assert.deepEqual(seen, ["tg:group:-100:t:7"]);
  });

  it("dispatches /diagnose and /visibility through V2 handlers", async () => {
    const sent: string[] = [];
    const bridge = new TelegramBridge(
      [123],
      async () => ({ text: "x" }),
      async (_c, text) => {
        sent.push(text);
      },
      {
        diagnoseHandler: (args, ctx) => `diag:${args || ctx.chatId}`,
        visibilityHandler: (args, ctx) => `vis:${ctx.chatId}:${args}`,
      },
    );
    await bridge.handleUpdate({
      updateId: 6,
      message: {
        from: { id: 123 },
        chat: { id: -100, type: "supergroup" },
        groupConfigured: true,
        text: "/diagnose",
      },
    });
    await bridge.handleUpdate({
      updateId: 7,
      message: {
        from: { id: 123 },
        chat: { id: -100, type: "supergroup" },
        groupConfigured: true,
        text: "/visibility shared_group",
      },
    });
    assert.deepEqual(sent, ["diag:-100", "vis:-100:shared_group"]);
  });

  it("onChatShared handles Telegram chat picker result", async () => {
    const shared: string[] = [];
    const bridge = new TelegramBridge(
      [123],
      async () => ({ text: "x" }),
      async () => undefined,
      {
        onChatShared: (input) => {
          shared.push(input.chatId);
        },
      },
    );
    const res = await bridge.handleUpdate({
      updateId: 5,
      message: {
        from: { id: 123 },
        chat: { id: 123, type: "private" },
        chatShared: { chatId: "-1009", title: "Новая" },
      },
    });
    assert.equal(res.reason, "chat-shared");
    assert.deepEqual(shared, ["-1009"]);
  });
});

describe("custom onboarding requester and scoped rule prefix", () => {
  it("custom requester can be another admin, not only addedBy", async () => {
    const dir = tmpDir();
    const rules = new UserRulesService(path.join(dir, "rules.sqlite"));
    rules.init();
    const setup = new ChatSetupService(path.join(dir, "chat-setup.json"), rules);
    await setup.markPending({ chatId: "-500", chatType: "group", addedByUserId: "42" });
    await setup.beginCustom("-500", "99");
    assert.equal((await setup.getWaitingForActor("99"))?.chatId, "-500");
    assert.equal(await setup.getWaitingForActor("42"), null);
    rules.close();
  });

  it("/rules delete resolves chat-scoped prefix shown by list", () => {
    const dir = tmpDir();
    const svc = new UserRulesService(path.join(dir, "rules.sqlite"));
    svc.init();
    const rule = svc.add({ scope: "chat", chatId: "-500", text: "отвечай кратко" });
    const list = runRulesCommand(svc, "list", { chatId: "-500" });
    assert.ok(list.includes(rule.id.slice(0, 8)));
    const reply = runRulesCommand(svc, `delete ${rule.id.slice(0, 8)}`, { chatId: "-500" });
    assert.ok(reply.includes("удалено"));
    assert.equal(svc.get(rule.id), null);
    svc.close();
  });
});

describe("rules production wiring", () => {
  it("uses getChatMember from controller call deps (fixes group /rules auth)", async () => {
    let invoked = 0;
    const handler = makeGuardedRulesHandler({
      run: () => {
        invoked++;
        return "OK";
      },
      users: { canManage: async () => false },
    });
    const reply = await handler(
      "add кратко",
      { chatId: "-100", userId: "42", chatType: "supergroup" },
      { getChatMember: async () => ({ status: "administrator" }) },
    );
    assert.equal(reply, "OK");
    assert.equal(invoked, 1);
  });
});

describe("normalizer V2 fields", () => {
  it("extracts migrate_to_chat_id, chat_shared and bot_command mention", () => {
    const migrated = normalizeTelegramUpdate({
      update: { update_id: 1 },
      message: {
        chat: { id: -100, type: "group" },
        message_id: 1,
        migrate_to_chat_id: -100123,
      },
    });
    assert.equal(migrated?.message.isService, true);
    assert.equal(migrated?.message.migrateToChatId, "-100123");

    const shared = normalizeTelegramUpdate({
      update: { update_id: 2 },
      message: {
        from: { id: 42 },
        chat: { id: 42, type: "private" },
        message_id: 2,
        chat_shared: { request_id: 1, chat_id: -1009, title: "Новая" },
      },
    });
    assert.deepEqual(shared?.message.chatShared, { chatId: "-1009", title: "Новая", username: undefined });

    const command = normalizeTelegramUpdate(
      {
        update: { update_id: 3 },
        message: {
          from: { id: 42 },
          chat: { id: -100, type: "supergroup" },
          message_id: 3,
          text: "/rules@griha_bot list",
          entities: [{ type: "bot_command", offset: 0, length: 18 }],
        },
      },
      { botSelf: { id: 10, username: "griha_bot" } },
    );
    assert.equal(command?.message.botMentioned, true);
  });
});
