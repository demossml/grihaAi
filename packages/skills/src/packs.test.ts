import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { discoverSkillsSync, getSkillsRoot, getSkillPack, listSkillPacks, SKILL_PACKS } from "./index.js";

describe("skill packs", () => {
  const bundled = new Set(discoverSkillsSync(getSkillsRoot()).map((skill) => skill.name));

  it("references only existing bundled skills", () => {
    for (const pack of SKILL_PACKS) {
      assert.ok(pack.id.length > 0);
      assert.ok(pack.name.length > 0);
      assert.ok(pack.description.length > 0);
      assert.ok(pack.skills.length > 0, `pack ${pack.id} must contain skills`);
      assert.equal(new Set(pack.skills).size, pack.skills.length, `pack ${pack.id} has duplicate skills`);
      for (const skill of pack.skills) {
        assert.ok(bundled.has(skill), `pack ${pack.id} references unknown skill ${skill}`);
      }
    }
  });

  it("uses unique pack ids and resolves by id", () => {
    const ids = SKILL_PACKS.map((pack) => pack.id);
    assert.equal(new Set(ids).size, ids.length);
    const finance = getSkillPack("finance");
    assert.ok(finance);
    assert.ok(finance.skills.includes("financial-report"));
    assert.equal(getSkillPack("does-not-exist"), undefined);
  });

  it("returns defensive copies from listSkillPacks", () => {
    const packs = listSkillPacks();
    const first = packs[0]!;
    assert.ok(first.skills.length > 0);
    (first.skills as string[]).push("core");
    assert.equal(SKILL_PACKS[0]!.skills.includes("core"), false);
  });
});
