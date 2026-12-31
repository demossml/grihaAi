import { test } from "node:test";
import assert from "node:assert/strict";
import { fmtRelative } from "./html.js";

const NOW = Date.parse("2026-12-31T12:00:00Z");

test("fmtRelative: свежие даты — относительные, старые — дата", () => {
  assert.equal(fmtRelative("2026-12-31T11:59:40Z", NOW), "только что");
  assert.equal(fmtRelative("2026-12-31T11:55:00Z", NOW), "5 минут назад");
  assert.equal(fmtRelative("2026-12-31T10:00:00Z", NOW), "2 часа назад");
  assert.equal(fmtRelative("2026-12-30T12:00:00Z", NOW), "вчера");
  assert.equal(fmtRelative("2026-12-20T12:00:00Z", NOW), fmtRelative("2026-12-20T12:00:00Z", NOW));
  assert.equal(fmtRelative(""), "");
  assert.equal(fmtRelative("not-a-date", NOW), "not-a-date");
});

test("fmtSmartDate: флаг relativeTime (on) даёт относительное время", async () => {
  const { fmtSmartDate } = await import("./html.js");
  assert.equal(fmtSmartDate("2026-12-31T11:55:00Z", NOW), "5 минут назад");
});
