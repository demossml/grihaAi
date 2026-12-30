import { describe, it, expect } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { SkillRegistry, parseFrontmatter, validateSkillMeta } from "../src/core/skills.js";

describe("core/skills", () => {
  it("parses frontmatter and body", () => {
    const { meta, body } = parseFrontmatter("---\nname: demo\ndescription: Use when demo\n---\nBody text");
    expect(meta.name).toBe("demo");
    expect(meta.description).toBe("Use when demo");
    expect(body).toBe("Body text");
  });

  it("validates name/description rules", () => {
    expect(validateSkillMeta({ name: "good-name", description: "x" }).ok).toBe(true);
    expect(validateSkillMeta({ name: "Bad Name", description: "x" }).ok).toBe(false);
    expect(validateSkillMeta({ name: "x", description: "" }).ok).toBe(false);
  });

  it("lists only metadata and loads body on demand", () => {
    const dir = mkdtempSync(join(tmpdir(), "evo-skills-"));
    const s = join(dir, "demo");
    mkdirSync(s);
    writeFileSync(join(s, "SKILL.md"), "---\nname: demo\ndescription: Demo skill\n---\nSECRET-BODY");
    const r = new SkillRegistry();
    const list = r.scan([dir]);
    expect(list).toHaveLength(1);
    expect(JSON.stringify(list)).not.toContain("SECRET-BODY");
    expect(r.loadSkill("demo")!.body).toBe("SECRET-BODY");
    expect(r.loadSkill("missing")).toBeNull();
  });

  it("ignores invalid SKILL.md without failing scan", () => {
    const dir = mkdtempSync(join(tmpdir(), "evo-skills-"));
    const s = join(dir, "bad");
    mkdirSync(s);
    writeFileSync(join(s, "SKILL.md"), "---\nname: Bad Name\n---\nbody");
    const r = new SkillRegistry();
    expect(r.scan([dir])).toEqual([]);
  });

  it("discovers the bundled missing-capability skill", () => {
    const r = new SkillRegistry();
    const list = r.scan([resolve(__dirname, "../skills")]);
    expect(list.map((s) => s.name)).toContain("missing-capability");
  });
});
