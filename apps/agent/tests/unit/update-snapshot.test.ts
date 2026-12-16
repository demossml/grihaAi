/**
 * Pre-update snapshot/restore and SystemUpdateService snapshot failure gate.
 */
import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import {
  snapshotDataDir,
  restoreSnapshot,
  readPendingUpdate,
  clearPendingUpdate,
} from "../../src/services/update/snapshot.js";
import { SystemUpdateService } from "../../src/services/update/SystemUpdateService.js";
import type { ExecFn } from "../../src/services/update/types.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

describe("update snapshot", () => {
  it("snapshots SQLite + JSON state, writes pending marker and restores consistently", () => {
    const configDir = tempDir("griha-snap-");
    const db = new Database(path.join(configDir, "documents.sqlite"));
    db.exec("CREATE TABLE IF NOT EXISTS t (v TEXT); INSERT INTO t VALUES ('before');");
    db.close();
    fs.writeFileSync(path.join(configDir, "chat-setup.json"), JSON.stringify({ chats: ["old"] }));

    const manifest = snapshotDataDir({ configDir, pendingSha: "abc123" });
    assert.ok(manifest.files.some((f) => f.name === "documents.sqlite" && f.kind === "sqlite"));
    assert.ok(manifest.files.some((f) => f.name === "chat-setup.json" && f.kind === "json"));
    const pending = readPendingUpdate(configDir);
    assert.equal(pending?.sha, "abc123");

    // Mutate after snapshot; restore must bring data back.
    const db2 = new Database(path.join(configDir, "documents.sqlite"));
    db2.exec("UPDATE t SET v = 'after';");
    db2.close();
    fs.writeFileSync(path.join(configDir, "chat-setup.json"), JSON.stringify({ chats: ["new"] }));

    const restore = restoreSnapshot(pending!.backupDir, configDir);
    assert.equal(restore.ok, true);
    const db3 = new Database(path.join(configDir, "documents.sqlite"));
    const row = db3.prepare("SELECT v FROM t").get() as { v: string };
    db3.close();
    assert.equal(row.v, "before");
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(configDir, "chat-setup.json"), "utf8")), {
      chats: ["old"],
    });

    clearPendingUpdate(configDir);
    assert.equal(readPendingUpdate(configDir), null);
  });

  it("SystemUpdateService refuses restart when snapshot fails", async () => {
    const exec: ExecFn = async (_cmd, args) => {
      const a = args.join(" ");
      if (a.startsWith("rev-parse --show-toplevel")) return { stdout: "/repo", stderr: "" };
      if (a.startsWith("remote get-url")) return { stdout: "https://github.com/demossml/grihaAi.git", stderr: "" };
      if (a.startsWith("rev-parse HEAD")) return { stdout: "old", stderr: "" };
      if (a.startsWith("rev-parse --abbrev-ref")) return { stdout: "main", stderr: "" };
      if (a.startsWith("status --porcelain")) return { stdout: "", stderr: "" };
      return { stdout: "", stderr: "" };
    };
    let merged = false;
    const execWithNewSha: ExecFn = async (cmd, args, opts) => {
      if (args.join(" ").startsWith("merge")) merged = true;
      if (args.join(" ").startsWith("rev-parse HEAD") && merged) return { stdout: "new", stderr: "" };
      return exec(cmd, args, opts);
    };
    const svc = new SystemUpdateService({
      repoDir: "/repo",
      exec: execWithNewSha,
      allowLocalCli: true,
      runBuild: async () => ({ ok: true }),
      snapshot: async () => ({ ok: false, message: "disk full" }),
      restartCommand: ["true"],
    });
    const result = await svc.run({ fromCli: true });
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.code, "SNAPSHOT");
  });
});
