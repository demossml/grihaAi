import { describe, it, expect } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SkillRegistry } from "../src/core/skills.js";

function makeSkill(root: string, name: string) {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: Expenses helper\n---\nBody`);
}

describe("W8-3 — skill trust", () => {
  it("withholds untrusted skills until the dir is trusted", () => {
    const trustedRoot = mkdtempSync(join(tmpdir(), "evo-trusted-"));
    const otherRoot = mkdtempSync(join(tmpdir(), "evo-untrusted-"));
    makeSkill(trustedRoot, "expenses");
    makeSkill(otherRoot, "rogue");

    const reg = new SkillRegistry();
    reg.scan([trustedRoot, otherRoot]);
    reg.applyTrust([trustedRoot]);

    const rogue = reg.list().find((s) => s.name === "rogue")!;
    expect(rogue.untrusted).toBe(true);
    expect(reg.loadSkill("rogue")).toBeNull();
    expect(reg.catalog()).toContain("[untrusted]");

    const ok = reg.loadSkill("expenses");
    expect(ok?.name).toBe("expenses");
  });
});
