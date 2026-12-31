#!/usr/bin/env node
/**
 * Извлекает из эталона v9 (docs/design/griha-visual-concept-2027-breezy-v9.html):
 *  - CSS прототипа, обёрнутый в [data-design="2027"] -> apps/secretary/src/styles/proto-2027.css
 *  - реестр (токены, классы, селекторы, подписи) -> docs/design/prototype-registry.json
 * Запуск: node scripts/extract-prototype.mjs
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = resolve(root, "docs/design/griha-visual-concept-2027-breezy-v9.html");
const OUT_CSS = resolve(root, "apps/secretary/src/styles/proto-2027.css");
const OUT_JSON = resolve(root, "docs/design/prototype-registry.json");

const html = readFileSync(SRC, "utf8");
const style = /<style[^>]*>([\s\S]*?)<\/style>/.exec(html)?.[1] ?? "";
if (!style) throw new Error("В эталоне не найден <style>");

/* ---------- 1. Реестр ---------- */
const tokens = {};
for (const m of style.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
  if (!(m[1] in tokens)) tokens[m[1]] = m[2].trim();
}
const markup = html.replace(/<style[\s\S]*?<\/style>/g, "").replace(/<script[\s\S]*?<\/script>/g, "");
const classSet = new Set();
for (const m of markup.matchAll(/class="([^"]+)"/g)) for (const c of m[1].split(/\s+/)) if (c) classSet.add(c);
const texts = new Set();
for (const m of markup.matchAll(/>([^<>]{2,120})</g)) {
  const t = m[1].replace(/\s+/g, " ").trim();
  if (t && !/^[\s&;:.,!?—–-]+$/.test(t)) texts.add(t);
}
const selectors = new Set();
for (const m of style.matchAll(/(^|\})\s*([^{}@]+)\{/g)) {
  for (const sel of m[2].split(",")) {
    const s = sel.trim().replace(/\/\*[\s\S]*?\*\//g, "").trim();
    if (s && !s.startsWith("@")) selectors.add(s);
  }
}
writeFileSync(OUT_JSON, JSON.stringify({
  source: "docs/design/griha-visual-concept-2027-breezy-v9.html",
  bytes: html.length,
  tokens,
  classes: [...classSet].sort(),
  selectors: [...selectors].sort(),
  texts: [...texts].sort(),
}, null, 2));

/* ---------- 2. CSS ---------- */
const KEYFRAMES = new Set([...style.matchAll(/@keyframes\s+([\w-]+)/g)].map((m) => m[1]));

function scopeSelector(sel) {
  const s = sel.trim();
  if (!s) return s;
  if (/^(html|:root)\b/.test(s)) return s.replace(/^html\b/, ":root").replace(/:root\s+body\b/g, ":root[data-design=\"2027\"] body");
  if (/^body\b/.test(s)) return `:root[data-design="2027"] body${s.slice(4)}`;
  if (s.startsWith("[data-design=\"2027\"]")) return s;
  return `[data-design="2027"] ${s}`;
}

function transformBlock(css, topLevel = true) {
  let out = "";
  let i = 0;
  while (i < css.length) {
    // ищем начало блока
    const open = css.indexOf("{", i);
    if (open === -1) { out += css.slice(i); break; }
    const preludeRaw = css.slice(i, open);
    const prelude = preludeRaw.trim();
    // найти закрывающую скобку с учётом вложенности
    let depth = 1, j = open + 1;
    while (j < css.length && depth > 0) {
      if (css[j] === "{") depth += 1;
      else if (css[j] === "}") depth -= 1;
      j += 1;
    }
    const inner = css.slice(open + 1, j - 1);
    const tail = preludeRaw.slice(prelude.lastIndexOf("}") + 1);
    const lead = preludeRaw.slice(0, preludeRaw.length - tail.length);
    if (prelude.startsWith("@media") || prelude.startsWith("@supports")) {
      out += `${lead}${prelude} {${transformBlock(inner, false)}}`;
    } else if (prelude.startsWith("@keyframes")) {
      const name = prelude.replace(/@keyframes\s+/, "").trim();
      out += `${lead}@keyframes p27-${name} {${inner}}`;
    } else if (prelude.startsWith("@")) {
      out += `${lead}${prelude} {${inner}}`;
    } else {
      // обычное правило: селекторы
      const selectorsList = prelude.split(",").map((s) => scopeSelector(s.replace(/\/\*[\s\S]*?\*\//g, "").trim())).filter(Boolean);
      let decls = inner
        .replace(new RegExp(`animation(?:-name)?\\s*:\\s*([\\w-]+)`, "g"), (m, n) => (KEYFRAMES.has(n) ? m.replace(n, `p27-${n}`) : m));
      out += `${lead}${selectorsList.join(", ")} {${decls}}`;
    }
    i = j;
  }
  return out;
}

// Токены и тёмная тема переносятся в tokens.css — здесь только правила.
let css = style;
css = css.replace(/:root\s*\{[^{}]*--bg:[\s\S]*?\}/, "");
css = css.replace(/html\[data-theme="dark"\]\s*\{[\s\S]*?\}/, "");
css = css.replace(/@media\s*\(prefers-color-scheme[^)]*\)\s*\{/g, "@media (prefers-color-scheme: light) {");
const scoped = transformBlock(css);

const header = `/*
 * СГЕНЕРИРОВАНО scripts/extract-prototype.mjs из docs/design/griha-visual-concept-2027-breezy-v9.html.
 * Не редактировать вручную: проверяется тестом prototype-css.test.ts.
 */
`;
writeFileSync(OUT_CSS, header + scoped.trim() + "\n");
console.log(`registry: ${Object.keys(tokens).length} tokens, ${classSet.size} classes, ${selectors.size} selectors, ${texts.size} texts`);
console.log(`css: ${(header + scoped).length} bytes -> apps/secretary/src/styles/proto-2027.css`);
