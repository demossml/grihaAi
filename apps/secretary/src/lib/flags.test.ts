import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { FLAG_NAMES, isFlagEnabled, resolveFlags, resetFlagsForTests, setFlagOverride } from "./flags.js";

describe("feature flags", () => {
  it("parses ?ff=name:1,name2:0", () => {
    assert.deepEqual(resolveFlags("?ff=popoverAnchor:1,contentVisibility:0"), { popoverAnchor: true, contentVisibility: false });
    assert.deepEqual(resolveFlags("ff=navigationApi:false"), { navigationApi: false });
    assert.deepEqual(resolveFlags("?ff=unknown:1"), {});
    assert.deepEqual(resolveFlags(""), {});
  });

  it("defaults are stable outside the browser", () => {
    resetFlagsForTests();
    assert.equal(isFlagEnabled("contentVisibility"), true);
    assert.equal(isFlagEnabled("navigationApi"), false);
  });

  it("overrides take precedence and can be cleared", () => {
    resetFlagsForTests();
    setFlagOverride("virtualTranscript", true);
    assert.equal(isFlagEnabled("virtualTranscript"), true);
    setFlagOverride("virtualTranscript", null);
    assert.equal(isFlagEnabled("virtualTranscript"), false);
    resetFlagsForTests();
  });

  it("declares defaults for every flag", () => {
    resetFlagsForTests();
    for (const flag of FLAG_NAMES) assert.equal(typeof isFlagEnabled(flag), "boolean", flag);
    assert.equal(new Set(FLAG_NAMES).size, FLAG_NAMES.length);
  });
});
