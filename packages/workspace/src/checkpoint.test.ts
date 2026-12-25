import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createShadowCheckpoint, deleteShadowSessionRefs, diffShadowCheckpoints, restoreShadowCheckpoint } from "./checkpoint.js";

describe("shadow-git checkpoints", () => {
  it("snapshots untracked files and restores files without touching a user .git", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "griha-workspace-"));
    const workspace = path.join(root, "workspace");
    const shadowDir = path.join(root, "shadow.git");
    const scratchDir = path.join(root, "scratch");
    fs.mkdirSync(path.join(workspace, ".git"), { recursive: true });
    fs.writeFileSync(path.join(workspace, ".git", "HEAD"), "ref: refs/heads/main\n");
    fs.writeFileSync(path.join(workspace, "a.txt"), "one\n");
    fs.writeFileSync(path.join(workspace, "untracked.txt"), "u1\n");
    try {
      const first = await createShadowCheckpoint({ workspaceRoot: workspace, shadowDir, scratchDir, sessionId: "conv-1", label: "first" });
      assert.ok(first.ref.startsWith("refs/griha/checkpoints/conv-1/"));
      assert.ok(first.files.includes("a.txt"));
      assert.ok(first.files.includes("untracked.txt"));
      assert.equal(first.files.includes(".git/HEAD"), false);

      fs.writeFileSync(path.join(workspace, "a.txt"), "two\n");
      fs.writeFileSync(path.join(workspace, "new.txt"), "new\n");
      fs.rmSync(path.join(workspace, "untracked.txt"));
      const second = await createShadowCheckpoint({ workspaceRoot: workspace, shadowDir, scratchDir, sessionId: "conv-1", label: "second" });

      const diff = await diffShadowCheckpoints({ workspaceRoot: workspace, shadowDir, scratchDir, sessionId: "conv-1", fromRef: first.ref, toRef: second.ref });
      assert.ok(diff.some((entry) => entry.path === "a.txt" && entry.status.startsWith("M")));
      assert.ok(diff.some((entry) => entry.path === "new.txt" && entry.status.startsWith("A")));
      assert.ok(diff.some((entry) => entry.path === "untracked.txt" && entry.status.startsWith("D")));

      await restoreShadowCheckpoint({ workspaceRoot: workspace, shadowDir, scratchDir, sessionId: "conv-1", ref: first.ref });
      assert.equal(fs.readFileSync(path.join(workspace, "a.txt"), "utf8"), "one\n");
      assert.equal(fs.readFileSync(path.join(workspace, "untracked.txt"), "utf8"), "u1\n");
      assert.equal(fs.existsSync(path.join(workspace, "new.txt")), false);
      assert.equal(fs.readFileSync(path.join(workspace, ".git", "HEAD"), "utf8"), "ref: refs/heads/main\n");
      const removed = await deleteShadowSessionRefs({ workspaceRoot: workspace, shadowDir, sessionId: "conv-1" });
      assert.ok(removed >= 2);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
