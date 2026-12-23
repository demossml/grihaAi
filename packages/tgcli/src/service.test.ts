import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createTgCliService } from "./service.js";
import {
  TGCLI_SECRET_API_HASH,
  TGCLI_SECRET_API_ID,
  TGCLI_SECRET_AUTH_STATE,
  TGCLI_SECRET_SESSION,
  isRecord,
  type TgCliClient,
  type TgCliClientFactory,
  type TgCliSecretStore,
} from "./types.js";

function memoryStore(initial: Record<string, string> = {}): TgCliSecretStore & { values: Map<string, string> } {
  const values = new Map(Object.entries(initial));
  return {
    values,
    get(name) {
      return values.get(name);
    },
    set(name, value) {
      values.set(name, value);
    },
    delete(name) {
      return values.delete(name);
    },
  };
}

function fakeFactory(options: { mode: "success" | "password" }): TgCliClientFactory {
  return (input): TgCliClient => {
    let session = input.session;
    const client: TgCliClient = {
      async connect() {
        return true;
      },
      async disconnect() {},
      async checkAuthorization() {
        return session === "full-session";
      },
      async sendCode() {
        return { phoneCodeHash: "code-hash-1", isCodeViaApp: true };
      },
      async invoke() {
        if (options.mode === "password") {
          const error = new Error("SESSION_PASSWORD_NEEDED");
          (error as Error & { errorMessage?: string }).errorMessage = "SESSION_PASSWORD_NEEDED";
          throw error;
        }
        return { user: { id: 777, firstName: "Test", lastName: "User", username: "tester" } };
      },
      async signInWithPassword() {
        session = "full-session";
        return { id: 777, firstName: "Test", lastName: "User", username: "tester" };
      },
      async getDialogs() {
        return [
          { archived: false, unreadCount: 2, entity: { id: 42, title: "Рабочий чат", megagroup: true } },
          { archived: true, unreadCount: 0, entity: { id: 43, firstName: "Анна", username: "anna" } },
        ];
      },
      async getEntity(chat) {
        return { id: 42, title: `Чат ${chat}` };
      },
      async getMessages() {
        return [{ id: 10, date: 1_700_000_000, sender: { firstName: "Анна" }, message: "Привет" }];
      },
      async sendMessage() {
        return { id: 55 };
      },
      async getMe() {
        return { id: 777, firstName: "Test", lastName: "User", username: "tester" };
      },
      session: {
        save() {
          if (session === "") return "pending-session";
          return session;
        },
      },
    };
    // Simulate StringSession persistence across the separate auth steps.
    return {
      ...client,
      connect: async () => {
        if (session === "" && input.session === "") {
          // The first connect/sendCode writes the pending session on save().
          session = "pending-session";
        } else if (input.session === "pending-session" && options.mode === "success") {
          session = "full-session";
        }
        return true;
      },
      session: {
        save() {
          return session;
        },
      },
    };
  };
}

describe("tgcli service", () => {
  it("rejects an invalid phone number instead of starting Telegram auth", async () => {
    const store = memoryStore({ MY_HASH: "abcdef1234567890" });
    const service = createTgCliService({
      store,
      clientFactory: fakeFactory({ mode: "password" }),
    });

    const initial = await service.status();
    assert.equal(initial.ok, true);
    assert.equal(initial.state, "unconfigured");
    assert.ok(JSON.stringify(initial).includes("my.telegram.org"));

    const started = await service.authStart({
      apiId: 12345,
      apiHash: "secret:MY_HASH",
      phoneNumber: "not-a-phone",
    });
    assert.equal(started.ok, false);
    assert.equal(started.error, "tgcli_phone_invalid");
  });

  it("handles 2FA and all read/send operations with the fake GramJS client", async () => {
    const store = memoryStore();
    const service = createTgCliService({
      store,
      clientFactory: fakeFactory({ mode: "password" }),
    });

    const started = await service.authStart({
      apiId: 12345,
      apiHash: "abcdef1234567890",
      phoneNumber: "+7 (999) 123-45-67",
    });
    assert.equal(started.ok, true);
    assert.equal(started.state, "code_required");
    assert.equal(store.values.get(TGCLI_SECRET_API_ID), "12345");
    assert.equal(store.values.get(TGCLI_SECRET_API_HASH), "abcdef1234567890");
    assert.ok(store.values.get(TGCLI_SECRET_AUTH_STATE));

    const codeResult = await service.authCode({ code: "12345" });
    assert.equal(codeResult.ok, true);
    assert.equal(codeResult.state, "password_required");

    const passwordResult = await service.authPassword({ password: "two-factor" });
    assert.equal(passwordResult.ok, true);
    assert.equal(passwordResult.state, "authorized");
    assert.equal(store.values.get(TGCLI_SECRET_SESSION), "full-session");
    assert.equal(store.values.get(TGCLI_SECRET_AUTH_STATE), undefined);

    const status = await service.status();
    assert.equal(status.ok, true);
    assert.equal(status.authorized, true);
    assert.equal(isRecord(status.user) ? status.user.username : undefined, "tester");

    const chats = await service.chats({ archived: true });
    assert.equal(chats.ok, true);
    assert.equal(chats.count, 2);
    assert.equal(chats.chats[1]?.name, "Анна");

    const messages = await service.messages({ chat: "@test" });
    assert.equal(messages.ok, true);
    assert.equal(messages.count, 1);
    assert.equal(messages.messages[0]?.text, "Привет");

    const search = await service.search({ query: "Привет", chat: "@test" });
    assert.equal(search.ok, true);
    assert.equal(search.count, 1);

    const sent = await service.send({ chat: "@test", message: "Сообщение" });
    assert.equal(sent.ok, true);
    assert.equal(sent.messageId, 55);
    assert.equal(sent.chatId, "42");

    const loggedOut = await service.logout();
    assert.equal(loggedOut.ok, true);
    assert.equal(store.values.get(TGCLI_SECRET_SESSION), undefined);
  });
});
