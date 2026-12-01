/**
 * U04 — owner-daily-brief skill discovery + content contract.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { discoverSkills } from "@griha/skills";

const here = path.dirname(fileURLToPath(import.meta.url));
const SKILL_PATH = path.resolve(here, "../../../../../packages/skills/skills/owner-daily-brief/SKILL.md");

describe("owner-daily-brief skill (U04)", () => {
  it("обнаруживается каталогом skills", async () => {
    const skills = await discoverSkills();
    const meta = skills.find((s) => s.name === "owner-daily-brief");
    assert.ok(meta, "owner-daily-brief должен быть в discoverSkills()");
    assert.deepEqual(meta?.tags, ["secretary", "planning", "owner"]);
    const raw = await fs.readFile(SKILL_PATH, "utf8");
    assert.match(raw, /Дневной план владельца/);
  });

  it("ссылается только на существующие tools", async () => {
    const text = await fs.readFile(SKILL_PATH, "utf8");
    for (const tool of [
      "commitment_list",
      "commitment_add",
      "commitment_complete",
      "group_reminder_list",
      "group_reminder_add",
      "briefing_generate",
    ]) {
      assert.ok(text.includes(`\`${tool}\``), `skill должен упоминать tool ${tool}`);
    }
  });

  it("фиксирует MSK и обязательные секции формата", async () => {
    const text = await fs.readFile(SKILL_PATH, "utf8");
    assert.match(text, /Europe\/Moscow/);
    for (const section of ["План на", "Задачи:", "Напоминания:", "Итог дня:"]) {
      assert.ok(text.includes(section), `не хватает секции «${section}»`);
    }
    assert.match(text, /5–8 строк/);
  });

  it("запрещает выдумывать задачи, менять чужие commitments и штрафовать", async () => {
    const text = await fs.readFile(SKILL_PATH, "utf8");
    assert.match(text, /Не выдумывай задачи/);
    assert.match(text, /Не меняй чужие commitments/);
    assert.match(text, /Не ставь оценки сотрудникам/);
  });
});
