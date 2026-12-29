import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { SecretaryStore } from "@griha/secretary-data";
import { recordBoundaryAudit } from "./app/turns/boundary-audit.js";

describe("W4-04 SEC-04 boundary audit telemetry", () => {
  it("records a security.boundary audit event for warn-mode findings", () => {
    const events: Array<Record<string, unknown>> = [];
    const store = { appendAudit: (event: Record<string, unknown>) => events.push(event) } as unknown as SecretaryStore;
    recordBoundaryAudit(
      store,
      { tenantId: "t1", userId: "u1", turnId: "turn1" },
      { findings: [{ label: "PII", kind: "email" }], mode: "warn", redacted: false, blocked: false },
      { destination: "llm_cloud", direction: "llm_cloud" },
    );
    assert.equal(events.length, 1);
    assert.equal(events[0]?.action, "security.boundary");
    assert.equal(events[0]?.targetType, "turn");
    const meta = events[0]?.meta as Record<string, unknown>;
    assert.equal(meta.mode, "warn");
    assert.deepEqual(meta.labels, ["PII"]);

    recordBoundaryAudit(
      store,
      { tenantId: "t1", userId: "u1" },
      { findings: [], mode: "warn", redacted: false, blocked: false },
      { destination: "llm_cloud", direction: "llm_cloud" },
    );
    assert.equal(events.length, 1, "no findings — no audit");
  });
});
