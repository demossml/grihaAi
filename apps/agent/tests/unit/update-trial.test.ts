import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { snapshotDataDir, readPendingUpdate } from "../../src/services/update/snapshot.js";
import {
  readUpdateState,
  runStartupTrial,
  runUpdateTrial,
  verifyStateDatabases,
} from "../../src/services/update/trial.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function configWithDb(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "update-trial-"));
  dirs.push(dir);
  const db = new Database(path.join(dir, "documents.sqlite"));
  db.exec("CREATE TABLE t (v TEXT); INSERT INTO t VALUES ('before');");
  db.close();
  fs.writeFileSync(path.join(dir, "chat-setup.json"), JSON.stringify({ chats: ["old"] }));
  return dir;
}

describe("update trial", () => {
  it("commits to active when health and migrations pass", async () => {
    const dir = configWithDb();
    snapshotDataDir({ configDir: dir, pendingSha: "new", previousSha: "old" });
    assert.ok(readPendingUpdate(dir));
    const result = await runUpdateTrial({
      configDir: dir,
      checkHealth: async () => true,
      runMigrations: async () => {},
    });
    assert.equal(result.ok, true);
    assert.equal(result.state.state, "active");
    assert.equal(readPendingUpdate(dir), null);
    assert.equal(readUpdateState(dir).state, "active");
  });

  it("restores snapshot, runs rollback hooks and marks rolled_back on failure", async () => {
    const dir = configWithDb();
    snapshotDataDir({ configDir: dir, pendingSha: "new", previousSha: "old" });
    // Mutate after snapshot.
    const db = new Database(path.join(dir, "documents.sqlite"));
    db.exec("UPDATE t SET v = 'after';");
    db.close();
    fs.writeFileSync(path.join(dir, "chat-setup.json"), JSON.stringify({ chats: ["new"] }));
    let rolledBackTo: string | undefined;
    let restarted = false;
    const result = await runUpdateTrial({
      configDir: dir,
      checkHealth: async () => false,
      rollbackCode: async () => {
        rolledBackTo = "old";
      },
      restart: async () => {
        restarted = true;
      },
    });
    assert.equal(result.ok, false);
    assert.equal(result.state.state, "rolled_back");
    assert.equal(restarted, true);
    assert.equal(rolledBackTo, "old");
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, "chat-setup.json"), "utf8")), {
      chats: ["old"],
    });
    assert.equal(readPendingUpdate(dir), null);
  });

  it("startup trial verifies SQLite databases and rolls back corrupt state", async () => {
    const dir = configWithDb();
    assert.equal(verifyStateDatabases(dir).ok, true);
    snapshotDataDir({ configDir: dir, pendingSha: "new", previousSha: "old" });
    fs.writeFileSync(path.join(dir, "broken.sqlite"), "not sqlite");
    let called = false;
    const result = await runStartupTrial({
      configDir: dir,
      rollbackCode: async () => {
        called = true;
      },
    });
    assert.equal(result.ok, false);
    assert.equal(called, true);
    assert.equal(fs.existsSync(path.join(dir, "broken.sqlite")), false);
  });

  it("startup trial invokes rollbackCode for previousSha", async () => {
    const dir = configWithDb();
    snapshotDataDir({
      configDir: dir,
      pendingSha: "new",
      previousSha: "oldsha",
    });
    fs.writeFileSync(path.join(dir, "broken.sqlite"), "not sqlite");
    let calledWith: string | undefined;
    const result = await runStartupTrial({
      configDir: dir,
      rollbackCode: async (sha) => {
        calledWith = sha;
      },
    });
    assert.equal(result.ok, false);
    assert.equal(calledWith, "oldsha");
  });
});
