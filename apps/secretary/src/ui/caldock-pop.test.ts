import { test } from "node:test";
import assert from "node:assert/strict";
import { caldockPopReducer } from "./caldock-pop.js";

test("caldockPopReducer: переключение, открытие, закрытие", () => {
  let s = { open: false, date: "2026-12-31" };
  s = caldockPopReducer(s, { type: "toggle", date: "2026-12-31" });
  assert.equal(s.open, true);
  s = caldockPopReducer(s, { type: "toggle", date: "2026-12-31" });
  assert.equal(s.open, false);
  s = caldockPopReducer(s, { type: "open", date: "2027-01-02" });
  assert.deepEqual(s, { open: true, date: "2027-01-02" });
  assert.equal(caldockPopReducer(s, { type: "escape" }).open, false);
  assert.equal(caldockPopReducer(s, { type: "outside" }).open, false);
  assert.equal(caldockPopReducer(s, { type: "close" }).open, false);
});
