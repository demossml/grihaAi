import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SkillSandboxExecutor } from "./app/cli-skills/executor.js";

async function runShadow(env: NodeJS.ProcessEnv) {
  const executor = new SkillSandboxExecutor({ mode: "shadow", backend: "host", env });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griha-sandbox-shadow-"));
  try {
    fs.writeFileSync(path.join(dir, "run.mjs"), "console.log(JSON.stringify({ ok: true }))");
    return await executor.runPackageCommand({
      packageDir: dir,
      entrypoint: path.join(dir, "run.mjs"),
      args: [],
      limits: { timeoutMs: 5000, memoryMb: 128, maxOutputBytes: 64_000 },
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe("shadow sandbox host fallback (V4-05 / D15-A)", () => {
  it("shadow without ALLOW_HOST refuses host execution when the sandbox is unavailable", async () => {
    const result = await runShadow({ PATH: "" });
    assert.equal(result.ok, false);
    assert.equal(result.errorCode, "sandbox-unavailable");
  });

  it("shadow with ALLOW_HOST=1 falls back to host", async () => {
    const result = await runShadow({ PATH: "", GRIHA_SANDBOX_ALLOW_HOST: "1" });
    assert.equal(result.ok, true);
    assert.equal(result.sandbox.backend, "host");
    assert.equal(result.sandbox.enforcement, "partial");
  });

  it("enforce still refuses host execution", async () => {
    const executor = new SkillSandboxExecutor({ mode: "enforce", backend: "host", env: { PATH: "" } });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griha-sandbox-shadow-"));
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
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
