import { describe, it } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { runEvals } from "../../src/services/eval/runner.js";

describe("golden evals", () => {
  it("routing and receipt fixtures pass", () => {
    const summary = runEvals(path.join(process.cwd(), "evals"));
    assert.equal(
      summary.ok,
      true,
      JSON.stringify(
        summary.results.filter((r) => !r.pass),
        null,
        2,
      ),
    );
    assert.equal(summary.failed, 0);
    assert.ok(summary.total >= 8);
  });
});
