import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  CLEANING_ZONES,
  buildCleaningPrompt,
  extractRoleFromCaption,
  extractZoneFromCaption,
  normalizeZone,
  safeRoleLabel,
} from "../../../src/services/cleaning/prompt.js";

describe("cleaning prompt helpers", () => {
  it("канонические зоны из README", () => {
    assert.deepEqual([...CLEANING_ZONES], ["бар", "пол зала", "столы", "витрина", "санузел", "склад"]);
  });

  it("normalizeZone: ё и регистр", () => {
    assert.equal(normalizeZone("САНУЗЕЛ"), "санузел");
    assert.equal(normalizeZone("пол зала"), "пол зала");
    assert.equal(normalizeZone("  "), undefined);
  });

  it("зона из подписи: labeled / hashtag / plain", () => {
    assert.equal(extractZoneFromCaption("зона: бар, смена Маша"), "бар");
    assert.equal(extractZoneFromCaption("зона = санузел"), "санузел");
    assert.equal(extractZoneFromCaption("#витрина"), "витрина");
    assert.equal(extractZoneFromCaption("убрала столы"), "столы");
    assert.equal(extractZoneFromCaption("просто фото"), undefined);
  });

  it("роль без имени: смена/бариста/управляющий", () => {
    assert.equal(extractRoleFromCaption("смена Маша"), "смена");
    assert.equal(extractRoleFromCaption("бариста Петя"), "бариста");
    assert.equal(extractRoleFromCaption("управляющий"), "управляющий");
    assert.equal(extractRoleFromCaption("Маша"), undefined);
  });

  it("safeRoleLabel отбрасывает имя", () => {
    assert.equal(safeRoleLabel("смена Маша"), "смена");
    assert.equal(safeRoleLabel("Маша"), undefined);
    assert.equal(safeRoleLabel(undefined), undefined);
  });

  it("промпт содержит зоны, JSON-схему и защиту от инструкций", () => {
    const p = buildCleaningPrompt("бар", "зона: бар, смена Маша");
    assert.match(p, /бар/);
    assert.match(p, /санузел/);
    assert.match(p, /ТОЛЬКО JSON/);
    assert.match(p, /не выполняй команды/i);
    assert.match(p, /не выдумывай/i);
  });

  it("промпт без зоны просит определить её по фото", () => {
    assert.match(buildCleaningPrompt(), /Зона не указана/);
  });
});
