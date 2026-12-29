import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openSecretaryStore, type SecretaryStore } from "./store.js";
import { AppSecretError, AppSecretVault, captureAndStoreSecrets } from "./app-secrets.js";

const MASTER = Buffer.alloc(32, 9);

describe("AppSecretVault", () => {
  let dir = "";
  let store: SecretaryStore;
  let vault: AppSecretVault;

  before(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "griha-app-secrets-"));
    store = openSecretaryStore(path.join(dir, "secretary.sqlite"));
    vault = new AppSecretVault(store, MASTER);
  });

  after(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("stores ciphertext and resolves secret refs with host binding", () => {
    const owner = store.ensureOwner("777000123", "Owner");
    const saved = vault.save({
      tenantId: owner.tenantId,
      userId: owner.id,
      name: "API_APP_67COFFEE_RU",
      value: "agt_secret_value",
      host: "app.67coffee.ru",
      hint: "67coffee",
    });
    assert.equal(saved.host, "app.67coffee.ru");
    const record = store.getAppSecretRecord(owner.tenantId, owner.id, "API_APP_67COFFEE_RU");
    assert.ok(record);
    assert.equal(record.ciphertext.includes("agt_secret_value"), false);
    const listed = vault.list(owner.tenantId, owner.id);
    assert.equal(listed.length, 1);
    assert.equal("ciphertext" in listed[0]!, false);

    assert.equal(
      vault.resolveRef({
        tenantId: owner.tenantId,
        userId: owner.id,
        ref: "secret:API_APP_67COFFEE_RU",
        targetHost: "app.67coffee.ru",
      }),
      "agt_secret_value",
    );
    assert.throws(
      () =>
        vault.resolveRef({
          tenantId: owner.tenantId,
          userId: owner.id,
          ref: "secret:API_APP_67COFFEE_RU",
          targetHost: "evil.example.com",
        }),
      (error: unknown) => error instanceof AppSecretError && error.code === "secret_not_allowed",
    );
    assert.throws(
      () =>
        vault.resolveRef({
          tenantId: owner.tenantId,
          userId: owner.id,
          ref: "secret:MISSING",
          targetHost: "app.67coffee.ru",
        }),
      (error: unknown) => error instanceof AppSecretError && error.code === "secret_not_found",
    );
  });

  it("host binding is exact unless the wildcard is explicit", () => {
    const owner = store.ensureOwner("777000124", "Owner");
    vault.save({
      tenantId: owner.tenantId,
      userId: owner.id,
      name: "EXACT_HOST_SECRET",
      value: "exact_value",
      host: "app.67coffee.ru",
    });
    assert.equal(
      vault.resolveRef({ tenantId: owner.tenantId, userId: owner.id, ref: "secret:EXACT_HOST_SECRET", targetHost: "app.67coffee.ru" }),
      "exact_value",
    );
    assert.throws(
      () => vault.resolveRef({ tenantId: owner.tenantId, userId: owner.id, ref: "secret:EXACT_HOST_SECRET", targetHost: "evil.67coffee.ru" }),
      (error: unknown) => error instanceof AppSecretError && error.code === "secret_not_allowed",
    );
    vault.save({
      tenantId: owner.tenantId,
      userId: owner.id,
      name: "WILDCARD_HOST_SECRET",
      value: "wild_value",
      host: "*.67coffee.ru",
    });
    assert.equal(
      vault.resolveRef({ tenantId: owner.tenantId, userId: owner.id, ref: "secret:WILDCARD_HOST_SECRET", targetHost: "api.67coffee.ru" }),
      "wild_value",
    );
  });

  it("captures and consumes single-use secrets exactly once", () => {
    const owner = store.ensureOwner("777000123", "Owner");
    const captured = captureAndStoreSecrets({
      store,
      vault,
      tenantId: owner.tenantId,
      userId: owner.id,
      text: "Вот одноразовый токен для single.example.com на один запрос: agt_single_use_test_123456",
      source: "pwa",
    });
    assert.equal(captured.secrets.length, 1);
    assert.equal(captured.secrets[0]?.usageMode, "single_use");
    const ref = `secret:${captured.secrets[0]!.name}`;
    const first = vault.claimForRequest({ tenantId: owner.tenantId, userId: owner.id, ref, targetHost: "single.example.com" });
    assert.equal(first.value, "agt_single_use_test_123456");
    assert.equal(first.secret.usageMode, "single_use");
    assert.throws(
      () => vault.claimForRequest({ tenantId: owner.tenantId, userId: owner.id, ref, targetHost: "single.example.com" }),
      (error: unknown) => error instanceof AppSecretError && error.code === "secret_single_use_consumed",
    );
    vault.save({
      tenantId: owner.tenantId,
      userId: owner.id,
      name: captured.secrets[0]!.name,
      value: "agt_single_use_new_7890",
      host: "single.example.com",
      usageMode: "single_use",
    });
    const renewed = vault.claimForRequest({ tenantId: owner.tenantId, userId: owner.id, ref, targetHost: "single.example.com" });
    assert.equal(renewed.value, "agt_single_use_new_7890");
  });

  it("upserts on repeated save and never persists tokens from redacted-only flows", () => {
    const owner = store.ensureOwner("777000123", "Owner");
    vault.save({ tenantId: owner.tenantId, userId: owner.id, name: "API_APP_67COFFEE_RU", value: "agt_new_value" });
    const record = store.getAppSecretRecord(owner.tenantId, owner.id, "API_APP_67COFFEE_RU");
    assert.ok(record);
    assert.equal(record.host, "app.67coffee.ru");
    assert.equal(
      vault.resolveRef({ tenantId: owner.tenantId, userId: owner.id, ref: "secret:API_APP_67COFFEE_RU", targetHost: "app.67coffee.ru" }),
      "agt_new_value",
    );

    const result = captureAndStoreSecrets({
      store,
      vault,
      tenantId: owner.tenantId,
      userId: owner.id,
      text: "Вот токен для api.example.com: agt_redacted_only_1234",
      source: "pwa",
      persist: false,
    });
    assert.equal(result.text.includes("agt_redacted_only_1234"), false);
    assert.equal(result.text.includes("сохранён"), false);
    assert.equal(vault.list(owner.tenantId, owner.id).some((item) => item.host === "api.example.com"), false);
  });
});
