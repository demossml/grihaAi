import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { formatCleaningVerdict } from "../../../src/services/cleaning/format.js";

const base = {
  verdict: "remarks" as const,
  zone: "бар",
  ok: ["стойка"],
  issues: ["мусор у мусорки", "разводы на стекле"],
  confidence: 0.8,
};

describe("formatCleaningVerdict", () => {
  it("ровно 5 строк и фиксированный порядок", () => {
    const out = formatCleaningVerdict(base, { role: "смена" });
    const lines = out.split("\n");
    assert.equal(lines.length, 5);
    assert.equal(lines[0], "Зона: бар");
    assert.equal(lines[1], "Вердикт: замечания");
    assert.equal(lines[2], "Пункты: мусор у мусорки; разводы на стекле");
    assert.equal(lines[3], "Роль/смена: смена");
    assert.equal(lines[4], "Вопрос: —");
  });

  it("ок без замечаний → «замечаний нет»", () => {
    const out = formatCleaningVerdict({ ...base, verdict: "ok", issues: [] }, { role: "бариста" });
    assert.match(out, /^Пункты: замечаний нет$/m);
    assert.match(out, /^Вердикт: ок$/m);
  });

  it("unknown → «не видно»", () => {
    const out = formatCleaningVerdict({ ...base, verdict: "unknown", issues: [] });
    assert.match(out, /^Вердикт: не видно$/m);
  });

  it("role теряет имя: «смена Маша» → «смена»", () => {
    const out = formatCleaningVerdict(base, { role: "смена Маша" });
    assert.match(out, /^Роль\/смена: смена$/m);
    assert.doesNotMatch(out, /Маша/);
  });

  it("неизвестная роль → «не указан», имя не утекает", () => {
    const out = formatCleaningVerdict(base, { role: "Маша" });
    assert.match(out, /^Роль\/смена: не указан$/m);
    assert.doesNotMatch(out, /Маша/);
  });

  it("нет зоны → вопрос «уточните зону»", () => {
    const out = formatCleaningVerdict({ ...base, zone: "" }, { role: "смена" });
    assert.match(out, /^Зона: не указана$/m);
    assert.match(out, /^Вопрос: уточните зону$/m);
  });

  it("issues обрезаются до 3 и склеиваются в одну строку", () => {
    const out = formatCleaningVerdict({
      ...base,
      issues: ["a", "b", "c", "d"],
    });
    const points = out.split("\n")[2];
    assert.equal(points, "Пункты: a; b; c");
  });

  it("многострочные issue нормализуются в одну строку", () => {
    const out = formatCleaningVerdict({ ...base, issues: ["мусор\nу мусорки"] });
    assert.match(out, /^Пункты: мусор у мусорки$/m);
    assert.equal(out.split("\n").length, 5);
  });
});
