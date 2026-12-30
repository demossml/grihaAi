import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { cachedSandboxMeta, publicSandboxMeta, resetSandboxMetaCacheForTests, sandboxMeta } from "./app/cli-skills/sandbox-probe.js";
import { resolveSkillSandboxMode } from "./app/cli-skills/executor.js";

describe("V4-16 cached sandbox probe and public /meta shape", () => {
  it("sandboxMeta probe runs once within TTL", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griha-probe-cache-"));
    const counter = path.join(dir, "count.txt");
    try {
      const script = path.join(dir, "docker");
      fs.writeFileSync(script, `#!/bin/sh\necho x >> "${counter}"\nexit 0\n`);
      fs.chmodSync(script, 0o755);
      resetSandboxMetaCacheForTests();
      const env = { PATH: dir, GRIHA_SANDBOX_BACKEND: "container", GRIHA_SKILL_SANDBOX: "enforce" };
      const first = cachedSandboxMeta(env, 60_000, 1_000);
      const second = cachedSandboxMeta(env, 60_000, 2_000);
      assert.deepEqual(second, first);
      assert.equal(first.backend, "container");
      assert.equal(fs.readFileSync(counter, "utf8").trim().split("\n").filter(Boolean).length, 1);
      const refreshed = cachedSandboxMeta(env, 60_000, 61_001);
      assert.equal(refreshed.backend, "container");
      assert.equal(
        fs.readFileSync(counter, "utf8").trim().split("\n").filter(Boolean).length,
        2,
        "F-05: after TTL expiry the probe really re-runs",
      );
    } finally {
      resetSandboxMetaCacheForTests();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("public sandbox view excludes the probe error text while internal meta keeps it", () => {
    const meta = { backend: null, enforced: false, mode: resolveSkillSandboxMode({}), reason: "bwrap probe failed: secret-detail" };
    assert.deepEqual(publicSandboxMeta(meta), { backend: null, enforced: false, mode: "enforce" });
    const actual = sandboxMeta({ PATH: "", GRIHA_SANDBOX_BACKEND: "", GRIHA_SKILL_SANDBOX: "enforce" });
    assert.equal(typeof actual.reason, "string");
    assert.equal("reason" in publicSandboxMeta(actual), false);
  });
});
