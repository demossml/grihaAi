import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  formatCleaningSummary,
  mskDayLabel,
  mskDayRange,
  parseDayRange,
  summarizeCleaningChecks,
} from "../../../src/services/cleaning/summary.js";
import type { CleaningCheckRecord } from "../../../src/services/cleaning/types.js";

function rec(patch: Partial<CleaningCheckRecord>): CleaningCheckRecord {
  return {
    id: Math.random().toString(36),
    chatId: "-100",
    zone: "бар",
    verdict: "ok",
    ok: [],
    issues: [],
    confidence: 0.9,
    status: "new",
    source: "telegram",
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:00:00.000Z",
    ...patch,
  };
}

describe("cleaning summary", () => {
  it("считает вердикты, статусы и зоны", () => {
    const c = summarizeCleaningChecks([
      rec({ verdict: "ok" }),
      rec({ verdict: "remarks", zone: "бар" }),
      rec({ verdict: "bad", zone: "санузел", status: "escalated" }),
      rec({ verdict: "unknown", zone: "санузел", status: "needs_review", confidence: 0.1 }),
      rec({ verdict: "ok", zone: "столы", status: "confirmed" }),
      rec({ verdict: "remarks", zone: "бар", status: "dismissed" }),
    ]);
    assert.equal(c.total, 6);
    assert.deepEqual(
      [c.ok, c.remarks, c.bad, c.unknown],
      [2, 2, 1, 1],
    );
    assert.equal(c.needsReview, 1);
    assert.equal(c.escalated, 1);
    assert.equal(c.confirmed, 1);
    assert.equal(c.dismissed, 1);
    assert.deepEqual(c.zones, [
      { zone: "бар", count: 3 },
      { zone: "санузел", count: 2 },
      { zone: "столы", count: 1 },
    ]);
  });

  it("пусто → честные нули и «Проверок нет.»", () => {
    const text = formatCleaningSummary(summarizeCleaningChecks([]), { dayLabel: "01.12" });
    assert.match(text, /Проверок нет\./);
    assert.doesNotMatch(text, /Всего проверок/);
  });

  it("формат 5–8 строк с зонами и вниманием", () => {
    const text = formatCleaningSummary(
      summarizeCleaningChecks([
        rec({ verdict: "ok" }),
        rec({ verdict: "bad", zone: "санузел", status: "escalated" }),
        rec({ verdict: "unknown", status: "needs_review" }),
      ]),
      { dayLabel: "01.12", chatTitle: "6.7 Багратиона" },
    );
    const lines = text.split("\n");
    assert.ok(lines.length >= 5 && lines.length <= 8, `lines=${lines.length}`);
    assert.match(text, /6\.7 Багратиона/);
    assert.match(text, /Требуют внимания: 2/);
  });

  it("MSK-день и метка", () => {
    const now = new Date("2026-12-01T20:30:00Z");
    assert.deepEqual(mskDayRange(now), {
      from: "2026-11-30T21:00:00.000Z",
      to: "2026-12-01T21:00:00.000Z",
    });
    assert.equal(mskDayLabel(now), "01.12");
  });

  it("parseDayRange: YYYY-MM-DD в MSK, to эксклюзивный", () => {
    assert.deepEqual(parseDayRange("2026-12-01", "2026-12-01"), {
      from: "2026-11-30T21:00:00.000Z",
      to: "2026-12-01T21:00:00.000Z",
    });
  });

  it("parseDayRange: мусор → undefined", () => {
    assert.equal(parseDayRange("not-a-date", undefined), undefined);
  });
});
