import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { discoverSkillsSync, formatSkillsForPrompt, readSkillBody, readSkillResource, selectTriggeredSkills } from "./index.js";

describe("progressive skills metadata and triggers", () => {
  it("discovers triggers/resources and returns metadata-only catalog", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "griha-skills-"));
    const skillDir = path.join(root, "receipts");
    fs.mkdirSync(path.join(skillDir, "references"), { recursive: true });
    fs.mkdirSync(path.join(skillDir, "assets"), { recursive: true });
    fs.writeFileSync(
      path.join(skillDir, "SKILL.md"),
      `---\nname: receipts\ndescription: Check receipts and totals\ntrigger_keywords: [чек, receipt]\ntrigger_tasks: [finance]\ntrigger_paths: ["**/*.pdf"]\ninject: manual\n---\n\n# Receipts body\nFull instructions for receipts.\n`,
    );
    fs.writeFileSync(path.join(skillDir, "references", "rules.md"), "rules");
    try {
      const skills = discoverSkillsSync(root);
      assert.equal(skills.length, 1);
      const skill = skills[0]!;
      assert.deepEqual(skill.triggers, [
        { type: "keyword", keywords: ["чек", "receipt"] },
        { type: "task", taskTypes: ["finance"] },
        { type: "path", globs: ["**/*.pdf"] },
      ]);
      assert.deepEqual(skill.resources, { references: ["rules.md"] });
      assert.equal(skill.inject, "manual");
      const catalog = formatSkillsForPrompt(skills);
      assert.match(catalog, /^- receipts/m);
      assert.equal(catalog.includes("Full instructions for receipts"), false);
      assert.ok(selectTriggeredSkills(skills, { message: "Проверь чек" }).length === 1);
      assert.ok(selectTriggeredSkills(skills, { message: "hello", taskType: "finance" }).length === 1);
      assert.ok(selectTriggeredSkills(skills, { message: "hello", paths: ["docs/scan.PDF"] }).length === 1);
      assert.equal(selectTriggeredSkills(skills, { message: "hello" }).length, 0);
      assert.match(readSkillBody(skill).content, /Full instructions/);
      assert.equal(readSkillResource(skill, "references/rules.md").content, "rules");
      assert.throws(() => readSkillResource(skill, "../escape.md"));
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
