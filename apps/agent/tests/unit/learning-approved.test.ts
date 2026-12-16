import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  SkillProposalStore,
  processApprovedProposals,
} from "../../src/utils/learning/skill-improver.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

describe("approved proposal processing", () => {
  it("activates approved proposals through the gate and leaves pending untouched", async () => {
    const root = tempDir("skills-");
    const proposalDir = tempDir("proposals-");
    fs.mkdirSync(path.join(root, "core", ".versions"), { recursive: true });
    fs.writeFileSync(path.join(root, "core", "SKILL.md"), "# Core\nold");
    fs.writeFileSync(path.join(root, "core", ".versions", "v2.md"), "# Core\nnew");
    const store = new SkillProposalStore(proposalDir);
    await store.save({
      id: "p-approved",
      kind: "core-edit",
      title: "approved change",
      content: "new",
      status: "approved",
      createdAt: "2026-01-01T00:00:00Z",
      affectedSkillId: "core",
    });
    await store.save({
      id: "p-pending",
      kind: "core-edit",
      title: "pending change",
      content: "x",
      status: "pending",
      createdAt: "2026-01-01T00:00:00Z",
    });
    const results = await processApprovedProposals({
      skillsRoot: root,
      store,
      env: { GRIHA_AGENT_RUNTIME: "1" },
    });
    assert.equal(results.length, 1);
    assert.equal(results[0].ok, true);
    assert.equal((await store.get("p-approved"))?.status, "applied");
    assert.equal((await store.get("p-pending"))?.status, "pending");
    assert.match(fs.readFileSync(path.join(root, "core", "SKILL.md"), "utf8"), /new/);
  });

  it("marks failed proposals and reports errors without throwing", async () => {
    const root = tempDir("skills-");
    const proposalDir = tempDir("proposals-");
    fs.mkdirSync(path.join(root, "core"), { recursive: true });
    fs.writeFileSync(path.join(root, "core", "SKILL.md"), "# Core\nold");
    const store = new SkillProposalStore(proposalDir);
    await store.save({
      id: "p-bad",
      kind: "core-edit",
      title: "bad change",
      content: "x",
      status: "approved",
      createdAt: "2026-01-01T00:00:00Z",
    });
    const results = await processApprovedProposals({
      skillsRoot: root,
      store,
      env: { GRIHA_AGENT_RUNTIME: "1" },
    });
    assert.equal(results[0].ok, false);
    assert.equal((await store.get("p-bad"))?.status, "failed");
  });
});
