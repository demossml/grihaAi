import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { coffeeSkillFailureCode, shouldFallbackToLegacyCoffee } from "./worker.js";

describe("coffee67 skill failure falls back to the legacy handler (COF-05)", () => {
  it("falls back when the skill cannot resolve its secret or its operation", () => {
    for (const code of ["skill-secret-missing", "validation-error", "skill-not-found", "skill-operation-not-found"]) {
      assert.equal(shouldFallbackToLegacyCoffee(code), true, code);
    }
  });

  it("does not fall back for approval pauses, upstream errors or unknown codes", () => {
    for (const code of ["approval-required", "upstream-http-error", "timeout", "policy-denied", "coffee_skill_failed", undefined]) {
      assert.equal(shouldFallbackToLegacyCoffee(code), false, String(code));
    }
  });

  it("reads the code from errorCode or error", () => {
    assert.equal(coffeeSkillFailureCode({ ok: false, errorCode: "skill-secret-missing" }), "skill-secret-missing");
    assert.equal(coffeeSkillFailureCode({ ok: false, error: "skill-not-found" }), "skill-not-found");
    assert.equal(coffeeSkillFailureCode({ ok: false }), undefined);
  });
});
