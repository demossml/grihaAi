import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

describe("V4-23 SECRETARY-PWA docs match dev/PWA guard", () => {
  it("documents PWA and dev modes as mutually exclusive", () => {
    const doc = fs.readFileSync(path.join(ROOT, "docs/SECRETARY-PWA.md"), "utf8");
    assert.match(doc, /GRIHA_SECRETARY_PWA/);
    assert.match(doc, /GRIHA_SECRETARY_DEV/);
    assert.match(doc, /взаимоисключающ/i);
    assert.match(doc, /ошибке старта/i);
  });

  it("F-09: technical specification does not show PWA and DEV enabled together", () => {
    const spec = fs.readFileSync(path.join(ROOT, "docs/TECHNICAL-SPECIFICATION-GRIHA.md"), "utf8");
    assert.match(spec, /GRIHA_SECRETARY_DEV/);
    assert.match(spec, /взаимоисключающие/);
    assert.equal(/GRIHA_SECRETARY_PWA=1[^\n]*GRIHA_SECRETARY_DEV=1/.test(spec), false);
  });

  it("F-09: env example documents legacy audit opt-in", () => {
    const example = fs.readFileSync(path.join(ROOT, "deploy/griha-ai.env.example"), "utf8");
    assert.match(example, /GRIHA_AUDIT_ALLOW_LEGACY=1/);
  });
});
