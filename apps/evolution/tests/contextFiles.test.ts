import { describe, it, expect } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discoverContextFiles, contextFilesPrompt } from "../src/core/contextFiles.js";
import { SkillRegistry } from "../src/core/skills.js";

describe("Phase A — context files (AGENTS.md)", () => {
  it("collects AGENTS.md walking up to root, nearest first", () => {
    const root = mkdtempSync(join(tmpdir(), "evo-ctx-"));
    const sub = join(root, "src", "plugins");
    mkdirSync(sub, { recursive: true });
    writeFileSync(join(root, "AGENTS.md"), "ROOT-RULES");
    writeFileSync(join(root, "src", "AGENTS.md"), "SRC-RULES");
    const files = discoverContextFiles(sub, root);
    expect(files.map((f) => f.content)).toEqual(["SRC-RULES", "ROOT-RULES"]);
    expect(contextFilesPrompt(sub, root)).toContain("ROOT-RULES");
  });

  it("override replaces AGENTS.md in the same dir only", () => {
    const dir = mkdtempSync(join(tmpdir(), "evo-ctx-"));
    writeFileSync(join(dir, "AGENTS.md"), "BASE");
    writeFileSync(join(dir, "AGENTS.override.md"), "OVERRIDE");
    const files = discoverContextFiles(dir, dir);
    expect(files.map((f) => f.content)).toEqual(["OVERRIDE"]);
  });
});

describe("Phase A — skills catalogue + on-demand load", () => {
  it("catalog has names/descriptions without bodies; match loads the right skill", () => {
    const r = new SkillRegistry();
    r.scan([join(process.cwd(), "skills")]);
    const cat = r.catalog();
    expect(cat).toContain("missing-capability");
    expect(cat).not.toContain("Never propose changes to `core/`");
    const m = r.match("task_unfulfilled missing_capability: user asked for pdf export");
    expect(m?.name).toBe("missing-capability");
    expect(m?.body.length).toBeGreaterThan(0);
  });
});
