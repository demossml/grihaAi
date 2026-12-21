import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { openSecretaryStore, migrateLegacyApprovals, type SecretaryStore } from "./index.js";

function makeLegacyDb(legacyPath: string): void {
  const db = new Database(legacyPath);
  db.exec(`
    CREATE TABLE approval_requests (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL, session_id TEXT NOT NULL, action TEXT NOT NULL,
      action_class TEXT NOT NULL, target TEXT, args_json TEXT, scope TEXT NOT NULL DEFAULT 'ONCE',
      status TEXT NOT NULL DEFAULT 'pending', expires_at TEXT, created_at TEXT NOT NULL,
      resolved_at TEXT, authorized_approver_ids TEXT, allow_self_approve INTEGER NOT NULL DEFAULT 1,
      action_hash TEXT, chat_id TEXT, message_id TEXT, payload_json TEXT, resume_state_json TEXT, consumed_at TEXT
    );
    CREATE TABLE approval_policies (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL, scope TEXT NOT NULL DEFAULT 'global', chat_id TEXT,
      financial_json TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
  `);
  db.prepare(
    `INSERT INTO approval_requests (id, user_id, session_id, action, action_class, target, args_json, scope, status, expires_at, created_at, authorized_approver_ids, allow_self_approve, action_hash, chat_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run("req-1", "777001", "s1", "invoice.pay", "SIDE_EFFECT", "invoice-1", JSON.stringify({ amount: 10 }), "ONCE", "pending", "2099-01-01T00:00:00.000Z", "2026-12-21T10:00:00.000Z", "[\"777001\"]", 1, "hash-1", "-100");
  db.prepare(
    `INSERT INTO approval_policies (id, user_id, scope, chat_id, financial_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run("pol-1", "777001", "global", null, JSON.stringify({ currency: "RUB", autoApproveBelow: 100 }), "2026-12-21T10:00:00.000Z", "2026-12-21T10:00:00.000Z");
  db.close();
}

describe("legacy approvals migration", () => {
  it("dry-runs, applies idempotently and maps Telegram users to canonical ids", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "approvals-migration-"));
    const legacyPath = path.join(dir, "approvals.sqlite");
    const store: SecretaryStore = openSecretaryStore(path.join(dir, "secretary.sqlite"));
    try {
      makeLegacyDb(legacyPath);
      const owner = store.ensureOwner("777001", "Owner");
      const dry = migrateLegacyApprovals(store, { legacyPath, apply: false });
      assert.equal(dry.totalRequests, 1);
      assert.equal(dry.totalPolicies, 1);
      assert.equal(dry.wouldMigrateRequests, 1);
      assert.equal(dry.wouldMigratePolicies, 1);
      assert.equal(dry.migratedRequests, 0);

      const applied = migrateLegacyApprovals(store, { legacyPath, apply: true });
      assert.equal(applied.migratedRequests, 1);
      assert.equal(applied.migratedPolicies, 1);
      const row = store.db.prepare(`SELECT * FROM app_approvals WHERE id = 'req-1'`).get() as Record<string, unknown>;
      assert.equal(row.user_id, owner.id);
      assert.equal(row.tenant_id, owner.tenantId);
      assert.equal(row.tool_name, "invoice.pay");
      assert.equal(row.chat_id, "-100");
      const policy = store.db.prepare(`SELECT * FROM approval_policies WHERE id = 'pol-1'`).get() as Record<string, unknown>;
      assert.equal(policy.user_id, owner.id);

      const again = migrateLegacyApprovals(store, { legacyPath, apply: true });
      assert.equal(again.migratedRequests, 0);
      assert.equal(again.migratedPolicies, 0);
      assert.equal(again.skippedExisting, 2);
    } finally {
      store.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
