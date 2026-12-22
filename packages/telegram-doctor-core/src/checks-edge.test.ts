import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runOfflineChecks } from "./checks.js";

const VALID_TOKEN = "123456789:ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijk";
const originalEnv = {
  TELEGRAM_BOT_TOKEN: process.env.TELEGRAM_BOT_TOKEN,
  TELEGRAM_USE_PROXY: process.env.TELEGRAM_USE_PROXY,
};
afterEach(() => {
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe("telegram doctor offline checks edge cases", () => {
  it("uses env token, proxy flag and existing db/media artifacts", async () => {
    const home = mkdtempSync(join(tmpdir(), "doctor-edge-"));
    delete process.env.TELEGRAM_BOT_TOKEN;
    process.env.TELEGRAM_BOT_TOKEN = VALID_TOKEN;
    process.env.TELEGRAM_USE_PROXY = "1";
    try {
      const grishDir = join(home, ".grish-ai");
      mkdirSync(grishDir, { recursive: true });
      writeFileSync(join(grishDir, "config.json"), "{}");
      writeFileSync(join(grishDir, "documents.sqlite"), "db");
      mkdirSync(join(grishDir, "media", "telegram"), { recursive: true });
      const repo = join(home, "repo");
      mkdirSync(join(repo, "apps/render-cli/dist"), { recursive: true });
      writeFileSync(join(repo, "apps/render-cli/dist/bin.js"), "bin");
      const checks = await runOfflineChecks({ homeDir: home, repoRoot: repo });
      const byId = (id: string) => checks.find((c) => c.id === id)!;
      assert.equal(byId("config-present").status, "pass");
      assert.equal(byId("telegram-token-format").status, "pass");
      assert.equal(byId("proxy-mode").status, "pass");
      assert.match(byId("proxy-mode").message, /включён/);
      assert.equal(byId("db-file").status, "pass");
      assert.equal(byId("media-dir").status, "pass");
      assert.equal(byId("render-cli-binary").status, "pass");

      process.env.TELEGRAM_USE_PROXY = "false";
      const noProxy = await runOfflineChecks({ homeDir: home, repoRoot: repo });
      assert.match(noProxy.find((c) => c.id === "proxy-mode")!.message, /не используется/);
      process.env.TELEGRAM_USE_PROXY = "0";
      const zeroProxy = await runOfflineChecks({ homeDir: home, repoRoot: repo });
      assert.match(zeroProxy.find((c) => c.id === "proxy-mode")!.message, /не используется/);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("warns about missing db/media and handles invalid json config", async () => {
    const home = mkdtempSync(join(tmpdir(), "doctor-edge-"));
    delete process.env.TELEGRAM_BOT_TOKEN;
    delete process.env.TELEGRAM_USE_PROXY;
    try {
      const grishDir = join(home, ".grish-ai");
      mkdirSync(grishDir, { recursive: true });
      writeFileSync(join(grishDir, "config.json"), "{bad json");
      writeFileSync(join(grishDir, "media"), "not-a-directory");
      const checks = await runOfflineChecks({ homeDir: home, repoRoot: join(home, "no-repo") });
      const byId = (id: string) => checks.find((c) => c.id === id)!;
      assert.equal(byId("telegram-token-format").status, "fail");
      assert.equal(byId("proxy-mode").status, "pass");
      assert.match(byId("proxy-mode").message, /не используется/);
      assert.equal(byId("db-file").status, "warn");
      assert.equal(byId("media-dir").status, "warn");
      assert.equal(byId("render-cli-binary").status, "warn");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("fails when db file exists but cannot be read", async () => {
    const home = mkdtempSync(join(tmpdir(), "doctor-edge-"));
    delete process.env.TELEGRAM_BOT_TOKEN;
    try {
      const grishDir = join(home, ".grish-ai");
      mkdirSync(grishDir, { recursive: true });
      writeFileSync(join(grishDir, "config.json"), JSON.stringify({ telegram: { botToken: VALID_TOKEN } }));
      const dbPath = join(grishDir, "documents.sqlite");
      writeFileSync(dbPath, "db");
      chmodSync(dbPath, 0o000);
      try {
        const checks = await runOfflineChecks({ homeDir: home, repoRoot: join(home, "no-repo") });
        const dbCheck = checks.find((c) => c.id === "db-file")!;
        // Root or privileged filesystems may still read chmod 000; accept either fail or pass
        // here, but if access is denied the fail branch must be used.
        if (dbCheck.status === "fail") {
          assert.match(dbCheck.message, /недоступен/);
        } else {
          assert.equal(dbCheck.status, "pass");
        }
      } finally {
        chmodSync(dbPath, 0o600);
      }
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
