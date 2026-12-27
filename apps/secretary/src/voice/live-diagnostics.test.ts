import { test } from "node:test";
import assert from "node:assert/strict";
import { LiveDiagnostics } from "./live-diagnostics.js";

test("LiveDiagnostics keeps bounded sanitized history and upload payload", () => {
  const diag = new LiveDiagnostics("pwa_test", 60);
  for (let i = 0; i < 80; i++) {
    diag.info("tick", { i });
  }
  assert.equal(diag.count(), 60);
  assert.equal(diag.snapshot(5).length, 5);
  diag.info("metrics", { firstTokenMs: 42, tokensIn: 5, token: "abc", apiKey: "sk-123456789012345678901234" });
  diag.error("ws.error", {
    message: "Authorization: Bearer abc.def_123 token=ghp_abcdefghijklmnopqrstuvwxyz",
    apiKey: "sk-123456789012345678901234",
    nested: { secret: "value", ok: true },
  });
  const payload = diag.uploadPayload("manual", "lv_1");
  assert.equal(payload.clientId, "pwa_test");
  assert.equal(payload.sessionId, "lv_1");
  const serialized = JSON.stringify(payload);
  assert.ok(!serialized.includes("ghp_abcdefghijklmnopqrstuvwxyz"));
  assert.ok(!serialized.includes("sk-123456789012345678901234"));
  assert.ok(!serialized.includes('"value"'));
  assert.ok(serialized.includes("<REDACTED>"));
  assert.ok(serialized.includes("42"));
  assert.ok(serialized.includes("firstTokenMs"));
  assert.ok(diag.text(10).includes("ws.error"));
});
