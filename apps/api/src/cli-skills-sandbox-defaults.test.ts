import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { defaultSandboxPolicy, resolveBackend } from "@griha/runtime";
import { resolveSkillSandboxMode, SkillSandboxExecutor } from "./app/cli-skills/executor.js";

describe("CLI skill sandbox defaults", () => {
  it("defaults the skill sandbox to enforce", () => {
    assert.equal(resolveSkillSandboxMode({}), "enforce");
    assert.equal(resolveSkillSandboxMode({ GRIHA_SKILL_SANDBOX: "shadow" }), "shadow");
    assert.equal(resolveSkillSandboxMode({ GRIHA_SKILL_SANDBOX: "off" }), "off");
    assert.equal(resolveSkillSandboxMode({ GRIHA_SKILL_SANDBOX: "enforce" }), "enforce");
  });

  it("reports host fallback honestly and refuses without a backend", async () => {
    const executor = new SkillSandboxExecutor({ mode: "enforce", backend: "host", env: { PATH: "" } });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griha-sandbox-default-"));
    try {
      fs.writeFileSync(path.join(dir, "run.mjs"), "console.log(JSON.stringify({ ok: true }))");
      const result = await executor.runPackageCommand({
        packageDir: dir,
        entrypoint: path.join(dir, "run.mjs"),
        args: [],
        limits: { timeoutMs: 5000, memoryMb: 128, maxOutputBytes: 64_000 },
      });
      assert.equal(result.ok, false);
      assert.equal(result.errorCode, "sandbox-unavailable");
      assert.equal(result.sandbox.enforcement, "partial");
      assert.equal(result.sandbox.mode, "host-fallback");
      assert.equal(result.sandbox.network, "host-bridge-only");
      assert.ok(Array.isArray(result.sandbox.reasons) && result.sandbox.reasons.length > 0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("requires explicit opt-in for the host backend", () => {
    const policy = defaultSandboxPolicy(os.tmpdir(), { mode: "workspace_write" });
    assert.throws(
      () => resolveBackend({ policy, backend: "host", binaryPath: process.execPath, argv: [], cwd: os.tmpdir(), allowHostFallback: true }, { PATH: "" }),
      /host backend is disabled/,
    );
    assert.equal(
      resolveBackend({ policy, backend: "host", binaryPath: process.execPath, argv: [], cwd: os.tmpdir(), allowHostFallback: true }, { PATH: "", GRIHA_SANDBOX_ALLOW_HOST: "1" }),
      "host",
    );
  });
});
