import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { hasCapability, ROLE_CAPABILITIES } from "./index.js";

describe("secretary-core", () => {
  it("maps role capabilities", () => {
    assert.equal(hasCapability("owner", "providers.manage"), true);
    assert.equal(hasCapability("member", "providers.manage"), false);
    assert.equal(hasCapability("member", "chat"), true);
    assert.ok(ROLE_CAPABILITIES.viewer.includes("memory.read"));
  });
});
