import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discoverSkillsSync } from "./discover.js";
import { formatSkillsForPrompt } from "./format.js";
import { parseFrontmatter } from "./parse.js";

describe("parseFrontmatter", () => {
  it("returns empty object without frontmatter header or closing fence", () => {
    assert.deepEqual(parseFrontmatter("no frontmatter"), {});
    assert.deepEqual(parseFrontmatter("---\nname: x\n"), { name: "x" });
    assert.deepEqual(parseFrontmatter("---\nname: x\n---\nbody"), { name: "x" });
  });

  it("parses scalar, flow list, block list, commands and autoCreated", () => {
    const fm = parseFrontmatter(
      [
        "---",
        "name: demo",
        "description:  A skill  ",
        "version: 2",
        "tags: [a, b, , c]",
        "commands:",
        "  - /cmd1",
        "  - /cmd2",
        "autoCreated: yes",
        "unknown: value",
        "bad line",
        "empty:",
        "---",
      ].join("\r\n"),
    );
    assert.equal(fm.name, "demo");
    assert.equal(fm.description, "A skill");
    assert.equal(fm.version, "2");
    assert.deepEqual(fm.tags, ["a", "b", "c"]);
    assert.deepEqual(fm.commands, ["/cmd1", "/cmd2"]);
    assert.equal(fm.autoCreated, true);
    assert.equal(fm.unknown, "value");
    assert.equal(fm.empty, "");
  });

  it("handles tags string and autoCreated false values", () => {
    const fm = parseFrontmatter("---\ntags: one\nautoCreated: no\ncommands: /x,/y\n---\n");
    assert.equal(fm.tags, "one");
    assert.equal(fm.autoCreated, false);
    assert.equal(fm.commands, "/x,/y");
    assert.equal(parseFrontmatter("---\nautoCreated: 1\n---").autoCreated, true);
    assert.equal(parseFrontmatter("---\nautoCreated: true\n---").autoCreated, true);
    assert.equal(parseFrontmatter("---\nautoCreated: false\n---").autoCreated, false);
  });
});

describe("formatSkillsForPrompt edge cases", () => {
  it("returns fallback for empty and formats flags/descriptions", () => {
    assert.equal(formatSkillsForPrompt([]), "No skills available.");
    const meta = {
      name: "skill-a",
      description: " desc ",
      path: "/x",
      autoCreated: true,
      version: "3",
    } as unknown as Parameters<typeof formatSkillsForPrompt>[0][number];
    assert.equal(formatSkillsForPrompt([meta]), "- skill-a (autoCreated, v3): desc");
    const noDesc = { name: "skill-b", description: "   " } as unknown as Parameters<typeof formatSkillsForPrompt>[0][number];
    assert.equal(formatSkillsForPrompt([noDesc]), "- skill-b: (no description)");
    const plain = { name: "skill-c", description: "plain" } as unknown as Parameters<typeof formatSkillsForPrompt>[0][number];
    assert.equal(formatSkillsForPrompt([plain]), "- skill-c: plain");
  });
});

describe("discoverSkillsSync edge cases", () => {
  it("handles missing root, plain markdown skills, SKILL.md roots and empty tags/commands", () => {
    const root = mkdtempSync(join(tmpdir(), "skills-edge-"));
    try {
      assert.deepEqual(discoverSkillsSync(join(root, "missing")), []);

      mkdirSync(join(root, "plain"));
      writeFileSync(join(root, "plain", "note.md"), "---\nname: note\ntags: []\ncommands: [ ]\n---\nbody");
      mkdirSync(join(root, "nested", "skill-a"), { recursive: true });
      writeFileSync(
        join(root, "nested", "skill-a", "SKILL.md"),
        "---\ndescription: desc\nversion: 1\ntags: a, b\ncommands: /one /two\n---\n",
      );
      // A directory with SKILL.md is a root and must not be recursed into.
      mkdirSync(join(root, "nested", "skill-a", "child"), { recursive: true });
      writeFileSync(join(root, "nested", "skill-a", "child", "ignored.md"), "name: ignored");

      const skills = discoverSkillsSync(root);
      assert.deepEqual(
        skills.map((s) => s.name),
        ["note", "skill-a"],
      );
      const note = skills.find((s) => s.name === "note")!;
      assert.equal(note.tags, undefined);
      assert.equal(note.commands, undefined);
      assert.equal(note.description, "");
      const skill = skills.find((s) => s.name === "skill-a")!;
      assert.equal(skill.description, "desc");
      assert.equal(skill.version, "1");
      assert.deepEqual(skill.tags, ["a", "b"]);
      assert.deepEqual(skill.commands, ["/one", "/two"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
