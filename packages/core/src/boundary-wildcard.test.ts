import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { BoundaryGuard } from "./boundary.js";

describe("W4-04 SEC-04 boundary block coverage", () => {
  it("blocks wildcard tool destinations in block mode", () => {
    const guard = new BoundaryGuard({ mode: "block" });
    const browser = guard.scanOutbound("email user@example.com", "browser_navigate");
    assert.equal(browser.blocked, true);
    const coffee = guard.scanOutbound("email user@example.com", "coffee_sales");
    assert.equal(coffee.blocked, true);
    const local = guard.scanOutbound("email user@example.com", "memory");
    assert.equal(local.blocked, false);
  });
});
