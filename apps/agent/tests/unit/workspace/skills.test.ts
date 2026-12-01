/**
 * U09 — per-workspace skill allow-list.
 */
import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { SkillMeta } from "@griha/skills";
import {
  ALWAYS_ENABLED_SKILLS,
  filterSkillsForWorkspace,
  getEnabledSkillsForChat,
} from "../../../src/services/workspace/skills.js";
import {
  getWorkspaceService,
  resetWorkspaceServiceForTests,
} from "../../../src/services/workspace/WorkspaceService.js";

const dirs: string[] = [];
const prevHome = process.env.GRISH_AI_HOME;

afterEach(() => {
  resetWorkspaceServiceForTests();
  if (prevHome === undefined) delete process.env.GRISH_AI_HOME;
  else process.env.GRISH_AI_HOME = prevHome;
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

function skill(name: string): SkillMeta {
  return { name, description: `skill ${name}`, path: `/skills/${name}/SKILL.md` };
}

const SKILLS = [skill("core"), skill("cleaning-check"), skill("expenses"), skill("owner-daily-brief")];

describe("filterSkillsForWorkspace", () => {
  it("undefined → все skills (legacy 1:1)", () => {
    assert.deepEqual(
      filterSkillsForWorkspace(SKILLS, undefined).map((s) => s.name),
      ["core", "cleaning-check", "expenses", "owner-daily-brief"],
    );
  });

  it("пустой массив не равен legacy: остаётся только core", () => {
    assert.deepEqual(filterSkillsForWorkspace(SKILLS, []).map((s) => s.name), ["core"]);
  });

  it("явный список фильтрует, core добавляется всегда", () => {
    assert.deepEqual(
      filterSkillsForWorkspace(SKILLS, ["cleaning-check"]).map((s) => s.name),
      ["core", "cleaning-check"],
    );
    assert.deepEqual(
      filterSkillsForWorkspace(SKILLS, ["cleaning-check", "core"]).map((s) => s.name),
      ["core", "cleaning-check"],
    );
    assert.deepEqual(ALWAYS_ENABLED_SKILLS, ["core"]);
  });

  it("неизвестные id игнорируются", () => {
    assert.deepEqual(filterSkillsForWorkspace(SKILLS, ["nope", " "]).map((s) => s.name), ["core"]);
  });
});

describe("getEnabledSkillsForChat", () => {
  it("нет chatId / нет binding → undefined (все skills)", () => {
    assert.equal(getEnabledSkillsForChat(undefined), undefined);
    process.env.GRISH_AI_HOME = (() => {
      const d = fs.mkdtempSync(path.join(os.tmpdir(), "griha-skills-"));
      dirs.push(d);
      return d;
    })();
    assert.equal(getEnabledSkillsForChat("-404"), undefined);
  });

  it("настроенный workspace ограничивает skills; cleaning по умолчанию доступен", () => {
    process.env.GRISH_AI_HOME = (() => {
      const d = fs.mkdtempSync(path.join(os.tmpdir(), "griha-skills-"));
      dirs.push(d);
      return d;
    })();
    const svc = getWorkspaceService();
    const ws = svc.create("Cafe 67");
    svc.bindChat({ chatId: "-100", workspaceId: ws.id });

    // Ничего не настраивали → все skills.
    assert.equal(getEnabledSkillsForChat("-100"), undefined);

    svc.setSkill(ws.id, "cleaning-check", true);
    svc.setSkill(ws.id, "expenses", false);
    assert.deepEqual(getEnabledSkillsForChat("-100"), ["cleaning-check"]);

    const filtered = filterSkillsForWorkspace(SKILLS, getEnabledSkillsForChat("-100"));
    assert.deepEqual(filtered.map((s) => s.name), ["core", "cleaning-check"]);
  });
});
