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
});
