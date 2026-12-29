import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { openSecretaryStore } from "./index.js";
import { SqliteKernelArtifactPersistence } from "./agent-kernel-store.js";

function artifact(id: string, tenantId: string, ownerUserId?: string) {
  return {
    id,
    tenantId,
    ...(ownerUserId ? { ownerUserId } : {}),
    kind: "tool",
    mime: "application/json",
    sizeBytes: 1,
    sha256: "hash",
    content: Buffer.from("x"),
    createdAt: "2026-12-01T00:00:00.000Z",
  };
}

describe("kernel_artifacts owner (V4-03 / D18-A)", () => {
  it("persists ownerUserId and returns it after reopening the store", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kernel-artifact-owner-"));
    const file = path.join(dir, "secretary.sqlite");
    try {
      const first = openSecretaryStore(file);
      try {
        assert.equal(first.saveKernelArtifact(artifact("art-1", "t-1", "u-1")), true);
      } finally {
        first.close();
      }
      const reopened = openSecretaryStore(file);
      try {
        const row = reopened.getKernelArtifact("art-1") as Record<string, unknown> | null;
        assert.equal(row?.owner_user_id, "u-1");
        const persistence = new SqliteKernelArtifactPersistence(reopened);
        const record = await persistence.get("art-1");
        assert.equal(record?.ownerUserId, "u-1");
      } finally {
        reopened.close();
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("migrates an existing kernel_artifacts table without owner_user_id", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kernel-artifact-owner-"));
    const file = path.join(dir, "secretary.sqlite");
    try {
      const legacy = new Database(file);
      legacy.exec(`
        CREATE TABLE kernel_artifacts (
          id TEXT PRIMARY KEY,
          tenant_id TEXT NOT NULL,
          kind TEXT NOT NULL,
          mime TEXT NOT NULL,
          size_bytes INTEGER NOT NULL,
          sha256 TEXT NOT NULL,
          summary TEXT,
          content BLOB NOT NULL,
          metadata_json TEXT,
          created_at TEXT NOT NULL,
          expires_at TEXT
        );
      `);
      legacy.prepare(
        `INSERT INTO kernel_artifacts (id, tenant_id, kind, mime, size_bytes, sha256, summary, content, metadata_json, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run("art-old", "t-1", "tool", "application/json", 3, "abc", "legacy", Buffer.from("abc"), null, "2026-12-01T00:00:00.000Z", null);
      legacy.close();

      const store = openSecretaryStore(file);
      try {
        const columns = (store.db.pragma("table_info(kernel_artifacts)") as Array<{ name: string }>).map((c) => c.name);
        assert.ok(columns.includes("owner_user_id"));
        const row = store.getKernelArtifact("art-old") as Record<string, unknown> | null;
        assert.equal(row?.kind, "tool", "legacy data survives migration");
        assert.equal(row?.owner_user_id, null, "legacy rows are not backfilled (D18-A)");
        assert.equal(store.listKernelArtifacts("t-1").length, 1, "legacy row stays listable for the tenant");
      } finally {
        store.close();
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("listKernelArtifacts filters by owner", () => {
    const store = openSecretaryStore(":memory:");
    try {
      store.saveKernelArtifact(artifact("art-a", "t-1", "u-a"));
      store.saveKernelArtifact(artifact("art-b", "t-1", "u-b"));
      store.saveKernelArtifact(artifact("art-legacy", "t-1"));
      assert.equal(store.listKernelArtifacts("t-1").length, 3);
      const onlyA = store.listKernelArtifacts("t-1", 50, { ownerUserId: "u-a" });
      assert.deepEqual(onlyA.map((r) => r.id), ["art-a"]);
      assert.equal(store.listKernelArtifacts("t-1", 50, { ownerUserId: "nobody" }).length, 0, "legacy-rows without owner are invisible to a regular user filter");
    } finally {
      store.close();
    }
  });
});
