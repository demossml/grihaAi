import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { openSecretaryStore } from "@griha/secretary-data";
import { resolveSecretaryConfig } from "./app/config.js";
import { ProviderService } from "./app/providers/service.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

describe("V4-15 atomic provider RPM slots", () => {
  it("acquires and releases slots atomically without exceeding the limit", () => {
    const store = openSecretaryStore(":memory:");
    try {
      const owner = store.ensureOwner("777004201", "Owner");
      const config = resolveSecretaryConfig({ masterKey: Buffer.alloc(32, 21), enabled: false, devMode: false });
      const service = new ProviderService(store, config);
      const provider = service.create(owner, { kind: "deepseek", apiKey: "sk-test", limits: { rpm: 2 } });
      const now = new Date("2026-12-30T10:00:00.000Z");
      const first = store.acquireProviderRpmSlot(provider.id, 2, now);
      const second = store.acquireProviderRpmSlot(provider.id, 2, now);
      assert.equal(first.ok, true);
      assert.equal(second.ok, true);
      const third = store.acquireProviderRpmSlot(provider.id, 2, now);
      assert.equal(third.ok, false);

      // Освобождение своего слота не должно трогать чужой.
      store.releaseProviderRpmHit(second.slotId);
      assert.equal(store.countProviderRpmHits(provider.id, new Date(now.getTime() - 60_000).toISOString()), 1);
      const fourth = store.acquireProviderRpmSlot(provider.id, 2, now);
      assert.equal(fourth.ok, true);
      store.releaseProviderRpmHit(first.slotId);
      store.releaseProviderRpmHit(fourth.slotId);
      assert.equal(store.countProviderRpmHits(provider.id, new Date(now.getTime() - 60_000).toISOString()), 0);
    } finally {
      store.close();
    }
  });

  it("service releases only its own slot on failure and keeps sequential limits", () => {
    const store = openSecretaryStore(":memory:");
    try {
      const owner = store.ensureOwner("777004202", "Owner");
      const config = resolveSecretaryConfig({ masterKey: Buffer.alloc(32, 22), enabled: false, devMode: false });
      const service = new ProviderService(store, config);
      const provider = service.create(owner, { kind: "deepseek", apiKey: "sk-test", limits: { rpm: 1 } });
      const acquired = service.checkLimitsWithSlot(owner, provider);
      assert.equal(acquired.error, null);
      assert.ok(typeof acquired.slotId === "number");
      assert.equal(service.checkLimitsWithSlot(owner, provider).error, "provider_rpm_limit_exceeded");
      service.releaseRpmSlot(acquired.slotId!);
      assert.equal(service.checkLimits(owner, provider), null);
    } finally {
      store.close();
    }
  });

  it("two concurrent processes never exceed the rpm limit", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griha-v415-race-"));
    const dbPath = path.join(dir, "secretary.sqlite");
    const init = openSecretaryStore(dbPath);
    init.close();
    const script = `
      import fs from "node:fs";
      import { openSecretaryStore } from "@griha/secretary-data";
      const { F04_DB, F04_DIR, F04_ID } = process.env;
      const store = openSecretaryStore(F04_DB);
      fs.writeFileSync(F04_DIR + "/ready-" + F04_ID, "1");
      const go = F04_DIR + "/go";
      const deadline = Date.now() + 5000;
      while (!fs.existsSync(go)) {
        if (Date.now() > deadline) { console.error("barrier_timeout"); process.exit(2); }
      }
      const result = store.acquireProviderRpmSlot("cfg-race", 1, new Date("2026-12-30T10:00:00.000Z"));
      console.log(JSON.stringify(result));
      store.close();
    `;
    const run = (id: string) => spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], {
      cwd: ROOT,
      env: { ...process.env, F04_DB: dbPath, F04_DIR: dir, F04_ID: id },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const workers = [run("1"), run("2")];
    const outputs = workers.map((child) => new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk) => { stdout += String(chunk); });
      child.stderr.on("data", (chunk) => { stderr += String(chunk); });
      child.on("error", reject);
      child.on("close", (code) => code === 0 ? resolve({ stdout, stderr }) : reject(new Error(`worker exit ${code}: ${stderr}`)));
    }));
    try {
      const deadline = Date.now() + 10_000;
      while (!(fs.existsSync(path.join(dir, "ready-1")) && fs.existsSync(path.join(dir, "ready-2")))) {
        if (Date.now() > deadline) throw new Error("workers did not reach barrier");
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      fs.writeFileSync(path.join(dir, "go"), "1");
      const results = (await Promise.all(outputs)).map(({ stdout }) => JSON.parse(stdout.trim()) as { ok: boolean });
      assert.equal(results.filter((result) => result.ok).length, 1, "exactly one of two racing processes may acquire the single slot");
      assert.equal(results.filter((result) => !result.ok).length, 1);
      const check = openSecretaryStore(dbPath);
      try {
        assert.equal(check.countProviderRpmHits("cfg-race", "2026-12-30T09:59:00.000Z"), 1);
      } finally {
        check.close();
      }
    } finally {
      for (const child of workers) if (!child.killed) child.kill();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
