import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ChatRegistryService } from "../../src/services/telegram/ChatRegistryService.js";
import { GroupDiscoveryService } from "../../src/services/telegram/GroupDiscoveryService.js";
import {
  TelegramCapabilitiesService,
  type TelegramCapabilitiesApi,
} from "../../src/services/telegram/TelegramCapabilitiesService.js";
import { OnboardingService } from "../../src/services/telegram/OnboardingService.js";

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

function registry(): ChatRegistryService {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tg-discovery-"));
  dirs.push(dir);
  return new ChatRegistryService(path.join(dir, "telegram.sqlite"));
}

function fakeApi(opts: {
  status?: string;
  readAll?: boolean;
  privacy?: string;
  delete?: boolean;
  restrict?: boolean;
  pin?: boolean;
  fail?: boolean;
} = {}): TelegramCapabilitiesApi & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    async getMe() {
      calls.push("getMe");
      if (opts.fail) throw new Error("api down");
      return {
        id: 10,
        username: "griha_bot",
        can_read_all_group_messages: opts.readAll ?? false,
        privacy_mode: opts.privacy ?? "enabled",
      };
    },
    async getChat(chatId: number) {
      calls.push(`getChat:${chatId}`);
      return { id: chatId, type: "supergroup", title: "Отдел" };
    },
    async getChatAdministrators(chatId: number) {
      calls.push(`getChatAdministrators:${chatId}`);
      return [{ status: "administrator", user: { id: 10, is_bot: true } }];
    },
    async getChatMember(chatId: number, userId: number) {
      calls.push(`getChatMember:${chatId}:${userId}`);
      return {
        status: opts.status ?? "member",
        can_delete_messages: opts.delete,
        can_restrict_members: opts.restrict,
        can_pin_messages: opts.pin,
      };
    },
  };
}

describe("TelegramCapabilitiesService", () => {
  it("administrator gets read-all and permissions; cached; diagnose has no privacy blocker", async () => {
    const api = fakeApi({ status: "administrator", delete: true, restrict: true, pin: true });
    const caps = new TelegramCapabilitiesService({ api });
    const first = await caps.refresh("-1001");
    assert.equal(first.botIsAdmin, true);
    assert.equal(first.botCanReadAll, true);
    assert.equal(first.canDeleteMessages, true);

    await caps.getCapabilities("-1001");
    assert.equal(api.calls.filter((c) => c === "getChatMember:-1001:10").length, 1, "cache hit");

    const diag = await caps.diagnose("-1001");
    assert.equal(diag.blockers.includes("privacy-mode"), false);
    assert.equal(diag.blockers.includes("not-admin"), false);
    assert.ok(diag.summary.includes("админ: да"));
  });

  it("member with privacy mode is blocked and diagnosed", async () => {
    const api = fakeApi({ status: "member", readAll: false, privacy: "enabled" });
    const caps = new TelegramCapabilitiesService({ api });
    const diag = await caps.diagnose("-1002");
    assert.equal(diag.capabilities.botIsAdmin, false);
    assert.equal(diag.capabilities.botCanReadAll, false);
    assert.ok(diag.blockers.includes("privacy-mode"));
    assert.ok(diag.summary.includes("Сделайте бота администратором"));
  });

  it("API error fails closed", async () => {
    const api = fakeApi({ fail: true });
    const caps = new TelegramCapabilitiesService({ api });
    const diag = await caps.diagnose("-1003");
    assert.equal(diag.capabilities.botIsAdmin, false);
    assert.equal(diag.capabilities.botCanReadAll, false);
    assert.ok(diag.blockers.includes("api-error"));
  });
});

