import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { openSecretaryStore } from "@griha/secretary-data";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function runDoctor(env) {
  return spawnSync(process.execPath, ["--import", "tsx", "scripts/doctor.ts", "--json"], {
    cwd: ROOT,
    env: { ...process.env, ...env },
    encoding: "utf8",
  });
}

describe("G5-18 griha doctor CLI", () => {
  it("reports OK checks on a valid temporary database and masks secrets", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-doctor-"));
    try {
      const dir = path.join(home, ".grish-ai");
      fs.mkdirSync(dir, { recursive: true });
      const store = openSecretaryStore(path.join(dir, "secretary.sqlite"));
      store.close();
      const secret = "test-super-secret-value-do-not-print";
      const result = runDoctor({ GRISH_AI_HOME: home, GRIHA_MASTER_KEY: secret, GRIHA_SKILL_SANDBOX: "enforce", PORT: "0" });
      assert.equal(result.status, 0, result.stderr);
      const checks = JSON.parse(result.stdout);
      assert.ok(Array.isArray(checks));
      const names = checks.map((check) => check.check);
      for (const required of ["node", "database", "schema", "sandbox", "port", "data-dir", "env"]) {
        assert.ok(names.includes(required), `missing check ${required}`);
      }
      assert.equal(checks.find((check) => check.check === "schema").status, "OK");
      assert.equal(checks.find((check) => check.check === "data-dir").status, "OK");
      assert.equal(result.stdout.includes(secret), false);
      assert.equal(result.stderr.includes(secret), false);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it("fails with exit 1 when the database schema is missing tables", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-doctor-empty-"));
    try {
      const dir = path.join(home, ".grish-ai");
      fs.mkdirSync(dir, { recursive: true });
      const db = new Database(path.join(dir, "secretary.sqlite"));
      db.exec("CREATE TABLE unrelated (id TEXT PRIMARY KEY)");
      db.close();
      const result = runDoctor({ GRISH_AI_HOME: home, PORT: "0" });
      assert.equal(result.status, 1);
      const checks = JSON.parse(result.stdout);
      assert.equal(checks.find((check) => check.check === "schema").status, "FAIL");
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it("warns when the database does not exist yet", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-doctor-missing-"));
    try {
      fs.mkdirSync(path.join(home, ".grish-ai"), { recursive: true });
      const result = runDoctor({ GRISH_AI_HOME: home, PORT: "0" });
      const checks = JSON.parse(result.stdout);
      assert.equal(checks.find((check) => check.check === "database").status, "WARN");
      assert.equal(result.status, 0);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
