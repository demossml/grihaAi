import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runCliAction } from "./executor.js";
import type { CliAction } from "./types.js";

describe("CLI executor cancellation", () => {
  it("kills the child process group and reports cli_cancelled on abort", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "griha-cli-exec-"));
    try {
      const binary = path.join(root, "wait.js");
      fs.writeFileSync(
        binary,
        `#!/usr/bin/env node
const fs = require("node:fs");
const cp = require("node:child_process");
fs.writeFileSync(process.env.TMPDIR + "/ready", "1");
cp.execFileSync("sleep", ["10"]);
`,
        { mode: 0o700 },
      );
      const action: CliAction = {
        name: "cli_test_sleep",
        description: "Wait for cancellation test",
        parameters: { type: "object", properties: {}, additionalProperties: false },
        argv: [],
        risk: "low",
        write: false,
        requiresApproval: false,
        timeoutMs: 10_000,
      };
      const runDir = path.join(root, "run");
      const tmpDir = path.join(runDir, "tmp");
      fs.mkdirSync(tmpDir, { recursive: true });
      const { promise: ready, resolve: markReady } = Promise.withResolvers<void>();
      const watcher = fs.watch(tmpDir, (_event, filename) => {
        if (filename !== "ready") return;
        watcher.close();
        markReady();
      });
      const controller = new AbortController();
      const pending = runCliAction({
        action,
        args: {},
        binaryPath: binary,
        installDir: root,
        runDir,
        configDir: path.join(root, "config"),
        signal: controller.signal,
      });
      await ready;
      controller.abort();
      const result = await pending;
      assert.equal(result.ok, false);
      assert.equal(result.errorCode, "cli_cancelled");
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
