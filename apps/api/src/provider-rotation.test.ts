import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openSecretaryStore, type SecretaryStore } from "@griha/secretary-data";
import { decryptSecret, encryptSecret, generateMasterKey, parseMasterKey, providerKeyAad } from "@griha/providers";
import { rotateMasterKey } from "./app/providers/key-rotation.js";

let home = "";
let store: SecretaryStore;
const oldRaw = generateMasterKey();
const newRaw = generateMasterKey();
const oldKey = parseMasterKey(oldRaw);
const newKey = parseMasterKey(newRaw);

before(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-rotation-"));
  store = openSecretaryStore(path.join(home, "secretary.sqlite"));
});

after(() => {
  store.close();
  fs.rmSync(home, { recursive: true, force: true });
});

describe("master key rotation", () => {
  it("re-encrypts provider keys and connector tokens", () => {
    const owner = store.ensureOwner("777000111", "Owner");
    const provider = store.createProvider({
      tenantId: owner.tenantId,
      userId: owner.id,
      kind: "deepseek",
      models: { main: "deepseek-chat" },
      apiKeyEncrypted: encryptSecret("deepseek-plain", oldKey, providerKeyAad(owner.tenantId, owner.id, "provider")),
      enabled: true,
    });
    const aad = providerKeyAad(owner.tenantId, owner.id, "connector:google_calendar");
    const connector = store.upsertConnector({
      tenantId: owner.tenantId,
      userId: owner.id,
      provider: "google_calendar",
      scopes: ["calendar.readonly"],
      accessTokenEncrypted: encryptSecret("access-old", oldKey, aad),
      refreshTokenEncrypted: encryptSecret("refresh-old", oldKey, aad),
      accountLabel: "owner@example.com",
    });
    const result = rotateMasterKey(store, oldKey, newKey);
    assert.equal(result.errors.length, 0);
    assert.equal(result.providers, 1);
    assert.equal(result.connectors, 1);
    const rotatedProvider = store.getProvider(provider.id);
    assert.ok(rotatedProvider?.apiKeyEncrypted);
    assert.equal(
      decryptSecret(rotatedProvider.apiKeyEncrypted, newKey, providerKeyAad(owner.tenantId, owner.id, "provider")),
      "deepseek-plain",
    );
    const rotatedConnector = store.getConnector(owner.tenantId, owner.id, "google_calendar");
    assert.ok(rotatedConnector?.accessTokenEncrypted);
    assert.equal(decryptSecret(rotatedConnector.accessTokenEncrypted, newKey, aad), "access-old");
    assert.ok(rotatedConnector.refreshTokenEncrypted);
    assert.equal(decryptSecret(rotatedConnector.refreshTokenEncrypted, newKey, aad), "refresh-old");
    assert.equal(rotatedConnector.id, connector.id);
  });

  it("rejects invalid key lengths", () => {
    assert.throws(() => rotateMasterKey(store, Buffer.alloc(16), newKey), /32-byte/);
  });
});
