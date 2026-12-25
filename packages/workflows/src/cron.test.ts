import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { nextCronTime, parseCronExpression } from "./cron.js";

describe("cron parser", () => {
  it("parses ranges/lists/steps and computes next UTC occurrence", () => {
    const fields = parseCronExpression("*/5 9-10 * * 1-5");
    assert.ok(fields.minutes.has(0) && fields.minutes.has(55));
    assert.ok(fields.hours.has(9) && fields.hours.has(10));
    const next = nextCronTime("*/5 * * * *", new Date("2026-01-01T00:02:10Z"), "UTC");
    assert.equal(next.toISOString(), "2026-01-01T00:05:00.000Z");
  });

  it("rejects invalid expressions", () => {
    assert.throws(() => parseCronExpression("* * * *"));
    assert.throws(() => parseCronExpression("61 * * * *"));
  });
});
