import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";

const srcDir = path.resolve(import.meta.dirname);
const repoRoot = path.resolve(srcDir, "..", "..", "..");
const css = fs.readFileSync(path.join(srcDir, "styles", "proto-2027.css"), "utf8");
const registry = JSON.parse(fs.readFileSync(path.join(repoRoot, "docs", "design", "prototype-registry.json"), "utf8"));
const htmlRaw = fs.readFileSync(path.join(repoRoot, "docs", "design", "griha-visual-concept-2027-breezy-v9.html"));
const html = htmlRaw.toString("utf8");
const style = /<style[^>]*>([\s\S]*?)<\/style>/.exec(html)?.[1] ?? "";

test("prototype v9: исходник совпадает с зафиксированным эталоном", () => {
  assert.equal(createHash("sha256").update(htmlRaw).digest("hex"), "abc1fc7e93f2f90c5defe6150e7d1d8d19e2b897d04423679737ed471e53b7a0");
  assert.equal(htmlRaw.length, 79_892);
  assert.equal(style.length, 39_217);
});

test("prototype v9: генератор детерминирован (--check)", () => {
  const res = spawnSync(process.execPath, [path.join(repoRoot, "scripts", "extract-prototype.mjs"), "--check"], { encoding: "utf8" });
  assert.equal(res.status, 0, res.stderr || res.stdout);
});

test("prototype v9: реестр v2 содержит токены, экраны, фрагменты, правила и иконки", () => {
  assert.equal(registry.schemaVersion, 2);
  assert.equal(registry.source.bytes, 79_892);
  assert.equal(registry.source.styleChars, 39_217);
  assert.equal(Object.keys(registry.tokens.light).length, 29);
  assert.equal(Object.keys(registry.tokens.dark).length, 24);
  assert.equal(registry.counts.media, 7);
  assert.equal(registry.counts.keyframes, 4);
  assert.ok(registry.rules.length > 300, `правил слишком мало: ${registry.rules.length}`);
  assert.ok(registry.screens.length >= 7);
  assert.ok(registry.fragments.length >= 8);
  assert.ok(registry.icons.length >= 20);
  assert.deepEqual(registry.keyframes, ["blink", "grow-progress", "sh", "tb"]);
  for (const screen of registry.screens) {
    assert.ok(screen.name && screen.classes.length > 0, `пустой экран ${screen.name}`);
  }
});

test("prototype v9: CSS эталона перенесён дословно по декларациям и заскоуплен", () => {
  assert.ok(css.includes("СГЕНЕРИРОВАНО scripts/extract-prototype.mjs"));
  assert.ok(!css.includes("!important"), "в сгенерированном CSS не должно быть !important");
  // Ни один селектор (вне @keyframes/at-rule) не остаётся без data-design="2027"
  const unscoped: string[] = [];
  for (const line of css.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("@") || trimmed.startsWith("*") || trimmed.startsWith("/*") || trimmed === "}") continue;
    const open = trimmed.indexOf("{");
    if (open === -1) continue;
    const head = trimmed.slice(0, open).trim();
    for (const sel of head.split(",")) {
      if (!sel.includes('[data-design="2027"]')) unscoped.push(sel.trim());
    }
  }
  assert.deepEqual(unscoped, [], `незаскоупленные селекторы: ${unscoped.slice(0, 8).join(" | ")}`);
  // Все keyframes имеют префикс p27-
  for (const name of registry.keyframes as string[]) {
    assert.ok(css.includes(`@keyframes p27-${name}`), `нет @keyframes p27-${name}`);
  }
  assert.equal((css.match(/@media /g) ?? []).length, 7, "должно быть 7 media-блоков");
  assert.ok(css.includes("@container composerwrap"), "потерян @container прототипа");
  assert.ok(css.includes("@starting-style"), "потерян @starting-style прототипа");
  // Ключевые селекторы и значения эталона
  for (const needle of [
    '.app.with-chats { grid-template-columns:220px 250px minmax(0,1fr) 300px; }',
    "html[data-design=\"2027\"], [data-design=\"2027\"] body",
    '.thread { flex:1; overflow:auto; padding:22px 24px 8px; }',
    '.msg .text p { margin:0 0 10px; max-width:62ch; text-wrap:pretty; }',
    '.composer { max-width:720px;',
    '.ph-nav { display:grid; grid-template-columns:repeat(4,1fr);',
  ]) {
    assert.ok(css.includes(needle), `нет правила эталона: ${needle}`);
  }
  // Ни одного глобального :root/html/body вне [data-design]
  assert.ok(!/(^|\n):root\s*\{/.test(css), "глобальный :root утёк в proto-2027.css");
  assert.ok(!/(^|\n)html\s*\{/.test(css), "глобальный html утёк в proto-2027.css");
});

test("prototype v9: все светлые и тёмные токены покрыты алиасами tokens.css", () => {
  const tokensCss = fs.readFileSync(path.join(srcDir, "styles", "tokens.css"), "utf8");
  for (const key of [...Object.keys(registry.tokens.light), ...Object.keys(registry.tokens.dark)]) {
    assert.ok(tokensCss.includes(`${key}:`), `нет алиаса ${key}`);
  }
  assert.equal(Object.keys(registry.tokens.light).filter((k) => !tokensCss.includes(`${k}:`)).length, 0);
});
