import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const stylesDir = path.join(here, "..", "styles");
const tokens = fs.readFileSync(path.join(stylesDir, "tokens.css"), "utf8");
const design = fs.readFileSync(path.join(stylesDir, "design-2027.css"), "utf8");

test("design 2027: tokens define light and dark palettes", () => {
  assert.match(tokens, /:root\[data-design="2027"\]/);
  assert.match(tokens, /:root\[data-design="2027"\]\.dark/);
  for (const key of ["--g-bg", "--g-surface", "--g-ink", "--g-accent", "--g-ok", "--g-warn", "--g-err", "--g-hairline", "--g-bubble"]) {
    assert.ok(tokens.includes(key + ":"), `missing token ${key}`);
  }
  assert.match(tokens, /#6d5efc/);
  assert.match(tokens, /#a296ff/);
});

test("design 2027: component css uses only tokens for colors", () => {
  assert.doesNotMatch(design, /#[0-9a-fA-F]{3,8}\b/);
  assert.doesNotMatch(design, /rgb\(/);
  assert.match(design, /var\(--g-/);
});

test("design 2027: reduced motion disables transitions and smooth scroll", () => {
  assert.match(design, /prefers-reduced-motion: reduce/);
  assert.match(design, /scroll-behavior: auto !important/);
});
