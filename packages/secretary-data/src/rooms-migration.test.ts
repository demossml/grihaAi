import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { openSecretaryStore } from "./store.js";

describe("rooms/spaces migration", () => {
  it("migrates legacy conversations, memberships, messages and is idempotent", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-rooms-migration-"));
    const dbPath = path.join(home, "secretary.sqlite");
    try {
      const db = new Database(dbPath);
      db.exec(`
        CREATE TABLE tenants (id TEXT PRIMARY KEY, name TEXT, plan TEXT NOT NULL DEFAULT 'free', status TEXT NOT NULL DEFAULT 'active', created_at TEXT NOT NULL);
        CREATE TABLE users (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, telegram_id TEXT UNIQUE, display_name TEXT, role TEXT NOT NULL DEFAULT 'member', timezone TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
        CREATE TABLE conversations (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, user_id TEXT NOT NULL, channel TEXT NOT NULL, chat_id TEXT, title TEXT, visibility TEXT NOT NULL DEFAULT 'private', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
        CREATE TABLE conversation_members (conversation_id TEXT NOT NULL, tenant_id TEXT NOT NULL, user_id TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'editor', created_at TEXT NOT NULL, PRIMARY KEY (conversation_id, user_id));
        CREATE TABLE messages (id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, turn_id TEXT, role TEXT NOT NULL, author_id TEXT, content TEXT NOT NULL, created_at TEXT NOT NULL);
      `);
      const ts = "2026-01-01T00:00:00.000Z";
      db.prepare(`INSERT INTO tenants (id, name, created_at) VALUES ('t1', 'Tenant', ?)`).run(ts);
      db.prepare(`INSERT INTO users (id, tenant_id, display_name, role, created_at, updated_at) VALUES ('u1', 't1', 'Owner', 'owner', ?, ?)`).run(ts, ts);
      db.prepare(`INSERT INTO users (id, tenant_id, display_name, role, created_at, updated_at) VALUES ('u2', 't1', 'Employee', 'employee', ?, ?)`).run(ts, ts);
      db.prepare(`INSERT INTO conversations (id, tenant_id, user_id, channel, title, visibility, created_at, updated_at) VALUES ('c1', 't1', 'u1', 'pwa', 'Barista', 'shared', ?, ?)`).run(ts, ts);
      db.prepare(`INSERT INTO conversations (id, tenant_id, user_id, channel, title, visibility, created_at, updated_at) VALUES ('c2', 't1', 'u2', 'pwa', 'Personal', 'private', ?, ?)`).run(ts, ts);
      db.prepare(`INSERT INTO messages (id, conversation_id, role, author_id, content, created_at) VALUES ('m1', 'c1', 'user', 'u1', 'root', ?)`).run(ts);
      db.prepare(`INSERT INTO messages (id, conversation_id, role, author_id, content, created_at) VALUES ('m2', 'c1', 'assistant', NULL, 'reply', ?)`).run("2026-01-01T00:00:01.000Z");
      db.prepare(`INSERT INTO messages (id, conversation_id, role, author_id, content, created_at) VALUES ('m3', 'c1', 'user', 'u2', 'nested', ?)`).run("2026-01-01T00:00:02.000Z");
      db.close();

      // Simulate legacy data after initial schema creation: room_key/shared + reply columns are
      // added by the old store before this migration runs.
      const legacy = new Database(dbPath);
      legacy.exec(`ALTER TABLE conversations ADD COLUMN room_key TEXT; ALTER TABLE conversations ADD COLUMN announcements_only INTEGER NOT NULL DEFAULT 0; ALTER TABLE conversations ADD COLUMN archived INTEGER NOT NULL DEFAULT 0;`);
      legacy.exec(`ALTER TABLE messages ADD COLUMN reply_to_message_id TEXT; ALTER TABLE messages ADD COLUMN thread_root_id TEXT;`);
      legacy.prepare(`UPDATE conversations SET room_key = 'barista' WHERE id = 'c1'`).run();
      legacy.prepare(`UPDATE conversations SET announcements_only = 1 WHERE id = 'c1'`).run();
      legacy.prepare(`UPDATE messages SET reply_to_message_id = 'm1' WHERE id = 'm2'`).run();
      legacy.prepare(`UPDATE messages SET reply_to_message_id = 'm2' WHERE id = 'm3'`).run();
      legacy.close();

      const first = openSecretaryStore(dbPath);
      try {
        const spaces = first.listSpacesForUser("t1", "u1");
        assert.equal(spaces.length, 1);
        assert.equal(spaces[0]?.name, "Основное");
        assert.equal(spaces[0]?.role, "space_owner");
        assert.equal(first.getSpaceMembership(spaces[0]!.id, "u2")?.role, "member");

        const room = first.getRoom("c1", "t1");
        assert.ok(room);
        assert.equal(room?.spaceId, `sp_t1`);
        assert.equal(room?.visibility, "space");
        assert.equal(room?.postingMode, "owners_only");
        assert.equal(first.getRoomMember("c1", "u1")?.role, "owner");

        const personal = first.getConversation("c2");
        assert.equal(personal?.kind, "personal");

        const reply = first.getMessage("m2");
        const nested = first.getMessage("m3");
        assert.equal(reply?.authorType, "assistant");
        assert.equal(reply?.threadRootId, "m1");
        assert.equal(nested?.threadRootId, "m1");
      } finally {
        first.close();
      }

      const second = openSecretaryStore(dbPath);
      try {
        assert.equal(second.listSpacesForUser("t1", "u1").length, 1);
        assert.equal(second.listSpaceMembers("sp_t1").length, 2);
      } finally {
        second.close();
      }
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
