import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { listObsEventFiles } from "./index.js";

describe("V4-24 observability barrel export", () => {
  it("exports listObsEventFiles from the package barrel", () => {
    assert.equal(typeof listObsEventFiles, "function");
  });
});
