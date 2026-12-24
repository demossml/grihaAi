import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { skillsScreenHtml, type SkillsScreenModel } from "./skills.js";

function model(overrides: Partial<SkillsScreenModel> = {}): SkillsScreenModel {
  return {
    owner: false,
    canManage: false,
    spaces: [{ id: "sp1", name: "Space", icon: "🏠" }],
    spaceId: "sp1",
    rooms: [],
    roomId: null,
    skills: [{ name: "core", description: "Core", enabled: true, trustTier: "bundled" }],
    packs: [{ id: "executive", name: "Exec", description: "Desc", skills: ["core"] }],
    importPreview: null,
    importApprovalId: null,
    ...overrides,
  };
}

describe("skills screen policy UI", () => {
  it("counts default-enabled skills in packs and hides management actions for non-managers", () => {
    const html = skillsScreenHtml(model());
    assert.match(html, /1 вкл · 0 выкл из 1/);
    assert.doesNotMatch(html, /data-action="skill-pack-apply"/);
    assert.doesNotMatch(html, /data-action="toggle-space-skill"/);
    assert.match(html, /Управлять набором может владелец или администратор пространства/);
  });

  it("shows management actions for space managers", () => {
    const html = skillsScreenHtml(model({ canManage: true }));
    assert.match(html, /data-action="skill-pack-apply"/);
    assert.match(html, /data-action="toggle-space-skill"/);
  });
});
