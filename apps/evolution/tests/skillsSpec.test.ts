import { describe, it, expect } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SkillRegistry } from "../src/core/skills.js";
import { PromptTemplateRegistry } from "../src/core/promptTemplates.js";

function makeSkill(root: string, name: string, extra: { allowedTools?: string; scripts?: boolean; desc?: string } = {}) {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  const fm = [
    "---",
    `name: ${name}`,
    `description: ${extra.desc ?? "Expenses budget tracker skill"}`,
    ...(extra.allowedTools ? [`allowed-tools: ${extra.allowedTools}`] : []),
    "---",
    "Body instructions",
  ].join("\n");
  writeFileSync(join(dir, "SKILL.md"), fm);
  if (extra.scripts) {
    mkdirSync(join(dir, "scripts"), { recursive: true });
    writeFileSync(join(dir, "scripts", "run.sh"), "echo hi");
    mkdirSync(join(dir, "references"), { recursive: true });
    writeFileSync(join(dir, "references", "x.md"), "# ref");
    mkdirSync(join(dir, "assets"), { recursive: true });
    writeFileSync(join(dir, "assets", "a.txt"), "asset");
  }
  return dir;
}

describe("W6-1 — skills spec", () => {
  it("collects scripts/references/assets and allowed-tools", () => {
    const root = mkdtempSync(join(tmpdir(), "evo-skills-"));
    makeSkill(root, "expenses", { allowedTools: "read write", scripts: true });
    const reg = new SkillRegistry();
    reg.scan([root]);
    const meta = reg.list()[0];
    expect(meta.allowedTools).toEqual(["read", "write"]);
    expect(meta.scripts).toHaveLength(1);
    expect(meta.references).toHaveLength(1);
    expect(meta.assets).toHaveLength(1);
    expect(meta.dir).toBe(join(root, "expenses"));
  });

  it("matchAll returns matching skills; force() loads by name", () => {
    const root = mkdtempSync(join(tmpdir(), "evo-skills-"));
    makeSkill(root, "expenses", { scripts: true });
    makeSkill(root, "coffee", { desc: "Coffee sales report" });
    const reg = new SkillRegistry();
    reg.scan([root]);
    expect(reg.matchAll("need the expenses budget").map((s) => s.name)).toEqual(["expenses"]);
    expect(reg.force("coffee")?.name).toBe("coffee");
    expect(reg.force("missing")).toBeNull();
  });
});

describe("W6-3 — prompt templates", () => {
  it("scans, renders placeholders and returns null for unknown templates", () => {
    const reg = new PromptTemplateRegistry(join(__dirname, "..", "prompts", "templates"));
    const list = reg.scan();
    expect(list.map((t) => t.name).sort()).toEqual(["bugfix", "feature", "refactor"]);
    const rendered = reg.render("bugfix", { title: "Retry cap", spec: "cap backoff" });
    expect(rendered).toContain("Retry cap");
    expect(rendered).toContain("cap backoff");
    expect(rendered).not.toContain("{{");
    expect(reg.render("missing", {})).toBeNull();
  });
});
