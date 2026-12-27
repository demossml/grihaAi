import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import BetterSqlite3 from "better-sqlite3";
import { openSecretaryStore, type SecretaryStore } from "@griha/secretary-data";
import { applyOrphanCleanup, planOrphanCleanup } from "./app/maintenance/cleanup-orphans.js";

let home = "";
let dbPath = "";
let store: SecretaryStore;

before(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-orphans-"));
  dbPath = path.join(home, "secretary.sqlite");
  store = openSecretaryStore(dbPath);
});

after(() => {
  try { store.close(); } catch { /* already closed */ }
  fs.rmSync(home, { recursive: true, force: true });
});

describe("orphan user cleanup", () => {
  it("plans only orphan rows, keeps real users/conversations, and is idempotent", () => {
    const owner = store.ensureOwner("777001301", "Owner");
    const space = store.createSpace({ tenantId: owner.tenantId, ownerUserId: owner.id, name: "Default Space" });
    const real = store.createUser({ tenantId: owner.tenantId, displayName: "Real User", role: "member" });
    store.addSpaceMember({ spaceId: space.id, tenantId: owner.tenantId, userId: real.id, role: "member", addedBy: owner.id });
    const conversation = store.createConversation({ tenantId: owner.tenantId, userId: real.id, channel: "voice", title: "Real conversation" });
    const createdTurn = store.createTurn({
      conversationId: conversation.id,
      userId: real.id,
      tenantId: owner.tenantId,
      channel: "voice",
      idempotencyKey: "real-turn-1",
    });
    store.appendMessage({ conversationId: conversation.id, turnId: createdTurn.turn.id, role: "user", authorId: real.id, content: "keep me" });
    store.close();

    const raw = new BetterSqlite3(dbPath);
    const orphanId = "u_orphan_cleanup_test";
    const orphanConversation = "conv_orphan_cleanup_test";
    const orphanTurn = "turn_orphan_cleanup_test";
    const orphanMessage = "msg_orphan_cleanup_test";
    const orphanSession = "lv_orphan_cleanup_test";
    const now = new Date().toISOString();
    raw.prepare("INSERT INTO space_members (space_id, tenant_id, user_id, role, added_by, created_at) VALUES (?, ?, ?, 'member', NULL, ?)").run(space.id, owner.tenantId, orphanId, now);
    raw.prepare("INSERT INTO conversations (id, tenant_id, user_id, channel, title, created_at, updated_at) VALUES (?, ?, ?, 'voice', 'Голосовой диалог', ?, ?)").run(orphanConversation, owner.tenantId, orphanId, now, now);
    raw.prepare("INSERT INTO conversation_members (conversation_id, tenant_id, user_id, role, created_at) VALUES (?, ?, ?, 'owner', ?)").run(orphanConversation, owner.tenantId, orphanId, now);
    raw.prepare("INSERT INTO turns (id, conversation_id, user_id, tenant_id, channel, status, idempotency_key, created_at) VALUES (?, ?, ?, ?, 'voice', 'completed', 'orphan-turn', ?)").run(orphanTurn, orphanConversation, orphanId, owner.tenantId, now);
    raw.prepare("INSERT INTO messages (id, conversation_id, turn_id, role, author_id, content, created_at) VALUES (?, ?, ?, 'user', ?, 'test', ?)").run(orphanMessage, orphanConversation, orphanTurn, orphanId, now);
    raw.prepare("INSERT INTO live_sessions (session_id, tenant_id, user_id, conversation_id, transport, protocol_version, status, state_json, created_at, last_activity_at) VALUES (?, ?, ?, ?, 'ws', 3, 'closed', '{}', ?, ?)").run(orphanSession, owner.tenantId, orphanId, orphanConversation, now, now);
    raw.prepare("INSERT INTO live_session_events (session_id, seq, event_id, type, payload_json, created_at) VALUES (?, 1, 'evt_orphan', 'session.ready', '{}', ?)").run(orphanSession, now);
    raw.prepare("INSERT INTO notifications (id, tenant_id, user_id, kind, channels_json, payload_json, status, idempotency_key, created_at) VALUES ('ntf_orphan', ?, ?, 'system', '[]', '{}', 'pending', 'orphan-notify', ?)").run(owner.tenantId, orphanId, now);
    raw.close();

    const dryStore = openSecretaryStore(dbPath);
    try {
      const membersBefore = dryStore.listSpaceMembers(space.id);
      assert.equal(membersBefore.some((member) => member.userId === orphanId), false);
      assert.equal(membersBefore.some((member) => member.userId === real.id), true);
    } finally {
      dryStore.close();
    }

    const inspect = new BetterSqlite3(dbPath, { readonly: true, fileMustExist: true });
    const plan = planOrphanCleanup(inspect);
    inspect.close();
    assert.deepEqual(plan.orphan_user_ids, [orphanId]);
    assert.deepEqual(plan.orphan_conversation_ids, [orphanConversation]);
    assert.deepEqual(plan.orphan_turn_ids, [orphanTurn]);
    assert.deepEqual(plan.orphan_message_ids, [orphanMessage]);
    assert.deepEqual(plan.orphan_live_session_ids, [orphanSession]);
    assert.ok(plan.total_rows > 0);

    const beforeApply = new BetterSqlite3(dbPath);
    const first = applyOrphanCleanup(beforeApply);
    assert.ok(first.total_rows > 0);
    const second = applyOrphanCleanup(beforeApply);
    assert.equal(second.total_rows, 0);
    assert.equal((beforeApply.prepare("SELECT COUNT(*) AS c FROM users WHERE id = ?").get(orphanId) as { c: number }).c, 0);
    assert.equal((beforeApply.prepare("SELECT COUNT(*) AS c FROM conversations WHERE id = ?").get(orphanConversation) as { c: number }).c, 0);
    assert.equal((beforeApply.prepare("SELECT COUNT(*) AS c FROM messages WHERE id = ?").get(orphanMessage) as { c: number }).c, 0);
    assert.equal((beforeApply.prepare("SELECT COUNT(*) AS c FROM live_sessions WHERE session_id = ?").get(orphanSession) as { c: number }).c, 0);
    assert.equal((beforeApply.prepare("SELECT COUNT(*) AS c FROM notifications WHERE id = 'ntf_orphan'").get() as { c: number }).c, 0);
    assert.equal((beforeApply.prepare("SELECT COUNT(*) AS c FROM conversations WHERE id = ?").get(conversation.id) as { c: number }).c, 1);
    assert.equal((beforeApply.prepare("SELECT COUNT(*) AS c FROM turns WHERE id = ?").get(createdTurn.turn.id) as { c: number }).c, 1);
    assert.equal((beforeApply.prepare("SELECT COUNT(*) AS c FROM messages WHERE conversation_id = ?").get(conversation.id) as { c: number }).c, 1);
    beforeApply.close();
  });
});
