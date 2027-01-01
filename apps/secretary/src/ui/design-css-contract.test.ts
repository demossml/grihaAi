import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const stylesDir = path.join(import.meta.dirname, "..", "styles");
const srcDir = path.join(import.meta.dirname, "..");
const p27 = fs.readFileSync(path.join(stylesDir, "p27-states.css"), "utf8");
const proto = fs.readFileSync(path.join(stylesDir, "proto-2027.css"), "utf8");
const tokens = fs.readFileSync(path.join(stylesDir, "tokens.css"), "utf8");
const styles2027 = fs.readFileSync(path.join(srcDir, "styles-2027.css"), "utf8");
const styles = fs.readFileSync(path.join(srcDir, "styles.css"), "utf8");

test("2027: один слой прототипа, второй слой design-2027.css удалён", () => {
  assert.equal(fs.existsSync(path.join(stylesDir, "design-2027.css")), false);
  assert.ok(!styles.includes("design-2027.css"), "styles.css не должен импортировать design-2027.css");
  assert.ok(!styles.includes("proto-2027.css"), "proto-2027.css подключается только в styles-2027.css");
  // Токены подключаются один раз в базовом слое; дублировать их в 2027-слое нельзя
  // (дубль раздувал styles.css и ломал бюджет размера — см. size-budget.mjs).
  assert.ok(styles.includes('@import "./styles/tokens.css"'), "tokens.css подключается в styles.css");
  assert.ok(!styles2027.includes('@import "./styles/tokens.css"'), "tokens.css не дублируется в styles-2027.css");
  assert.ok(styles2027.includes('@import "./styles/proto-2027.css"'));
  assert.ok(styles2027.includes('@import "./styles/p27-states.css"'));
});

test("2027: p27-states.css использует только токены (без hex/rgb) и [data-design]", () => {
  assert.doesNotMatch(p27, /#[0-9a-fA-F]{3,8}\b/, "hex-цвета запрещены — только токены");
  assert.doesNotMatch(p27, /\brgba?\(/, "rgb()/rgba() запрещены");
  assert.match(p27, /var\(--g-/);
  assert.ok(!p27.includes("!important"), "!important запрещён");
  // каждый селектор (кроме @-правил и ключей keyframes) содержит data-design="2027"
  const unscoped: string[] = [];
  for (const line of p27.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("@") || trimmed.startsWith("/*") || trimmed.startsWith("*") || trimmed.startsWith("}") || trimmed === ":root[data-design=\"2027\"] {") continue;
    const open = trimmed.indexOf("{");
    if (open === -1) continue;
    const head = trimmed.slice(0, open).trim();
    if (head.startsWith(":root")) continue;
    for (const sel of head.split(",")) {
      if (sel.includes("data-design")) continue;
      // вложенные селекторы внутри media/блока без data-design не допускаются
      unscoped.push(sel.trim());
    }
  }
  assert.deepEqual(unscoped, [], `селекторы p27-states без data-design: ${unscoped.slice(0, 8).join(" | ")}`);
});

test("2027: proto-2027.css не содержит !important и глобальных утечек", () => {
  assert.ok(!proto.includes("!important"));
  assert.ok(!/(^|\n):root\s*\{/.test(proto));
  assert.ok(!/(^|\n)body\s*\{/.test(proto));
});

test("2027: tokens.css содержит light/dark палитру и не содержит !important", () => {
  assert.match(tokens, /:root\[data-design="2027"\]/);
  assert.match(tokens, /:root\[data-design="2027"\]\.dark/);
  assert.ok(!tokens.includes("!important"));
  for (const key of ["--g-scrim", "--g-accent", "--g-ok", "--g-warn", "--g-err", "--g-hairline", "--g-bubble"]) {
    assert.ok(tokens.includes(`${key}:`), `нет токена ${key}`);
  }
});

test("2027: reduced-motion и современные приёмы присутствуют", () => {
  assert.match(proto, /prefers-reduced-motion: reduce/);
  assert.match(p27, /prefers-reduced-motion: reduce/);
  assert.match(proto, /@container|@starting-style|@supports/);
  assert.match(proto, /field-sizing:content/);
  assert.match(proto, /@starting-style/);
});

test("2027: мобильный каркас для iOS standalone — высота от --app-height, safe-area, скролл только в ленте", () => {
  assert.match(p27, /height: var\(--app-height, 100dvh\)/, "высота каркаса берётся из visualViewport-переменной");
  assert.match(p27, /padding-top: env\(safe-area-inset-top/, "шапка не уходит под статус-бар в standalone PWA");
  assert.match(p27, /overscroll-behavior: contain/, "лента не тянет за собой документ");
  assert.match(p27, /-webkit-overflow-scrolling: touch/, "инерционный скролл ленты в iOS");
  assert.match(p27, /:root\[data-design="2027"\] \.scroll-bottom-btn/, "кнопка «вниз» позиционируется над доком");
});
