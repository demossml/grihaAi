import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createShadowCheckpoint } from "./checkpoint.js";

const IDENTITY_VARS = ["GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL", "EMAIL"] as const;

describe("shadow-git checkpoints without a configured git identity (BL-02)", () => {
  it("creates a checkpoint when no git identity is configured", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "griha-checkpoint-identity-"));
    const workspace = path.join(root, "workspace");
    const shadowDir = path.join(root, "shadow.git");
    const scratchDir = path.join(root, "scratch");
    fs.mkdirSync(workspace, { recursive: true });
    fs.writeFileSync(path.join(workspace, "a.txt"), "one\n");
    const emptyConfig = path.join(root, "empty.gitconfig");
    fs.writeFileSync(emptyConfig, "");

    const saved = new Map<string, string | undefined>();
    for (const key of [...IDENTITY_VARS, "GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM"]) saved.set(key, process.env[key]);
    process.env.GIT_CONFIG_GLOBAL = emptyConfig;
    process.env.GIT_CONFIG_NOSYSTEM = "1";
    for (const key of IDENTITY_VARS) delete process.env[key];

    try {
      const first = await createShadowCheckpoint({ workspaceRoot: workspace, shadowDir, scratchDir, sessionId: "conv-no-identity", label: "first" });
      assert.match(first.commit, /^[0-9a-f]{40}$/);
      assert.ok(first.files.includes("a.txt"));

      fs.writeFileSync(path.join(workspace, "a.txt"), "two\n");
      const second = await createShadowCheckpoint({ workspaceRoot: workspace, shadowDir, scratchDir, sessionId: "conv-no-identity", label: "second" });
      assert.match(second.commit, /^[0-9a-f]{40}$/);
      assert.notEqual(second.commit, first.commit);
    } finally {
      for (const [key, value] of saved) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
