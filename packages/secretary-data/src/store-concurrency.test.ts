import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { openSecretaryStore } from "./index.js";

function withStore(fn: (ctx: { store: ReturnType<typeof openSecretaryStore>; other: Database.Database; dbPath: string }) => void): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griha-str2-"));
  const dbPath = path.join(dir, "secretary.sqlite");
  const store = openSecretaryStore(dbPath);
  const other = new Database(dbPath);
  other.pragma("busy_timeout = 0");
  try {
    fn({ store, other, dbPath });
  } finally {
    other.close();
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe("secretary store write transactions (STR-2)", () => {
  it("runInTransaction holds the write lock from BEGIN (immediate)", () => {
    withStore(({ store, other }) => {
      let concurrentWriteRejected = false;
      store.runInTransaction(() => {
        // читаем первым — deferred-транзакция взяла бы только read-snapshot
        store.db.prepare("SELECT COUNT(*) AS c FROM users").get();
        try {
          other
            .prepare(`INSERT INTO tenants (id, name, plan, status, created_at) VALUES ('t-race-1', 'race', 'free', 'active', '2026-01-01T00:00:00.000Z')`)
            .run();
        } catch (error) {
          const code = String((error as { code?: string }).code ?? error);
          concurrentWriteRejected = code.includes("SQLITE_BUSY");
        }
      });
      assert.equal(concurrentWriteRejected, true, "write-lock должен быть взят уже на BEGIN");
    });
  });

  it("appendConversationEvent inside runInTransaction is not killed by a concurrent commit", () => {
    withStore(({ store, other }) => {
      const owner = store.ensureOwner("777000444", "Owner");
      const conv = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", title: "Room", kind: "group" });
      let foreignCommitApplied = false;
      // SQLite-функция, которая «вклинивает» чужой коммит ровно между нашим чтением и записью.
      store.db.function("str2_interleave_commit", () => {
        try {
          other
            .prepare(`INSERT INTO tenants (id, name, plan, status, created_at) VALUES ('t-race-2', 'race', 'free', 'active', '2026-01-01T00:00:00.000Z')`)
            .run();
          foreignCommitApplied = true;
        } catch {
          // write-lock уже наш — это и есть ожидаемое поведение immediate-транзакции
        }
        return 1;
      });
      store.runInTransaction(() => {
        store.db.prepare("SELECT str2_interleave_commit() AS ok").get();
        store.appendConversationEvent(conv.id, "message.created", { messageId: null });
      });
      assert.equal(foreignCommitApplied, false);
      assert.equal(store.listConversationEvents(conv.id).length, 1);
    });
  });
});
