#!/usr/bin/env node
/**
 * Извлекает эталон v9 (docs/design/griha-visual-concept-2027-breezy-v9.html):
 *  - CSS прототипа, обёрнутый в [data-design="2027"] -> apps/secretary/src/styles/proto-2027.css
 *  - реестр v2 (токены, классы, селекторы, правила, экраны, фрагменты, иконки)
 *    -> docs/design/prototype-registry.json
 *
 * Режимы:
 *   node scripts/extract-prototype.mjs            перегенерировать файлы
 *   node scripts/extract-prototype.mjs --check    сравнить с диском (exit 1 при расхождении)
 *   node scripts/extract-prototype.mjs --json     напечатать реестр в stdout
 *
 * Детерминирован: никаких случайных/временных значений, порядок стабилен.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SRC_REL = "docs/design/griha-visual-concept-2027-breezy-v9.html";
const SRC = resolve(root, SRC_REL);
const OUT_CSS = resolve(root, "apps/secretary/src/styles/proto-2027.css");
const OUT_JSON = resolve(root, "docs/design/prototype-registry.json");

const MODE_CHECK = process.argv.includes("--check");
const MODE_JSON = process.argv.includes("--json");

/* ============================================================
 * 0. Исходник
 * ============================================================ */
const rawHtml = readFileSync(SRC);
const html = rawHtml.toString("utf8");
const styleMatch = /<style[^>]*>([\s\S]*?)<\/style>/.exec(html);
const style = styleMatch?.[1] ?? "";
if (!style) throw new Error("В эталоне не найден <style>");
const markup = html.replace(/<style[\s\S]*?<\/style>/g, "").replace(/<script[\s\S]*?<\/script>/g, "");
const bodyStart = html.indexOf("</head>");
const bodyHtml = bodyStart >= 0 ? html.slice(bodyStart) : markup;

/* ============================================================
 * 1. Токены
 * ============================================================ */
function parseDecls(block) {
  const out = [];
  const re = /(--[\w-]+)\s*:\s*([^;]+);/g;
  let m;
  while ((m = re.exec(block))) out.push([m[1], m[2].trim()]);
  return out;
}
function tokenBlock(selectorPattern) {
  const m = new RegExp(selectorPattern + "\\s*\\{([\\s\\S]*?)\\}").exec(style);
  return m ? parseDecls(m[1]) : [];
}
const lightTokens = Object.fromEntries(tokenBlock(":root"));
const darkTokens = Object.fromEntries(tokenBlock('html\\[data-theme="dark"\\]'));
if (!Object.keys(lightTokens).length) throw new Error("Не найдены light-токены :root");
if (!Object.keys(darkTokens).length) throw new Error("Не найдены dark-токены html[data-theme=dark]");

/* ============================================================
 * 2. Парсер CSS (собственный, без зависимостей)
 * ============================================================ */
function stripComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}
function findBlockEnd(css, openIdx) {
  let depth = 1;
  let i = openIdx + 1;
  let quote = null;
  while (i < css.length && depth > 0) {
    const ch = css[i];
    if (quote) {
      if (ch === "\\") { i += 2; continue; }
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
    }
    i += 1;
  }
  return i - 1;
}
function splitTopLevelCommas(text) {
  const out = [];
  let depth = 0;
  let quote = null;
  let cur = "";
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      cur += ch;
      if (ch === "\\") { cur += text[++i] ?? ""; continue; }
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
    } else if (ch === "(" || ch === "[") {
      depth += 1;
      cur += ch;
    } else if (ch === ")" || ch === "]") {
      depth -= 1;
      cur += ch;
    } else if (ch === "," && depth === 0) {
      out.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/** Разбирает CSS в плоский список узлов: rule | atrule(children) | keyframes. */
function parseCss(css) {
  const nodes = [];
  let i = 0;
  while (i < css.length) {
    // пропуск пробелов/точек с запятой
    while (i < css.length && /\s/.test(css[i])) i += 1;
    if (i >= css.length) break;
    const open = css.indexOf("{", i);
    if (open === -1) break;
    const preludeRaw = css.slice(i, open);
    const prelude = preludeRaw.trim();
    const close = findBlockEnd(css, open);
    const inner = css.slice(open + 1, close);
    const line = style.slice(0, style.indexOf(css.slice(i, i + Math.min(20, css.length - i)))).split("\n").length;
    if (prelude.startsWith("@keyframes")) {
      const name = prelude.replace(/@keyframes\s+/, "").trim();
      nodes.push({ kind: "keyframes", name, inner, line });
    } else if (prelude.startsWith("@")) {
      const at = prelude.replace(/\s+/g, " ").trim();
      if (at.startsWith("@media") || at.startsWith("@supports") || at.startsWith("@container") || at.startsWith("@starting-style") || at.startsWith("@layer")) {
        nodes.push({ kind: "atrule", prelude: at, children: parseCss(inner), line });
      } else {
        nodes.push({ kind: "raw-atrule", prelude: at, inner, line });
      }
    } else {
      nodes.push({ kind: "rule", selector: prelude, inner, line });
    }
    i = close + 1;
  }
  return nodes;
}

/* ============================================================
 * 3. Скоупинг и генерация CSS
 * ============================================================ */
const KEYFRAME_NAMES = new Set([...style.matchAll(/@keyframes\s+([\w-]+)/g)].map((m) => m[1]));
const PREFIX = "p27-";

function scopeSelector(sel) {
  const s = sel.trim();
  if (!s) return s;
  if (s.includes('[data-design="2027"]')) return s;
  if (s === "*") return `[data-design="2027"] *`;
  if (s === "html") return `html[data-design="2027"]`;
  if (s === "body") return `[data-design="2027"] body`;
  if (/^html\b/.test(s)) return s.replace(/^html\b/, `html[data-design="2027"]`);
  if (/^body\b/.test(s)) return `[data-design="2027"] ${s}`;
  if (/^:root\b/.test(s)) {
    // :root в правилах (кроме токенов) маппим на html с атрибутом
    return s.replace(/^:root\b/, `:root[data-design="2027"]`);
  }
  return `[data-design="2027"] ${s}`;
}

function renameKeyframesInDecls(inner) {
  return inner.replace(/(animation(?:-name)?\s*:\s*)([^;]+)/g, (_m, head, value) => {
    let next = value;
    for (const name of KEYFRAME_NAMES) {
      next = next.replace(new RegExp(`(?<![\\w-])${name}(?![\\w-])`, "g"), `${PREFIX}${name}`);
    }
    return head + next;
  });
}

function formatDecls(inner) {
  const decls = inner
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean);
  return decls.join("; ");
}

function serializeNodes(nodes, indent = "") {
  const lines = [];
  for (const node of nodes) {
    if (node.kind === "keyframes") {
      lines.push(`${indent}@keyframes ${PREFIX}${node.name} { ${node.inner.replace(/\s+/g, " ").trim()} }`);
    } else if (node.kind === "raw-atrule") {
      lines.push(`${indent}${node.prelude} { ${node.inner.replace(/\s+/g, " ").trim()} }`);
    } else if (node.kind === "atrule") {
      lines.push(`${indent}${node.prelude} {`);
      lines.push(...serializeNodes(node.children, indent + "  "));
      lines.push(`${indent}}`);
    } else if (node.kind === "rule") {
      const cleanSelector = node.selector.replace(/\s+/g, " ").trim();
      const selectors = splitTopLevelCommas(cleanSelector).map(scopeSelector).filter(Boolean);
      if (!selectors.length) continue;
      const decls = renameKeyframesInDecls(node.inner);
      const formatted = formatDecls(decls);
      if (!formatted) continue;
      lines.push(`${indent}${selectors.join(", ")} { ${formatted}; }`);
    }
  }
  return lines;
}

/* Вырезаем блоки токенов из style до парсинга: :root{...} и html[data-theme="dark"]{...}. */
let cssWithoutTokens = stripComments(style);
cssWithoutTokens = cssWithoutTokens.replace(/:root\s*\{[\s\S]*?\}/, "");
cssWithoutTokens = cssWithoutTokens.replace(/html\[data-theme="dark"\]\s*\{[\s\S]*?\}/, "");
// prefers-color-scheme в эталоне не используется, но на всякий случай не даём ему влиять на тему продукта
cssWithoutTokens = cssWithoutTokens.replace(/@media\s*\(prefers-color-scheme:[^)]*\)\s*\{/g, "@media (prefers-color-scheme: light) {");

const parsedNodes = parseCss(cssWithoutTokens);
const cssLines = serializeNodes(parsedNodes);
const HEADER = `/*
 * СГЕНЕРИРОВАНО scripts/extract-prototype.mjs из docs/design/griha-visual-concept-2027-breezy-v9.html.
 * Не редактировать вручную: проверяется тестом prototype-parity.test.ts (node scripts/extract-prototype.mjs --check).
 */
`;
const outputCss = `${HEADER}${cssLines.join("\n")}\n`;

