import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { TokenVault, defaultVaultKey, legacyVaultKeys } from "../../src/services/connectors/TokenVault.js";

const ENV_KEYS = ["GRISH_AI_HOME", "GRIHA_SECRET_KEY", "GRIHA_MASTER_KEY", "GRIHA_HOME"] as const;
const dirs: string[] = [];
const savedEnv: Record<string, string | undefined> = {};

function resetEnv(dir: string): void {
  for (const key of ENV_KEYS) {
    if (!(key in savedEnv)) savedEnv[key] = process.env[key];
    delete process.env[key];
  }
  process.env.GRISH_AI_HOME = dir;
}

afterEach(() => {
  for (const key of ENV_KEYS) {
    const value = savedEnv[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
    delete savedEnv[key];
  }
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

function tmpHome(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vault-legacy-"));
  dirs.push(dir);
  return dir;
}

function writeLegacyKeyFile(dir: string, key: Buffer): void {
  const configDir = path.join(dir, ".grish-ai");
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(path.join(configDir, ".vault-key"), key, { mode: 0o600 });
}

describe("TokenVault legacy key migration (V4-01 / D14)", () => {
  it("decrypts a token written with the legacy .vault-key after GRIHA_MASTER_KEY appears", () => {
    const dir = tmpHome();
    resetEnv(dir);
    const legacy = randomBytes(32);
    writeLegacyKeyFile(dir, legacy);
    assert.deepEqual(defaultVaultKey(), legacy, "without MASTER_KEY the legacy key is used");

    const before = new TokenVault();
    const token = before.encrypt("secret-access");

    process.env.GRIHA_MASTER_KEY = randomBytes(32).toString("base64");
    const after = new TokenVault();
    assert.notDeepEqual(defaultVaultKey(), legacy, "new writes use the master key");

    const result = after.decryptWithSource(token);
    assert.deepEqual(result, { plaintext: "secret-access", legacy: true });
    assert.equal(after.decrypt(token), "secret-access");
  });

  it("decrypts a token written with GRIHA_SECRET_KEY after GRIHA_MASTER_KEY appears", () => {
    const dir = tmpHome();
    resetEnv(dir);
    process.env.GRIHA_SECRET_KEY = "test-legacy-secret";
    const before = new TokenVault();
    const token = before.encrypt("secret-two");

    process.env.GRIHA_MASTER_KEY = randomBytes(32).toString("base64");
    const after = new TokenVault();
    assert.equal(legacyVaultKeys().length, 1, "GRIHA_SECRET_KEY is offered as a legacy key");
    assert.deepEqual(after.decryptWithSource(token), { plaintext: "secret-two", legacy: true });
  });

  it("encrypts new tokens with the master key, not with the legacy key", () => {
    const dir = tmpHome();
    resetEnv(dir);
    const legacy = randomBytes(32);
    writeLegacyKeyFile(dir, legacy);
    process.env.GRIHA_MASTER_KEY = randomBytes(32).toString("base64");

    const vault = new TokenVault();
    const token = vault.encrypt("fresh");
    assert.deepEqual(vault.decryptWithSource(token), { plaintext: "fresh", legacy: false });

    const legacyOnly = new TokenVault(legacy);
    assert.throws(() => legacyOnly.decrypt(token), "the legacy key alone cannot read a master-key token");
  });

  it("still rejects a token encrypted with an unrelated key", () => {
    const dir = tmpHome();
    resetEnv(dir);
    writeLegacyKeyFile(dir, randomBytes(32));
    const other = new TokenVault(randomBytes(32));
    const token = other.encrypt("nope");
    const vault = new TokenVault();
    assert.throws(() => vault.decrypt(token));
  });

  it("reencrypts a legacy token under the master key", () => {
    const dir = tmpHome();
    resetEnv(dir);
    const legacy = randomBytes(32);
    writeLegacyKeyFile(dir, legacy);
    const before = new TokenVault();
    const legacyToken = before.encrypt("migrate-me");

    process.env.GRIHA_MASTER_KEY = randomBytes(32).toString("base64");
    const after = new TokenVault();
    const reencrypted = after.reencrypt(legacyToken);
    assert.deepEqual(after.decryptWithSource(reencrypted), { plaintext: "migrate-me", legacy: false });
    assert.throws(() => new TokenVault(legacy).decrypt(reencrypted), "legacy token was replaced by a master-key token");
  });
});
