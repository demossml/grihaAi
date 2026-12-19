import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { backupFullState, rotateBackups } from "../../scripts/backup.js";

describe("backup rotation", () => {
  it("keeps the N newest backups and removes the rest", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "backup-rot-"));
    try {
      for (let i = 1; i <= 10; i++) {
        fs.mkdirSync(path.join(dir, `2026-09-0${i % 10}T00-00-00-000Z`));
      }
      const { kept, removed } = rotateBackups(dir, 7);

      assert.equal(kept.length, 7);
      assert.equal(removed.length, 3);
      const remaining = fs
        .readdirSync(dir, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name);
      assert.equal(remaining.length, 7);
      for (const name of removed) {
        assert.ok(!remaining.includes(name));
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("removes nothing when there are fewer backups than keep", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "backup-rot-"));
    try {
      fs.mkdirSync(path.join(dir, "2026-09-01T00-00-00-000Z"));
      fs.mkdirSync(path.join(dir, "2026-09-02T00-00-00-000Z"));
      const { kept, removed } = rotateBackups(dir, 7);

      assert.equal(kept.length, 2);
      assert.equal(removed.length, 0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("full state backup (R-12)", () => {
  it("snapshots sqlite, master.key, attachments/exports and writes a verifiable manifest", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "backup-full-"));
    try {
      const configDir = path.join(home, ".grish-ai");
      const backupsDir = path.join(configDir, "backups");
      fs.mkdirSync(path.join(configDir, "attachments"), { recursive: true });
      fs.mkdirSync(path.join(configDir, "exports"), { recursive: true });
      fs.mkdirSync(backupsDir, { recursive: true });
      fs.writeFileSync(path.join(configDir, "master.key"), "k".repeat(32));
      fs.writeFileSync(path.join(configDir, "config.json"), JSON.stringify({ version: 1 }));
      fs.writeFileSync(path.join(configDir, "attachments", "a.txt"), "attachment");
      fs.writeFileSync(path.join(configDir, "exports", "report.txt"), "report");
      const { default: Database } = (await import("better-sqlite3")) as unknown as { default: typeof import("better-sqlite3") };
      const Db = (Database ?? (await import("better-sqlite3")).default) as unknown as new (file: string, opts?: { readonly?: boolean }) => import("better-sqlite3").Database;
      const db = new Db(path.join(configDir, "secretary.sqlite"));
      db.exec("CREATE TABLE t (v TEXT)");
      db.prepare("INSERT INTO t VALUES (?)").run("row1");
      db.close();

      const result = backupFullState(configDir, backupsDir, new Date("2026-12-19T12:00:00.000Z"));
      assert.equal(result.failed.length, 0);
      assert.deepEqual(result.integrityFailures, []);
      assert.ok(result.ok.includes("secretary.sqlite"));
      assert.deepEqual(result.files.sort(), ["config.json", "master.key"]);
      assert.deepEqual(result.directories.sort(), ["attachments", "exports"]);
      const dest = result.destination;
      assert.equal(fs.readFileSync(path.join(dest, "master.key"), "utf8"), "k".repeat(32));
      assert.equal(fs.readFileSync(path.join(dest, "attachments", "a.txt"), "utf8"), "attachment");
      assert.equal(fs.readFileSync(path.join(dest, "exports", "report.txt"), "utf8"), "report");
      // sqlite snapshot is a real, readable database with the row
      const snap = new Db(path.join(dest, "secretary.sqlite"), { readonly: true });
      try {
        const row = snap.prepare("SELECT v FROM t").get() as { v?: string };
        assert.equal(row.v, "row1");
        assert.equal((snap.prepare("PRAGMA quick_check").get() as Record<string, string>)["quick_check"], "ok");
      } finally {
        snap.close();
      }
      const manifest = JSON.parse(fs.readFileSync(result.manifestPath, "utf8")) as { checksums: Record<string, string>; sqlite: string[]; createdAt: string };
      assert.equal(manifest.createdAt, "2026-12-19T12:00:00.000Z");
      assert.ok(manifest.checksums["master.key"]);
      assert.ok(manifest.checksums["secretary.sqlite"]);
      assert.deepEqual(manifest.sqlite, ["secretary.sqlite"]);
      // backup directory is private (0700)
      assert.equal(fs.statSync(dest).mode & 0o777, 0o700);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
