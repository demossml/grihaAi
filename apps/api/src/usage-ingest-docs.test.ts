import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));

describe("usage ingest tenant env documentation (V4-02 / D23)", () => {
  it("env example documents GRIHA_USAGE_INGEST_TENANT_ID together with the token", () => {
    const text = fs.readFileSync(path.join(ROOT, "deploy/griha-ai.env.example"), "utf8");
    assert.match(text, /GRIHA_USAGE_INGEST_TENANT_ID=/);
    assert.match(text, /GRIHA_USAGE_INGEST_TENANT_ID=[^\n]*404/, "explains that ingest is off without it");
  });

  it("update-safe script lists the tenant id among required keys", () => {
    const text = fs.readFileSync(path.join(ROOT, "deploy/test-update-safe.sh"), "utf8");
    assert.match(text, /GRIHA_USAGE_INGEST_TENANT_ID/);
  });

  it("ADR mentions the mandatory tenant binding", () => {
    const text = fs.readFileSync(path.join(ROOT, "docs/adr/ADR-001-two-agents-and-cross-db.md"), "utf8");
    assert.match(text, /GRIHA_USAGE_INGEST_TENANT_ID/);
  });
});