describe("GroupDiscoveryService", () => {
  it("unknown group inbound → pending + owner notification once", async () => {
    const reg = registry();
    const notifications: string[] = [];
    const discovery = new GroupDiscoveryService({
      registry: reg,
      notifyNewGroup: (rec) => {
        notifications.push(rec.chatId);
      },
    });
    const first = await discovery.observeInbound({
      chatId: "-2001",
      chatType: "supergroup",
      chatTitle: "Новая",
      actorUserId: "42",
    });
    assert.equal(first.created, true);
    assert.equal(first.action, "discovered");
    assert.equal(reg.get("-2001")?.status, "pending");
    assert.deepEqual(notifications, ["-2001"]);

    const second = await discovery.observeInbound({
      chatId: "-2001",
      chatType: "supergroup",
      chatTitle: "Новая",
      actorUserId: "42",
    });
    assert.equal(second.created, false);
    assert.deepEqual(notifications, ["-2001"], "повторное сообщение не спамит");
    reg.close();
  });

  it("my_chat_member add then remove archives and reactivates", async () => {
    const reg = registry();
    const discovery = new GroupDiscoveryService({
      registry: reg,
      capabilities: new TelegramCapabilitiesService({
        api: fakeApi({ status: "administrator", readAll: true }),
      }),
    });
    const added = await discovery.handleMyChatMember({
      oldStatus: "left",
      newStatus: "member",
      chat: { id: -2002, type: "group", title: "Группа" },
      from: { id: 42 },
    });
    assert.equal(added?.action, "pending");
    assert.equal(reg.get("-2002")?.status, "pending");
    assert.equal(reg.get("-2002")?.capabilities?.botIsAdmin, true);

    const removed = await discovery.handleMyChatMember({
      oldStatus: "member",
      newStatus: "left",
      chat: { id: -2002, type: "group", title: "Группа" },
      from: { id: 42 },
    });
    assert.equal(removed?.action, "archived");
    assert.equal(reg.get("-2002")?.status, "archived");
    reg.close();
  });

  it("migrateChat moves registry record and runs callbacks exactly once", async () => {
    const reg = registry();
    reg.ensureFromInbound({ chatId: "-2003", chatTitle: "Old" });
    reg.markCompleted("-2003", "team");
    let calls = 0;
    const discovery = new GroupDiscoveryService({
      registry: reg,
      migrations: [
        (from, to) => {
          assert.equal(from, "-2003");
          assert.equal(to, "-2004");
          calls++;
        },
      ],
    });
    const res = await discovery.migrateChat("-2003", "-2004", "u1");
    assert.equal(res?.action, "migrated");
    assert.equal(calls, 1);
    assert.equal(reg.get("-2004")?.migratedFrom, "-2003");
    assert.equal(reg.get("-2004")?.status, "active");

    await discovery.migrateChat("-2003", "-2004", "u1");
    assert.equal(calls, 1, "идемпотентно");
    reg.close();
  });

  it("migration callback failure is retried (migration not marked done)", async () => {
    const reg = registry();
    reg.ensureFromInbound({ chatId: "-2005" });
    let fail = true;
    const discovery = new GroupDiscoveryService({
      registry: reg,
      migrations: [
        () => {
          if (fail) throw new Error("db busy");
        },
      ],
    });
    await assert.rejects(() => discovery.migrateChat("-2005", "-2006"), /callback 0 failed/);
    assert.equal(reg.hasMigration("-2005", "-2006"), false);
    fail = false;
    const res = await discovery.migrateChat("-2005", "-2006");
    assert.equal(res?.action, "migrated");
    assert.equal(reg.hasMigration("-2005", "-2006"), true);
    reg.close();
  });
});

describe("OnboardingService", () => {
  it("chat_shared creates pending record and pair code binds workspace", () => {
    const reg = registry();
    const onboarding = new OnboardingService({ registry: reg });
    const record = onboarding.handleChatShared({
      chatId: "-3001",
      title: "Филиал",
      actorUserId: "42",
    });
    assert.equal(record.status, "pending");
    assert.equal(reg.listMembers("-3001")[0]?.role, "owner");

    const { code } = onboarding.createPairingCode({
      targetType: "chat",
      targetId: "-3001",
      workspaceId: "cafe-67",
      scopes: ["chat:read"],
    });
    assert.equal(onboarding.claimPairingCode(code)?.workspaceId, "cafe-67");
    assert.equal(onboarding.claimPairingCode(code), null);
    reg.close();
  });
});
