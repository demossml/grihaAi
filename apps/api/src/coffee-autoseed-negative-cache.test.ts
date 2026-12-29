import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AppSecretVault, openSecretaryStore } from "@griha/secretary-data";
import { resolveSecretaryConfig } from "./app/config.js";
import { ProviderService } from "./app/providers/service.js";
import { TurnWorker } from "./app/turns/worker.js";

describe("V4-26 negative cache for coffee67 auto-seed", () => {
  it("does not retry sandbox test on every call within TTL and clears cache after success", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griha-v426-"));
    const prev = {
      home: process.env.GRISH_AI_HOME,
      mode: process.env.GRIHA_SKILL_SANDBOX,
      host: process.env.GRIHA_SANDBOX_ALLOW_HOST,
      token: process.env.GRIHA_COFFEE_TOKEN,
      appToken: process.env.GRIHA_APP_API_TOKEN,
      ref: process.env.GRIHA_COFFEE_AGENT_SECRET_REF,
    };
    process.env.GRISH_AI_HOME = dir;
    process.env.GRIHA_SKILL_SANDBOX = "shadow";
    process.env.GRIHA_SANDBOX_ALLOW_HOST = "1";
    delete process.env.GRIHA_COFFEE_TOKEN;
    delete process.env.GRIHA_APP_API_TOKEN;
    delete process.env.GRIHA_COFFEE_AGENT_SECRET_REF;
    const store = openSecretaryStore(path.join(dir, "secretary.sqlite"));
    try {
      const owner = store.ensureOwner("777004701", "Owner");
      const vault = new AppSecretVault(store, Buffer.alloc(32, 31));
      vault.save({ tenantId: owner.tenantId, userId: owner.id, name: "API_APP_67COFFEE_RU", value: "agt_test", host: "app.67coffee.ru" });
      const config = resolveSecretaryConfig({ devMode: true, ownerTelegramId: owner.telegramId, masterKey: Buffer.alloc(32, 31), voiceDir: path.join(dir, "voice") });
      const providers = new ProviderService(store, config, (async () => new Response("{}")) as typeof fetch);
      let nowMs = 1_800_000_000_000;
      const worker = new TurnWorker(store, providers, () => new Date(nowMs), undefined, undefined, vault);
      const cli = (worker as unknown as { cliSkills: { test: (...args: unknown[]) => Promise<Record<string, unknown>>; activate: (...args: unknown[]) => Record<string, unknown> } }).cliSkills;
      let testCalls = 0;
      cli.test = async () => {
        testCalls += 1;
        if (testCalls === 1) return { ok: false, error: "test-fail" };
        const latest = store.listCliSkillVersions(owner.tenantId, "coffee67")[0];
        if (latest) store.updateCliSkillStatus(owner.tenantId, "coffee67", String(latest.version), "tested", "{}");
        return { ok: true };
      };
      const ensure = (worker as unknown as { ensureCoffee67Skill: (t: string, u: string, r: string) => Promise<void> }).ensureCoffee67Skill.bind(worker);
      await ensure(owner.tenantId, owner.id, "owner");
      await ensure(owner.tenantId, owner.id, "owner");
      assert.equal(testCalls, 1, "negative cache must suppress immediate retry");

      nowMs += 5 * 60_000 + 1;
      await ensure(owner.tenantId, owner.id, "owner");
      assert.equal(testCalls, 2, "after TTL the seed is retried");
      assert.ok(store.getActiveCliSkill(owner.tenantId, "coffee67"), "successful activation clears the cache and activates");
    } finally {
      store.close();
      if (prev.home === undefined) delete process.env.GRISH_AI_HOME; else process.env.GRISH_AI_HOME = prev.home;
      if (prev.mode === undefined) delete process.env.GRIHA_SKILL_SANDBOX; else process.env.GRIHA_SKILL_SANDBOX = prev.mode;
      if (prev.host === undefined) delete process.env.GRIHA_SANDBOX_ALLOW_HOST; else process.env.GRIHA_SANDBOX_ALLOW_HOST = prev.host;
      if (prev.token === undefined) delete process.env.GRIHA_COFFEE_TOKEN; else process.env.GRIHA_COFFEE_TOKEN = prev.token;
      if (prev.appToken === undefined) delete process.env.GRIHA_APP_API_TOKEN; else process.env.GRIHA_APP_API_TOKEN = prev.appToken;
      if (prev.ref === undefined) delete process.env.GRIHA_COFFEE_AGENT_SECRET_REF; else process.env.GRIHA_COFFEE_AGENT_SECRET_REF = prev.ref;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
