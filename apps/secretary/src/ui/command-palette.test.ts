import { test } from "node:test";
import assert from "node:assert/strict";

test("F6: movePaletteIndex — стрелки по кругу, Home/End, пустой список", async () => {
  const { movePaletteIndex } = await import("./command-palette.js");
  assert.equal(movePaletteIndex(0, "ArrowDown", 3), 1);
  assert.equal(movePaletteIndex(2, "ArrowDown", 3), 0);
  assert.equal(movePaletteIndex(0, "ArrowUp", 3), 2);
  assert.equal(movePaletteIndex(1, "Home", 3), 0);
  assert.equal(movePaletteIndex(1, "End", 3), 2);
  assert.equal(movePaletteIndex(-1, "ArrowDown", 3), 0);
  assert.equal(movePaletteIndex(-1, "ArrowUp", 3), 2);
  assert.equal(movePaletteIndex(0, "ArrowDown", 0), -1);
});

test("F6: paletteRowsHtml размечает активную строку для скринридера", async () => {
  const { paletteRowsHtml } = await import("./command-palette.js");
  const html = paletteRowsHtml([
    { id: "a", label: "Чат", group: "navigate", screen: "chat" },
    { id: "b", label: "Задачи", group: "navigate", screen: "calendar" },
  ], 1);
  assert.match(html, /id="palette-opt-1"[^>]*aria-selected="true"|aria-selected="true"[^>]*data-id="b"/);
  assert.match(html, /role="option"/);
  assert.match(html, /ui-palette-item active/);
});
