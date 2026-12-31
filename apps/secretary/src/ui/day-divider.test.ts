import { test } from "node:test";
import assert from "node:assert/strict";
import { dayDividerHtml, dayDividerLabel, dayKey } from "./day-divider.js";

test("dayDividerLabel: сегодня, вчера, дата", () => {
  const today = "2026-12-31T12:00:00.000Z";
  assert.equal(dayDividerLabel("2026-12-31T08:00:00.000Z", today), "Сегодня");
  assert.equal(dayDividerLabel("2026-12-30T08:00:00.000Z", today), "Вчера");
  assert.equal(dayDividerLabel("2026-12-28T08:00:00.000Z", today), "28 декабря");
  assert.equal(dayDividerLabel("not-a-date", today), "");
});

test("dayKey уважает таймзону; dayDividerHtml экранирует", () => {
  assert.equal(dayKey("2026-12-31T22:30:00.000Z", "Europe/Moscow"), "2027-01-01");
  assert.equal(dayDividerHtml("Сегодня"), '<div class="daypill" role="separator">Сегодня</div>');
  assert.doesNotMatch(dayDividerHtml("<script>"), /<script>/);
});
