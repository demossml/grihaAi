import { test } from "node:test";
import assert from "node:assert/strict";
import { LiveDiagnostics } from "./diagnostics.js";

test("LiveDiagnostics keeps bounded ring, sanitizes secrets and preserves metric fields", () => {
  const diag = new LiveDiagnostics({ stdout: false, maxEntries: 80, minLevel: "debug" });
  for (let i = 0; i < 120; i++) diag.debug("tick", { i });
  assert.equal(diag.count(), 80);
  diag.info("metrics", { firstTokenMs: 42, tokensIn: 5, tokensOut: 3, token: "abc", apiKey: "sk-123456789012345678901234", nested: { secret: "value", ok: true } });
  diag.error("client.event", { message: "Authorization: Bearer top-secret-token" });
  const entries = diag.snapshot(10);
  const metrics = entries.find((entry) => entry.stage === "metrics");
  assert.ok(metrics);
  assert.equal(metrics?.data.firstTokenMs, 42);
  assert.equal(metrics?.data.tokensIn, 5);
  assert.equal(metrics?.data.token, "<REDACTED>");
  assert.equal(metrics?.data.apiKey, "<REDACTED>");
  assert.equal((metrics?.data.nested as Record<string, unknown>).secret, "<REDACTED>");
  const serialized = JSON.stringify(diag.snapshot());
  assert.ok(!serialized.includes("sk-123456789012345678901234"));
  assert.ok(!serialized.includes("top-secret-token"));
  const recorded = diag.recordClient("manual", "pwa_1", [
    { level: "error", event: "ws.error", data: { message: "Bearer nope", count: 1 } },
  ]);
  assert.equal(recorded, 1);
  const client = diag.snapshot(5).find((entry) => entry.stage === "client.ws.error");
  assert.ok(client);
  assert.equal(client?.data.clientId, "pwa_1");
  assert.ok(!JSON.stringify(client).includes("nope"));
  assert.ok(diag.textPreview("a".repeat(500), 20).endsWith("…[+480]"));
});
