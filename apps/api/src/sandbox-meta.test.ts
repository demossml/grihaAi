import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime } from "./app/index.js";
import { detectSandboxBackend, sandboxMeta } from "./app/cli-skills/sandbox-probe.js";

function fakeBinary(dir: string, name: string, exitCode = 0): void {
  const file = path.join(dir, name);
  fs.writeFileSync(file, `#!/bin/sh\nexit ${exitCode}\n`);
  fs.chmodSync(file, 0o755);
}

describe("CLI-03 sandbox backend visibility", () => {
  it("reports no sandbox backend when nothing is on PATH", () => {
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), "griha-no-backend-"));
    try {
      const env = { PATH: empty, GRIHA_SANDBOX_BACKEND: "", GRIHA_SKILL_SANDBOX: "" };
      const probe = detectSandboxBackend(env);
      assert.equal(probe.backend, null);
      assert.match(probe.reason ?? "", /no sandbox backend available/);
      assert.deepEqual(sandboxMeta(env), {
        backend: null,
        enforced: false,
        mode: "enforce",
        reason: probe.reason,
      });
    } finally {
      fs.rmSync(empty, { recursive: true, force: true });
    }
  });

  it("reports bwrap as an enforced backend on Linux", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griha-bwrap-"));
    try {
      fakeBinary(dir, "bwrap");
      const env = { PATH: dir, GRIHA_SANDBOX_BACKEND: "", GRIHA_SKILL_SANDBOX: "" };
      if (process.platform === "linux") {
        assert.equal(detectSandboxBackend(env).backend, "bwrap");
        const meta = sandboxMeta(env);
        assert.equal(meta.backend, "bwrap");
        assert.equal(meta.enforced, true);
        assert.equal(meta.mode, "enforce");
        assert.equal(sandboxMeta({ ...env, GRIHA_SKILL_SANDBOX: "shadow" }).enforced, false);
        assert.equal(sandboxMeta({ ...env, GRIHA_SANDBOX_BACKEND: "container" }).backend, null);
      } else {
        assert.equal(detectSandboxBackend(env).backend, null);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reports bwrap unavailable when its probe fails", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griha-bwrap-broken-"));
    try {
      fakeBinary(dir, "bwrap", 1); // бинарь есть, но namespace/запуск не работает
      const env = { PATH: dir, GRIHA_SANDBOX_BACKEND: "", GRIHA_SKILL_SANDBOX: "" };
      if (process.platform === "linux") {
        const probe = detectSandboxBackend(env);
        assert.equal(probe.backend, null);
        assert.match(probe.reason ?? "", /bwrap probe failed/);
        const meta = sandboxMeta(env);
        assert.equal(meta.backend, null);
        assert.equal(meta.enforced, false);
        assert.match(meta.reason ?? "", /bwrap probe failed/);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("exposes sandbox.backend in /api/app/meta", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-sandbox-meta-"));
    const prevHome = process.env.GRISH_AI_HOME;
    process.env.GRISH_AI_HOME = home;
    const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    try {
      const runtime = createSecretaryRuntime({
        store,
        config: { devMode: true, ownerTelegramId: "777000701", masterKey: Buffer.alloc(32, 7) },
      });
      const app = new Hono();
      app.route("/api/app", runtime.routes);
      const res = await app.request("/api/app/meta");
      assert.equal(res.status, 200);
      const body = (await res.json()) as { sandbox?: { backend: string | null; enforced: boolean; mode: string } };
      assert.ok(body.sandbox, "sandbox field is part of /meta");
      const meta = sandboxMeta(process.env);
      assert.deepEqual(body.sandbox, { backend: meta.backend, enforced: meta.enforced, mode: meta.mode });
      assert.equal("reason" in (body.sandbox as Record<string, unknown>), false, "V4-16: public /meta must not expose probe error text");
    } finally {
      store.close();
      if (prevHome === undefined) delete process.env.GRISH_AI_HOME;
      else process.env.GRISH_AI_HOME = prevHome;
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
