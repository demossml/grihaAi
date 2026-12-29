import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AppSecretVault, SecretaryStore } from "@griha/secretary-data";
import { CliSkillRuntime } from "./app/cli-skills/runtime.js";

const savedEnv = { ...process.env };

afterEach(() => {
  process.env = { ...savedEnv };
});

describe("W4-06 SEC-06 cli skill test mode guard", () => {
  it("rejects test mode in production and allows it outside production", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "griha-cli-testmode-"));
    process.env.NODE_ENV = "production";
    process.env.GRIHA_CLI_SKILL_TEST_MODE = "1";
    assert.throws(
      () => new CliSkillRuntime({} as SecretaryStore, {} as AppSecretVault, { root }),
      /GRIHA_CLI_SKILL_TEST_MODE is forbidden/,
    );

    process.env.NODE_ENV = "development";
    assert.doesNotThrow(() => new CliSkillRuntime({} as SecretaryStore, {} as AppSecretVault, { root }));

    delete process.env.GRIHA_CLI_SKILL_TEST_MODE;
    process.env.NODE_ENV = "production";
    assert.doesNotThrow(() => new CliSkillRuntime({} as SecretaryStore, {} as AppSecretVault, { root }));
    fs.rmSync(root, { recursive: true, force: true });
  });
});