/* Проверка: ни один итоговый селектор не должен остаться без data-design (строки @keyframes/@media пропускаем). */
const unscoped = [];
for (const line of cssLines) {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith("@") || trimmed === "}") continue;
  const selectorPart = trimmed.slice(0, trimmed.indexOf("{")).trim();
  for (const sel of splitTopLevelCommas(selectorPart)) {
    if (sel && !sel.startsWith("@") && !sel.includes('[data-design="2027"]')) unscoped.push(sel);
  }
}
if (unscoped.length) {
  console.error("Не удалось заскоупить селекторы:", unscoped.slice(0, 10));
  process.exit(1);
}

/* ============================================================
 * 4. Реестр v2
 * ============================================================ */
function collectCssRules(nodes, atRule = null, out = []) {
  for (const node of nodes) {
    if (node.kind === "rule") {
      const decls = node.inner
        .split(";")
        .map((part) => part.trim())
        .filter(Boolean)
        .map((part) => {
          const idx = part.indexOf(":");
          if (idx === -1) return [part, ""];
          return [part.slice(0, idx).trim(), part.slice(idx + 1).trim()];
        });
      out.push({ atRule, selector: node.selector.replace(/\s+/g, " ").trim(), declarations: decls, line: node.line });
    } else if (node.kind === "atrule") {
      collectCssRules(node.children, node.prelude.replace(/\s*\{?$/, "").trim(), out);
    }
  }
  return out;
}
const rules = collectCssRules(parsedNodes);

const htmlClassesSet = new Set();
for (const m of markup.matchAll(/class="([^"]+)"/g)) for (const c of m[1].split(/\s+/)) if (c) htmlClassesSet.add(c);
const cssClassesSet = new Set();
for (const m of style.matchAll(/\.([a-zA-Z][\w-]*)/g)) cssClassesSet.add(m[1]);
const htmlClasses = [...htmlClassesSet].sort();
const cssClasses = [...cssClassesSet].sort();

const selectorsSet = new Set();
for (const rule of rules) {
  for (const sel of splitTopLevelCommas(rule.selector)) {
    if (sel && !sel.startsWith("@")) selectorsSet.add(sel.replace(/\s+/g, " ").trim());
  }
}
const selectors = [...selectorsSet].sort();

/* Экраны: диапазоны строк в разметке без <style>/<script> (body). */
const markupLines = markup.split("\n");
function findLine(re) {
  return markupLines.findIndex((line) => re.test(line)) + 1;
}
function lineRange(startRe, endRe) {
  const s = findLine(startRe);
  if (s <= 0) return [0, 0];
  const e = markupLines.findIndex((line, idx) => idx + 1 > s && endRe.test(line));
  return [s, e > 0 ? e + 1 : markupLines.length];
}
const screensDef = [
  { name: "desktop-thread", start: /<div class="app with-chats">/, end: /^<div class="caption">Комнаты/ },
  { name: "desktop-room", start: /<div class="caption">Комнаты/, end: /^<div class="caption">Календарь/ },
  { name: "desktop-calendar", start: /<div class="caption">Календарь/, end: /^<div class="caption">Компоненты/ },
  { name: "gallery", start: /<div class="caption">Компоненты/, end: /^<div class="caption">Мобайл/ },
  { name: "mobile-rooms", start: /<div class="caption">Мобайл/, end: /^<div class="caption">Мобайл · тред/ },
  { name: "mobile-thread", start: /<div class="caption">Мобайл · тред/, end: /^<div class="caption">Мобайл · календарь/ },
  { name: "mobile-calendar", start: /<div class="caption">Мобайл · календарь/, end: /<\/div>\s*<\/div>\s*$/ },
];
const screens = screensDef.map(({ name, start, end }) => {
  const [from, to] = lineRange(start, end);
  const slice = markupLines.slice(Math.max(0, from - 1), to > 0 ? to : undefined).join("\n");
  const classes = [...new Set([...slice.matchAll(/class="([^"]+)"/g)].flatMap((m) => m[1].split(/\s+/)))].sort();
  const dataActions = [...new Set([...slice.matchAll(/data-action="([^"]+)"/g)].map((m) => m[1]))].sort();
  return { name, lineRange: [from, to], rootSelector: classes.includes("app") ? (classes.includes("with-chats") ? ".app.with-chats" : ".app") : ".scr", classes, dataActions };
});

/* Фрагменты: характерные куски разметки. */
function extractFragment(name, startRe, endRe) {
  const [from, to] = lineRange(startRe, endRe);
  const template = markupLines.slice(Math.max(0, from - 1), to > 0 ? to : undefined).join("\n").trim();
  const classes = [...new Set([...template.matchAll(/class="([^"]+)"/g)].flatMap((m) => m[1].split(/\s+/)))].sort();
  return { name, lineRange: [from, to], template, classes };
}
const fragments = [
  extractFragment("thread-message", /<div class="msg">/, /<div class="usermsg">/),
  extractFragment("thread-composer", /<div class="composer-wrap">/, /<\/section>/),
  extractFragment("room-message", /<div class="rm">/, /<div class="rm own">/),
  extractFragment("room-task-card", /<div class="gcard">/, /<div class="sysline">/),
  extractFragment("calendar-event", /<div class="ev meeting">/, /<\/div>\s*<\/div>\s*<\/section>/),
  extractFragment("calendar-sources", /<div class="src">/, /<\/aside>/),
  extractFragment("mobile-chat-row", /<a class="ph-chat" href="#">/, /<nav class="ph-nav">/),
  extractFragment("mobile-nav", /<nav class="ph-nav">/, /<\/nav>/),
];

/* Иконки: уникальные svg из разметки. */
const iconsRaw = [...markup.matchAll(/<svg([^>]*)>([\s\S]*?)<\/svg>/g)].map((m) => {
  const attrs = m[1];
  const viewBox = /viewBox="([^"]+)"/.exec(attrs)?.[1] ?? "0 0 24 24";
  const inner = m[2].replace(/\s+/g, " ").trim();
  const paths = [...inner.matchAll(/<(path|circle|rect|line|polyline|polygon)\b[^>]*\/?>/g)].map((x) => x[0]);
  return { viewBox, inner, paths };
});
const iconSeen = new Set();
const icons = [];
for (const icon of iconsRaw) {
  if (iconSeen.has(icon.inner)) continue;
  iconSeen.add(icon.inner);
  icons.push(icon);
}

const texts = new Set();
for (const m of markup.matchAll(/>([^<>]{2,160})</g)) {
  const t = m[1].replace(/\s+/g, " ").trim();
  if (t && !/^[\s&;:.,!?—–-]+$/.test(t)) texts.add(t);
}

const registry = {
  schemaVersion: 2,
  source: {
    file: SRC_REL,
    sha256: createHash("sha256").update(rawHtml).digest("hex"),
    bytes: rawHtml.length,
    styleChars: style.length,
  },
  tokens: { light: lightTokens, dark: darkTokens },
  counts: {
    htmlClasses: htmlClasses.length,
    cssClasses: cssClasses.length,
    selectors: selectors.length,
    media: [...style.matchAll(/@media\b/g)].length,
    keyframes: KEYFRAME_NAMES.size,
    rules: rules.length,
  },
  classes: { html: htmlClasses, css: cssClasses, cssOnly: cssClasses.filter((c) => !htmlClassesSet.has(c)), htmlOnly: htmlClasses.filter((c) => !cssClassesSet.has(c)) },
  selectors,
  keyframes: [...KEYFRAME_NAMES].sort(),
  mediaQueries: [...new Set([...style.matchAll(/@media[^{]+/g)].map((m) => m[0].replace(/\s+/g, " ").trim()))],
  rules,
  screens,
  fragments,
  icons,
  texts: [...texts].sort(),
};

const jsonText = `${JSON.stringify(registry, null, 2)}\n`;

if (MODE_JSON) {
  process.stdout.write(jsonText);
  process.exit(0);
}

if (MODE_CHECK) {
  let failed = false;
  const diskCss = (() => { try { return readFileSync(OUT_CSS, "utf8"); } catch { return null; } })();
  const diskJson = (() => { try { return readFileSync(OUT_JSON, "utf8"); } catch { return null; } })();
  if (diskCss !== outputCss) {
    console.error("proto-2027.css рассинхронизирован с эталоном — запусти node scripts/extract-prototype.mjs");
    failed = true;
  }
  if (diskJson !== jsonText) {
    console.error("prototype-registry.json рассинхронизирован с эталоном — запусти node scripts/extract-prototype.mjs");
    failed = true;
  }
  if (failed) process.exit(1);
  console.log("OK: proto-2027.css и prototype-registry.json соответствуют эталону");
  process.exit(0);
}

writeFileSync(OUT_CSS, outputCss);
writeFileSync(OUT_JSON, jsonText);
console.log(`registry v2: ${Object.keys(lightTokens).length} light / ${Object.keys(darkTokens).length} dark tokens, ${htmlClasses.length} html classes, ${cssClasses.length} css classes, ${selectors.length} selectors, ${rules.length} rules, ${screens.length} screens, ${fragments.length} fragments, ${icons.length} icons`);
console.log(`css: ${Buffer.byteLength(outputCss, "utf8")} bytes -> apps/secretary/src/styles/proto-2027.css`);
