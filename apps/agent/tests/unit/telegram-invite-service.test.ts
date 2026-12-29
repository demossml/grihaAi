import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openSecretaryStore, type SecretaryStore } from "@griha/secretary-data";
import { TelegramBridge } from "../../.pi/extensions/telegram-bot/TelegramBridge.js";
import type { TgUpdate } from "../../.pi/extensions/telegram-bot/TelegramBridge.js";
import { UsersService } from "../../src/services/UsersService.js";
import {
  buildPwaAppUrl,
  buildPwaInviteUrl,
  handleTelegramInviteCommand,
  handleTelegramJoinCommand,
  parseInviteCommand,
  type TelegramInviteDeps,
} from "../../src/services/telegram/TelegramInviteService.js";

const tmpDirs: string[] = [];

function makeHarness(overrides: Partial<TelegramInviteDeps> = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tg-invite-"));
  tmpDirs.push(dir);
  const dbFile = path.join(dir, "secretary.sqlite");
  const users = new UsersService(path.join(dir, "users.json"), { aclMode: "closed" });
  const deps: TelegramInviteDeps = {
    openStore: () => openSecretaryStore(dbFile),
    users,
    pwaEnabled: false,
    appBaseUrl: "https://pwa.example",
    ...overrides,
  };
  const inspect = <T>(fn: (store: SecretaryStore) => T): T => {
    const store = openSecretaryStore(dbFile);
    try {
      return fn(store);
    } finally {
      store.close();
    }
  };
  return { deps, users, inspect };
}

function extractCode(reply: string): string {
  const match = /Код: ([A-Z2-9]{8})/.exec(reply);
  assert.ok(match?.[1], `code missing in reply: ${reply}`);
  return match[1];
}

