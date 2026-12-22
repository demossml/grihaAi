import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { saveConfig } from "@griha/config";
import { openSecretaryStore } from "@griha/secretary-data";
import { encryptSecret, providerKeyAad } from "@griha/providers";
import { applyCanonicalProvider, checkCanonicalProviderLimits, loadEffectiveConfig } from "../../src/utils/bootstrap/provider-config.js";

describe("Telegram canonical provider config", () => {
  it("uses the canonical SQLite provider over config.json while preserving Telegram settings", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-provider-config-"));
    const oldHome = process.env.GRISH_AI_HOME;
    process.env.GRISH_AI_HOME = home;
    try {
      const key = Buffer.alloc(32, 7);
      process.env.GRIHA_MASTER_KEY = key.toString("base64");
      saveConfig({
        version: 1,
        provider: "deepseek",
        model: "deepseek-v4-pro",
        apiKey: "sk-legacy",
        setupCompletedAt: new Date().toISOString(),
        telegram: { botToken: "tg-token", allowedUserIds: [777000111] },
      });
      const store = openSecretaryStore();
      const owner = store.ensureOwner("777000111", "Owner");
      const encrypted = encryptSecret("sk-canonical", key, providerKeyAad(owner.tenantId, owner.id, "provider"));
      store.createProvider({
        tenantId: owner.tenantId,
        userId: owner.id,
        kind: "deepseek",
        baseUrl: "https://api.deepseek.com",
        models: { main: "deepseek-v4-pro", fast: "deepseek-flash", vision: "deepseek-flash" },
        apiKeyEncrypted: encrypted,
        enabled: true,
      });
      store.close();

      const cfg = loadEffectiveConfig();
      assert.ok(cfg);
      assert.equal(cfg.provider, "deepseek");
      assert.equal(cfg.model, "deepseek-v4-pro");
      assert.equal(cfg.apiKey, "sk-canonical");
      assert.equal(cfg.telegram?.botToken, "tg-token");
      assert.equal(cfg.models?.main?.model, "deepseek-v4-pro");
      assert.equal(cfg.models?.vision?.model, "deepseek-flash");
      assert.equal((cfg.models as { flash?: { model?: string } } | undefined)?.flash?.model, "deepseek-flash");
    } finally {
      if (oldHome === undefined) delete process.env.GRISH_AI_HOME;
      else process.env.GRISH_AI_HOME = oldHome;
      delete process.env.GRIHA_MASTER_KEY;
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it("enforces canonical provider daily/monthly limits for Telegram", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-provider-limits-"));
    const oldHome = process.env.GRISH_AI_HOME;
    const oldKey = process.env.GRIHA_MASTER_KEY;
    process.env.GRISH_AI_HOME = home;
    const key = Buffer.alloc(32, 9);
    process.env.GRIHA_MASTER_KEY = key.toString("base64");
    try {
      const store = openSecretaryStore();
      const owner = store.ensureOwner("777000222", "Owner");
      store.createProvider({
        tenantId: owner.tenantId,
        userId: owner.id,
        kind: "deepseek",
        models: { main: "deepseek-v4-pro" },
        apiKeyEncrypted: encryptSecret("sk-test", key, providerKeyAad(owner.tenantId, owner.id, "provider")),
        limits: { dailyTokens: 100 },
        enabled: true,
      });
      assert.equal(checkCanonicalProviderLimits("777000222"), null);
      store.recordUsage({
        tenantId: owner.tenantId,
        userId: owner.id,
        model: "deepseek-v4-pro",
        inputTokens: 80,
        outputTokens: 30,
        costUsd: 0.1,
      });
      store.close();
      assert.equal(checkCanonicalProviderLimits("777000222"), "provider_daily_limit_exceeded");
    } finally {
      if (oldHome === undefined) delete process.env.GRISH_AI_HOME;
      else process.env.GRISH_AI_HOME = oldHome;
      if (oldKey === undefined) delete process.env.GRIHA_MASTER_KEY;
      else process.env.GRIHA_MASTER_KEY = oldKey;
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it("keeps legacy config.json when no canonical provider exists", () => {
    const base = {
      version: 1 as const,
      provider: "deepseek" as const,
      model: "deepseek-v4-pro",
      apiKey: "sk-legacy",
      setupCompletedAt: new Date().toISOString(),
    };
    assert.deepEqual(applyCanonicalProvider(base, null), base);
  });
});
