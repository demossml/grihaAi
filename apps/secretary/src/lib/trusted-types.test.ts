import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { installTrustedTypesPolicy, resetTrustedTypesForTests, toTrustedHtml, TT_POLICY_NAME, trustedTypesSupported } from "./trusted-types.js";
import { esc } from "./html.js";

describe("trusted types policy", () => {
  it("is a no-op outside the browser", () => {
    resetTrustedTypesForTests();
    assert.equal(trustedTypesSupported(), false);
    assert.equal(installTrustedTypesPolicy(), false);
    assert.equal(toTrustedHtml("<b>x</b>"), "<b>x</b>");
  });

  it("keeps policy name in sync with CSP", () => {
    assert.equal(TT_POLICY_NAME, "griha-secretary");
  });

  it("esc() neutralises markup", () => {
    assert.equal(esc("<img src=x onerror=1>"), "&lt;img src=x onerror=1&gt;");
  });
});
