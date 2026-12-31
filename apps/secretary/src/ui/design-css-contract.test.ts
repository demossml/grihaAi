import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const cssPath = path.join(import.meta.dirname, "..", "styles", "design-2027.css");
const css = fs.readFileSync(cssPath, "utf8");

test("design-2027.css: нет сырых цветов вне токенов", () => {
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(css), false, "хекс-цвета запрещены — только var(--g-*)");
  assert.equal(/\brgba?\(/.test(css), false, "rgb()/rgba() запрещены");
});

test("design-2027.css: зарезервированные размеры медиа и карточек (W10.6)", () => {
  assert.match(css, /\.msg-media img\s*\{[^}]*aspect-ratio/);
  assert.match(css, /\.task-card\s*\{[^}]*min-height/);
});

test("design-2027.css: reduced-motion и нижний бар/док (W10.7)", () => {
  assert.match(css, /prefers-reduced-motion: reduce/);
  const reduceBlock = css.slice(css.indexOf("prefers-reduced-motion: reduce"));
  assert.match(reduceBlock, /transition-duration: 0\.01ms/);
  assert.match(css, /nav\.ph-nav \{ display: grid/);
  assert.match(css, /\.caldock-pop \{/);
});
