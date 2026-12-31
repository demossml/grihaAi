/**
 * Q-1:1: сверка дизайн-системы с прототипом v9 (docs/design/griha-visual-concept-2027-breezy-v9.html).
 * Токены и ключевые метрики каркаса должны совпадать с эталоном.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "../../../..");
const design = readFileSync(resolve(root, "docs/design/griha-visual-concept-2027-breezy-v9.html"), "utf8");
const tokens = readFileSync(resolve(root, "apps/secretary/src/styles/tokens.css"), "utf8");
const design2027 = readFileSync(resolve(root, "apps/secretary/src/styles/design-2027.css"), "utf8");

function parseVars(css: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of css.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
    const key = m[1] ?? "";
    const value = (m[2] ?? "").trim().replace(/\s+/g, " ");
    if (key && !(key in out)) out[key] = value;
  }
  return out;
}

function block(css: string, selectorRe: RegExp): string {
  return selectorRe.exec(css)?.[1] ?? "";
}

test("прототип v9: токены совпадают с tokens.css (светлая и тёмная темы)", () => {
  const style = /<style[^>]*>([\s\S]*?)<\/style>/.exec(design)?.[1] ?? "";
  const protoLight = parseVars(block(style, /:root\s*\{([\s\S]*?)\}/));
  const protoDark = parseVars(block(style, /html\[data-theme="dark"\]\s*\{([\s\S]*?)\}/));
  const oursLight = parseVars(block(tokens, /:root\[data-design="2027"\]\s*\{([\s\S]*?)\}/));
  const oursDark = parseVars(block(tokens, /:root\[data-design="2027"\]\.dark\s*\{([\s\S]*?)\}/));
  const skip = new Set(["--scrim"]);
  for (const theme of ["light", "dark"] as const) {
    const proto = theme === "light" ? protoLight : protoDark;
    const ours = theme === "light" ? oursLight : oursDark;
    const keys = Object.keys(proto).filter((k) => !skip.has(k));
    assert.ok(keys.length >= 20, `в прототипе мало токенов (${theme}): ${keys.length}`);
    for (const key of keys) {
      const mine = ours[`--g-${key.slice(2)}`];
      const norm = (v: string | undefined): string => (v ?? "").replace(/\s+/g, "").replace(/,(?=[^)]*\))/g, ",");
      assert.equal(norm(mine), norm(proto[key]), `${theme} ${key}: прототип ${proto[key]} ≠ продукт ${mine}`);
    }
  }
});

test("прототип v9: метрики каркаса воспроизведены в design-2027.css", () => {
  assert.ok(/\.app\.with-chats\s*\{[^}]*220px 250px minmax\(0,1fr\) 300px/.test(design), "эталон потерял сетку 220/250/1fr/300");
  for (const needle of [
    "grid-template-columns: 220px 250px minmax(0, 1fr) 300px",
    "border-radius: 24px",
    "height: 56px",
    "padding: 22px 24px 8px",
    "border-radius: 12px 12px 12px 5px",
    "border-radius: 14px 14px 5px 14px",
    "background: var(--g-bg-deep)",
  ]) {
    assert.ok(design2027.includes(needle), `нет метрики прототипа: ${needle}`);
  }
});
