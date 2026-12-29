import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openSecretaryStore, type SecretaryStore } from "./store.js";
import { AppSecretVault } from "./app-secrets.js";

describe("W4-03 SEC-01 vault metadata", () => {
  let dir = "";
  let store: SecretaryStore;
  let vault: AppSecretVault;

  before(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "griha-app-secrets-w4-"));
    store = openSecretaryStore(path.join(dir, "secretary.sqlite"));
    vault = new AppSecretVault(store, Buffer.alloc(32, 3));
  });

  after(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("never returns ciphertext from save()/metadata()", () => {
    const owner = store.ensureOwner("777000555", "Owner");
    const saved = vault.save({ tenantId: owner.tenantId, userId: owner.id, name: "TEST_TOKEN", value: "test-secret-value-123" });
    assert.equal("ciphertext" in saved, false);
    const meta = vault.metadata({ tenantId: owner.tenantId, userId: owner.id, ref: "secret:TEST_TOKEN" });
    assert.ok(meta);
    assert.equal("ciphertext" in meta, false);
    assert.equal(meta?.name, "TEST_TOKEN");
    const record = store.getAppSecretRecord(owner.tenantId, owner.id, "TEST_TOKEN");
    assert.ok(record?.ciphertext, "internal record still carries ciphertext for decryption");
  });
});
