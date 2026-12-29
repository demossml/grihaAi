import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { cleanTestDb, cleanupOwnHome, getTestDbPath } from "../setup.js";

const AGENT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const GLOBAL_HOME_URL = pathToFileURL(path.resolve(AGENT_ROOT, "tests/global-home.ts")).href;

describe("test DB isolation (BL-03)", () => {
  it("keeps each test process's databases in a process-private directory", () => {
    const dbPath = getTestDbPath("isolation-probe.sqlite");
    const sharedDir = path.join(process.cwd(), "tests", ".tmp-db");
    assert.equal(path.dirname(dbPath) === sharedDir, false, "DBs must not land in the shared tests/.tmp-db directory");
    assert.equal(path.dirname(dbPath).startsWith(sharedDir + path.sep), true, "per-process dir stays under tests/.tmp-db");
  });

  it("cleanTestDb is idempotent", () => {
    cleanTestDb("isolation-probe.sqlite");
    assert.doesNotThrow(() => cleanTestDb("isolation-probe.sqlite"));
  });

  it("pins test runner concurrency", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(AGENT_ROOT, "package.json"), "utf8")) as { scripts?: { test?: string } };
    assert.match(pkg.scripts?.test ?? "", /--test-concurrency=\d+/);
    assert.match(pkg.scripts?.test ?? "", /--import \.\/tests\/global-home\.ts/);
  });

  it("isolates GRISH_AI_HOME per test process", () => {
    const shared = path.join(os.homedir(), ".grish-ai");
    const home = process.env.GRISH_AI_HOME;
    assert.notEqual(home, undefined, "preload must set GRISH_AI_HOME before tests run");
    assert.equal(path.resolve(String(home)) === path.resolve(shared), false);
    assert.equal(path.dirname(path.resolve(String(home))), path.resolve(os.tmpdir()), "home lives under the tmp root");
  });

  // (a) D9: унаследованный общий GRISH_AI_HOME не должен «протекать» в тест-процесс.
  it("preload overrides an inherited shared GRISH_AI_HOME", () => {
    const shared = fs.mkdtempSync(path.join(os.tmpdir(), "griha-shared-home-"));
    const probe = path.join(AGENT_ROOT, "tests", "unit", "isolation-probe.ts");
    const run = (): string => {
      const result = spawnSync(
        process.execPath,
        ["--import", GLOBAL_HOME_URL, "--import", "tsx", probe],
        { cwd: process.cwd(), env: { ...process.env, GRISH_AI_HOME: shared }, encoding: "utf8" },
      );
      assert.equal(result.status, 0, result.stderr);
      return result.stdout.trim();
    };
    const first = run();
    const second = run();
    assert.notEqual(first, shared, "inherited GRISH_AI_HOME must be overridden");
    assert.notEqual(second, shared, "inherited GRISH_AI_HOME must be overridden");
    assert.notEqual(first, second, "each test process must get its own home");
    fs.rmSync(shared, { recursive: true, force: true });
  });

  it("restores HOME after the test process finishes (V4-41)", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griha-home-restore-"));
    const script = path.join(dir, "home-check.test.mjs");
    fs.writeFileSync(
      script,
      `import { it } from "node:test";\nimport assert from "node:assert/strict";\nit("runs", () => { assert.ok(process.env.GRISH_AI_HOME); });\nprocess.on("exit", () => { console.log("HOME_AT_EXIT=" + String(process.env.HOME)); });\n`,
    );
    const expectedHome = process.env.HOME ?? "";
    try {
      const env: NodeJS.ProcessEnv = { ...process.env, HOME: expectedHome };
      delete env.NODE_TEST_CONTEXT;
      const result = spawnSync(
        process.execPath,
        ["--test", "--import", GLOBAL_HOME_URL, "--import", "tsx", script],
        { cwd: process.cwd(), env, encoding: "utf8" },
      );
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, new RegExp(`HOME_AT_EXIT=${expectedHome.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`), result.stdout);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  // (b) D9: after() одного процесса не удаляет home другого.
  it("after() removes only this process's own home", () => {
    const foreign = fs.mkdtempSync(path.join(os.tmpdir(), "griha-agent-home-999999-"));
    const ownBefore = fs.mkdtempSync(path.join(os.tmpdir(), `griha-agent-home-${process.pid}-`));
    const previousHome = process.env.GRISH_AI_HOME;
    const previousOwned = process.env.GRISH_AI_HOME_TEST_OWNED;
    try {
      // чужой каталог: owned-флага нет → cleanupOwnHome обязан его не трогать
      process.env.GRISH_AI_HOME = foreign;
      delete process.env.GRISH_AI_HOME_TEST_OWNED;
      cleanupOwnHome();
      assert.equal(fs.existsSync(foreign), true, "foreign home must survive cleanup");
      // свой каталог: owned=1 и pid в имени → удаляется
      process.env.GRISH_AI_HOME = ownBefore;
      process.env.GRISH_AI_HOME_TEST_OWNED = "1";
      cleanupOwnHome();
      assert.equal(fs.existsSync(ownBefore), false, "own home must be removed");
    } finally {
      if (previousHome === undefined) delete process.env.GRISH_AI_HOME;
      else process.env.GRISH_AI_HOME = previousHome;
      if (previousOwned === undefined) delete process.env.GRISH_AI_HOME_TEST_OWNED;
      else process.env.GRISH_AI_HOME_TEST_OWNED = previousOwned;
      fs.rmSync(foreign, { recursive: true, force: true });
    }
  });
});