afterEach(() => {
  while (tmpDirs.length) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe("Telegram invite parsing and links", () => {
  it("parses role and TTL with 24h/user defaults", () => {
    assert.deepEqual(parseInviteCommand(""), { kind: "create", role: "member", ttlHours: 24 });
    assert.deepEqual(parseInviteCommand("admin 2"), { kind: "create", role: "admin", ttlHours: 2 });
    assert.deepEqual(parseInviteCommand("админ 24"), { kind: "create", role: "admin", ttlHours: 24 });
    assert.deepEqual(parseInviteCommand("user 6"), { kind: "create", role: "member", ttlHours: 6 });
    assert.equal(parseInviteCommand("0").kind, "help");
    assert.equal(parseInviteCommand("member 721").kind, "help");
    assert.equal(parseInviteCommand("boss").kind, "help");
    assert.equal(parseInviteCommand("member member").kind, "help");
    assert.equal(parseInviteCommand("employee").kind, "help");
    assert.equal(parseInviteCommand("viewer").kind, "help");
  });

  it("falls back to the code-only instruction when the app URL is unknown", async () => {
    const { deps } = makeHarness({ appBaseUrl: "" });
    const reply = await handleTelegramInviteCommand(deps, "", { userId: "900" });
    assert.doesNotMatch(reply, /https?:\/\//);
    assert.match(reply, /Роль: Пользователь · действует 24 ч/);
    assert.match(reply, /Код: [A-Z2-9]{8}/);
    assert.match(reply, /Отправьте человеку код и адрес приложения/);
  });

  it("resolves the PWA URL from an origin or an /app base", () => {
    assert.equal(buildPwaAppUrl("https://pwa.example"), "https://pwa.example/app/");
    assert.equal(buildPwaAppUrl("https://pwa.example/app"), "https://pwa.example/app/");
    assert.equal(buildPwaAppUrl("https://pwa.example/custom/"), "https://pwa.example/custom/");
    assert.equal(buildPwaInviteUrl("https://pwa.example", "ABCDEFGH"), "https://pwa.example/app/#invite=ABCDEFGH");
    assert.equal(buildPwaInviteUrl("https://pwa.example", "A B"), "https://pwa.example/app/#invite=A%20B");
    assert.equal(buildPwaAppUrl(""), null);
    assert.equal(buildPwaAppUrl("not a url"), null);
  });
});

describe("Telegram-native invite flow", () => {
  it("owner creates a PWA link+code, invitee registers without Telegram", async () => {
    const { deps, inspect } = makeHarness();
    const inviteReply = await handleTelegramInviteCommand(deps, "user 12", { userId: "900", displayName: "Owner" });
    const code = extractCode(inviteReply);
    assert.match(inviteReply, /Роль: Пользователь · действует 12 ч/);
    assert.match(inviteReply, new RegExp(`Ссылка: https://pwa\\.example/app/#invite=${code}`));
    assert.match(inviteReply, /одноразовый/);
    assert.doesNotMatch(inviteReply, /t\.me\//);
    inspect((store) => {
      const peeked = store.peekInvite(code);
      assert.equal(peeked?.valid, true);
      assert.equal(peeked?.role, "member");
    });
  });

  it("invitee redeems a code via the bot and gets access", async () => {
    const { deps, users, inspect } = makeHarness();
    const code = extractCode(await handleTelegramInviteCommand(deps, "user 24", { userId: "900" }));
    assert.equal(await users.isAllowed("1001", "private"), false);
    const joinReply = await handleTelegramJoinCommand(deps, code, { userId: "1001", displayName: "Anna" });
    assert.match(joinReply, /Добро пожаловать в Гришу/);
    assert.match(joinReply, /Роль: Пользователь/);
    assert.equal(await users.isAllowed("1001", "private"), true);
    inspect((store) => {
      const user = store.getUserByTelegramId("1001");
      const owner = store.getUserByTelegramId("900");
      assert.equal(user?.role, "member");
      assert.equal(user?.displayName, "Anna");
      assert.equal(store.peekInvite(code)?.valid, false);
      const notice = owner ? store.listNotifications(owner.tenantId, owner.id).find((item) => item.idempotencyKey.startsWith("invite-claim:")) : undefined;
      assert.equal(notice?.payload.title, "Новый человек в Грише");
      assert.match(notice?.payload.url ?? "", /tab=people/);
    });
  });

  it("invite code is single-use", async () => {
    const { deps, users } = makeHarness();
    const code = extractCode(await handleTelegramInviteCommand(deps, "", { userId: "900" }));
    const first = await handleTelegramJoinCommand(deps, code, { userId: "1001" });
    assert.match(first, /Добро пожаловать/);
    const second = await handleTelegramJoinCommand(deps, code, { userId: "1002" });
    assert.match(second, /недействителен, истёк или уже использован/);
    assert.equal(await users.isAllowed("1001", "private"), true);
    assert.equal(await users.isAllowed("1002", "private"), false);
  });

  it("keeps blocked bot users blocked and does not consume the invite", async () => {
    const { deps, users, inspect } = makeHarness();
    const code = extractCode(await handleTelegramInviteCommand(deps, "", { userId: "900" }));
    await users.add({ id: "2002", role: "blocked" });
    const reply = await handleTelegramJoinCommand(deps, code, { userId: "2002" });
    assert.match(reply, /заблокирован/);
    assert.equal(await users.isAllowed("2002", "private"), false);
    inspect((store) => {
      assert.equal(store.peekInvite(code)?.valid, true);
      assert.equal(store.getUserByTelegramId("2002"), null);
    });
  });

  it("re-admits an existing Grisha user without consuming another invite", async () => {
    const { deps, users, inspect } = makeHarness();
    inspect((store) => {
      store.createUser({ role: "employee", telegramId: "3003", displayName: "Olga" });
    });
    const code = extractCode(await handleTelegramInviteCommand(deps, "", { userId: "900" }));
    const reply = await handleTelegramJoinCommand(deps, "", { userId: "3003" });
    assert.match(reply, /Вы уже в Грише/);
    assert.equal(await users.isAllowed("3003", "private"), true);
    inspect((store) => {
      assert.equal(store.peekInvite(code)?.valid, true);
    });
  });

  it("requires an invite code: no open registration", async () => {
    const { deps, users, inspect } = makeHarness();
    const noCode = await handleTelegramJoinCommand(deps, "", { userId: "4004" });
    assert.match(noCode, /нужен одноразовый код приглашения/);
    assert.equal(await users.isAllowed("4004", "private"), false);
    inspect((store) => {
      assert.equal(store.getUserByTelegramId("4004"), null);
    });

    const wrong = await handleTelegramJoinCommand(deps, "WRONGCOD", { userId: "4005", displayName: "Boris" });
    assert.match(wrong, /недействителен/);
    assert.equal(await users.isAllowed("4005", "private"), false);
  });

  it("admin invite grants bot admin, and the optional PWA login code appears when enabled", async () => {
    const { deps, users } = makeHarness({ pwaEnabled: true, appBaseUrl: "https://pwa.example" });
    const code = extractCode(await handleTelegramInviteCommand(deps, "admin 1", { userId: "900" }));
    const reply = await handleTelegramJoinCommand(deps, code, { userId: "5005", displayName: "Boss" });
    assert.match(reply, /Роль: Администратор/);
    assert.match(reply, /Веб-кабинет \(необязательно\): https:\/\/pwa\.example\/app\/ — одноразовый код: [A-Z2-9]{8} \(действует 5 минут\)/);
    assert.equal(await users.canManage("5005"), true);
  });

  it("bridge dispatches /invite and /register with the sender display name", async () => {
    const { deps, users } = makeHarness();
    const sent: string[] = [];
    let updateId = 0;
    const bridge = new TelegramBridge(
      [900],
      async () => ({ text: "agent" }),
      async (_chatId, text) => {
        sent.push(text);
      },
      {
        botUsername: "griha_test_bot",
        nativeCommandHandler: async (command, args, ctx) => {
          const actor = { userId: ctx.userId, ...(ctx.displayName ? { displayName: ctx.displayName } : {}) };
          if (command === "invite") return handleTelegramInviteCommand(deps, args, actor);
          if (command === "register") return handleTelegramJoinCommand(deps, args, actor);
          if (command === "start" && args.startsWith("inv_")) return handleTelegramJoinCommand(deps, args.slice(4), actor);
          return null;
        },
      },
    );
    const privateText = (userId: number, firstName: string, text: string): TgUpdate => ({
      updateId: ++updateId,
      message: { from: { id: userId, firstName }, chat: { id: userId, type: "private" }, text },
    });

    await bridge.handleUpdate(privateText(900, "Owner", "/invite user 12"));
    assert.equal(sent.length, 1);
    const code = extractCode(sent[0]!);
    assert.match(sent[0]!, /Роль: Пользователь · действует 12 ч/);

    await bridge.handleUpdate(privateText(1001, "Anna", `/register ${code}`));
    assert.equal(sent.length, 2);
    assert.match(sent[1]!, /Добро пожаловать в Гришу/);
    assert.equal(await users.isAllowed("1001", "private"), true);
    const joined = await users.get("1001");
    assert.equal(joined?.displayName, "Anna");

    const secondCode = extractCode(
      await handleTelegramInviteCommand(deps, "", { userId: "900", displayName: "Owner" }),
    );
    await bridge.handleUpdate(privateText(1002, "Boris", `/start inv_${secondCode}`));
    assert.equal(sent.length, 3);
    assert.match(sent[2]!, /Добро пожаловать в Гришу/);
    assert.equal(await users.isAllowed("1002", "private"), true);
  });
});
