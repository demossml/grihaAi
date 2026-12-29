import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import {
  CONFIG_DIR_NAME,
  CONFIG_FILE_NAME,
  configExists,
  getConfigDir,
  getGrishAiHome,
  getConfigPath,
  loadConfig,
  migrateLegacyConfigFile,
  parseMasterKey,
  resolveConfigPath,
  resolveMasterKey,
  saveConfig,
} from "./index.js";

describe("@griha/config", () => {
  const envKeys = ["GRISH_AI_HOME", "HOME"] as const;
  const original = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));

  const withHome = (fn: (root: string, home: string) => void) => {
    const base = mkdtempSync(join(tmpdir(), "griha-config-"));
    const root = join(base, "root");
    const home = join(base, "home");
    mkdirSync(root, { recursive: true });
    mkdirSync(home, { recursive: true });
    process.env.GRISH_AI_HOME = root;
    process.env.HOME = home;
    try {
      fn(root, home);
    } finally {
      for (const key of envKeys) {
        if (original[key] === undefined) delete process.env[key];
        else process.env[key] = original[key];
      }
      rmSync(base, { recursive: true, force: true });
    }
  };

  it("resolves config dir/path and master keys", () => {
    withHome((root) => {
      assert.equal(getConfigDir(), join(root, CONFIG_DIR_NAME));
      assert.equal(getConfigPath(), join(root, CONFIG_DIR_NAME, CONFIG_FILE_NAME));
      assert.equal(configExists(), false);

      const key = randomBytes(32).toString("base64");
      assert.equal(parseMasterKey(key).length, 32);
      assert.throws(() => parseMasterKey("short"), /32 bytes/);
      assert.equal(resolveMasterKey({ GRIHA_MASTER_KEY: key }).length, 32);

      const first = resolveMasterKey({});
      const second = resolveMasterKey({});
      assert.deepEqual(first, second);
      const keyFile = join(getConfigDir(), "master.key");
      assert.equal(existsSync(keyFile), true);
      assert.equal(readFileSync(keyFile, "utf8").trim(), first.toString("base64"));
      assert.throws(() => resolveMasterKey({ GRIHA_MASTER_KEY: "bad" }), /32 bytes/);
    });
  });

  it("GRISH_AI_HOME wins over the deprecated GRIHA_HOME", () => {
    const keys = ["GRISH_AI_HOME", "GRIHA_HOME", "HOME"] as const;
    const saved = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
    try {
      assert.equal(getGrishAiHome({ GRISH_AI_HOME: "/a", GRIHA_HOME: "/b" } as NodeJS.ProcessEnv), "/a");
      assert.equal(getGrishAiHome({ GRIHA_HOME: "/b" } as NodeJS.ProcessEnv), "/b");
      assert.equal(getGrishAiHome({} as NodeJS.ProcessEnv), homedir());
      const home = mkdtempSync(join(tmpdir(), "griha-config-griha-home-"));
      try {
        delete process.env.GRISH_AI_HOME;
        process.env.GRIHA_HOME = home;
        process.env.HOME = home;
        assert.equal(getConfigDir(), join(home, CONFIG_DIR_NAME));
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    } finally {
      for (const key of keys) {
        const value = saved[key];
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it("loads and saves config with validation", () => {
    withHome(() => {
      assert.equal(loadConfig(), null);
      const cfg = {
        version: 1,
        provider: "deepseek",
        model: "deepseek-test",
        setupCompletedAt: "2026-01-01T00:00:00.000Z",
      } as const;
      saveConfig(cfg);
      assert.equal(configExists(), true);
      assert.deepEqual(loadConfig(), cfg);
      const path = getConfigPath();
      writeFileSync(path, "{bad", "utf8");
      assert.equal(loadConfig(), null);
      writeFileSync(path, JSON.stringify({ version: 2, provider: "x", model: "y" }), "utf8");
      assert.equal(loadConfig(), null);
      writeFileSync(path, JSON.stringify({ version: 1, provider: "x" }), "utf8");
      assert.equal(loadConfig(), null);
    });
  });

  it("migrates legacy config files without overwriting targets", () => {
    withHome((root, home) => {
      const relative = "data/legacy.txt";
      const target = join(root, CONFIG_DIR_NAME, relative);
      const legacy = join(home, CONFIG_DIR_NAME, relative);
      mkdirSync(join(home, CONFIG_DIR_NAME, "data"), { recursive: true });
      writeFileSync(legacy, "legacy", "utf8");
      migrateLegacyConfigFile(relative);
      assert.equal(readFileSync(target, "utf8"), "legacy");

      writeFileSync(target, "keep", "utf8");
      migrateLegacyConfigFile(relative);
      assert.equal(readFileSync(target, "utf8"), "keep");
      assert.equal(resolveConfigPath(relative, { migrate: false }), target);

      const another = "missing.txt";
      migrateLegacyConfigFile(another);
      assert.equal(existsSync(join(root, CONFIG_DIR_NAME, another)), false);
      assert.equal(resolveConfigPath(another), join(root, CONFIG_DIR_NAME, another));

      // target exists early return
      migrateLegacyConfigFile(relative);
      assert.equal(readFileSync(target, "utf8"), "keep");
    });
  });
});
