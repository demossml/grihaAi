import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CONFIG_DIR_NAME, getConfigDir, migrateLegacyConfigFile, resolveConfigPath } from "@griha/config";

describe("config dir resolution and legacy migration (R-13)", () => {
  it("resolves state under GRISH_AI_HOME and migrates files from ~/.grish-ai once", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-config-"));
    const fakeUserHome = path.join(home, "userhome");
    const targetHome = path.join(home, "data");
    const previous = { GRISH_AI_HOME: process.env.GRISH_AI_HOME, HOME: process.env.HOME };
    try {
      fs.mkdirSync(path.join(fakeUserHome, CONFIG_DIR_NAME), { recursive: true });
      fs.writeFileSync(path.join(fakeUserHome, CONFIG_DIR_NAME, "memory.sqlite"), "legacy-db");
      fs.mkdirSync(targetHome, { recursive: true });
      process.env.HOME = fakeUserHome;
      delete process.env.GRISH_AI_HOME;

      // Single-host: default stays ~/.grish-ai
      assert.equal(getConfigDir(), path.join(fakeUserHome, CONFIG_DIR_NAME));

      // Container/isolated: GRISH_AI_HOME wins and legacy files are migrated
      process.env.GRISH_AI_HOME = targetHome;
      const resolved = resolveConfigPath("memory.sqlite");
      assert.equal(resolved, path.join(targetHome, CONFIG_DIR_NAME, "memory.sqlite"));
      assert.equal(fs.readFileSync(resolved, "utf8"), "legacy-db");

      // Never overwrites an existing target
      fs.writeFileSync(resolved, "current-db");
      migrateLegacyConfigFile("memory.sqlite");
      assert.equal(fs.readFileSync(resolved, "utf8"), "current-db");

      // Missing legacy source is a no-op
      migrateLegacyConfigFile("exports/missing.xlsx");
      assert.equal(fs.existsSync(path.join(targetHome, CONFIG_DIR_NAME, "exports", "missing.xlsx")), false);

      // Subdirectory migration creates parent dirs
      fs.mkdirSync(path.join(fakeUserHome, CONFIG_DIR_NAME, "exports"), { recursive: true });
      fs.writeFileSync(path.join(fakeUserHome, CONFIG_DIR_NAME, "exports", "old.xlsx"), "xlsx");
      const exportsTarget = resolveConfigPath("exports/old.xlsx");
      assert.equal(exportsTarget, path.join(targetHome, CONFIG_DIR_NAME, "exports", "old.xlsx"));
      assert.equal(fs.readFileSync(exportsTarget, "utf8"), "xlsx");
    } finally {
      if (previous.GRISH_AI_HOME === undefined) delete process.env.GRISH_AI_HOME;
      else process.env.GRISH_AI_HOME = previous.GRISH_AI_HOME;
      if (previous.HOME === undefined) delete process.env.HOME;
      else process.env.HOME = previous.HOME;
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
