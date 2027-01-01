import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const here = import.meta.dirname;
const stylesDir = path.join(here, "..", "styles");
const tokens = fs.readFileSync(path.join(stylesDir, "tokens.css"), "utf8");
const p27 = fs.readFileSync(path.join(stylesDir, "p27-states.css"), "utf8");
const registry = JSON.parse(fs.readFileSync(path.resolve(here, "..", "..", "..", "..", "docs", "design", "prototype-registry.json"), "utf8"));

function parseVars(css: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of css.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
    const key = m[1] ?? "";
    const value = (m[2] ?? "").trim().replace(/\s+/g, "");
    if (key && !(key in out)) out[key] = value;
  }
  return out;
}
function block(css: string, re: RegExp): string {
  return re.exec(css)?.[1] ?? "";
}

test("design 2027: tokens define light and dark palettes", () => {
  assert.match(tokens, /:root\[data-design="2027"\]/);
  assert.match(tokens, /:root\[data-design="2027"\]\.dark/);
  for (const key of ["--g-bg", "--g-surface", "--g-ink", "--g-accent", "--g-ok", "--g-warn", "--g-err", "--g-hairline", "--g-bubble", "--g-bg-deep"]) {
    assert.ok(tokens.includes(key + ":"), `missing token ${key}`);
  }
  assert.match(tokens, /#6d5efc/);
  assert.match(tokens, /#a296ff/);
});

test("design 2027: токены совпадают с эталоном v9 (29 light / 24 dark)", () => {
  const lightProto = registry.tokens.light as Record<string, string>;
  const darkProto = registry.tokens.dark as Record<string, string>;
  const oursLight = parseVars(block(tokens, /:root\[data-design="2027"\]\s*\{([\s\S]*?)\}/));
  const oursDark = parseVars(block(tokens, /:root\[data-design="2027"\]\.dark\s*\{([\s\S]*?)\}/));
  assert.equal(Object.keys(lightProto).length, 29);
  assert.equal(Object.keys(darkProto).length, 24);
  const norm = (v: string | undefined): string => (v ?? "").replace(/\s+/g, "").replace(/,(?=[^)]*\))/g, ",");
  for (const [key, value] of Object.entries(lightProto)) {
    assert.equal(norm(oursLight[`--g-${key.slice(2)}`]), norm(value), `light ${key}`);
  }
  for (const [key, value] of Object.entries(darkProto)) {
    assert.equal(norm(oursDark[`--g-${key.slice(2)}`]), norm(value), `dark ${key}`);
  }
});

test("design 2027: component css uses only tokens for colors", () => {
  assert.doesNotMatch(p27, /#[0-9a-fA-F]{3,8}\b/);
  assert.doesNotMatch(p27, /rgb\(/);
  assert.match(p27, /var\(--g-/);
});

test("design 2027: reduced motion defined for product extensions and prototype", () => {
  assert.match(p27, /prefers-reduced-motion: reduce/);
  assert.match(p27, /animation-duration: 0\.01ms/);
});
