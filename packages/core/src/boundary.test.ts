import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { BoundaryGuard, detectBoundaryFindings } from "./boundary.js";

describe("BoundaryGuard", () => {
  it("detects secrets and PII", () => {
    const findings = detectBoundaryFindings("key sk-abcdefghijklmnopqrstuvwxyz123456 and user@example.com");
    assert.ok(findings.some((f) => f.label === "SECRET"));
    assert.ok(findings.some((f) => f.label === "PII"));
  });

  it("warns without changing content", () => {
    const guard = new BoundaryGuard({ mode: "warn" });
    const result = guard.scanOutbound("user@example.com", "http_request");
    assert.equal(result.content, "user@example.com");
    assert.equal(result.blocked, false);
    assert.equal(result.redacted, false);
    assert.ok(result.findings.length > 0);
  });

  it("redacts in redact mode and blocks configured sink in block mode", () => {
    const redact = new BoundaryGuard({ mode: "redact" }).scanOutbound("email user@example.com", "llm_cloud");
    assert.equal(redact.content.includes("user@example.com"), false);
    assert.match(redact.content, /\[REDACTED:PII\]/);
    const blocked = new BoundaryGuard({ mode: "block", blockSinks: ["http_request"] }).scanOutbound("sk-abcdefghijklmnopqrstuvwxyz123456", "http_request");
    assert.equal(blocked.blocked, true);
    const other = new BoundaryGuard({ mode: "block", blockSinks: ["http_request"] }).scanOutbound("user@example.com", "memory");
    assert.equal(other.blocked, false);
  });
});
