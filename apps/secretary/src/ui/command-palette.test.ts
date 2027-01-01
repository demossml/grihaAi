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
    { id: "b", label: "Задачи", group: "navigate", screen: "tasks" },
  ], 1);
  assert.match(html, /id="palette-opt-1"[^>]*aria-selected="true"|aria-selected="true"[^>]*data-id="b"/);
  assert.match(html, /role="option"/);
  assert.match(html, /ui-palette-item active/);
});

test("AUD-06: resolvePaletteSelection — активная строка важнее запроса, «Спросить Гришу» уступает совпадению", async () => {
  const { resolvePaletteSelection, filterPaletteCommands, navigationPaletteCommands } = await import("./command-palette.js");
  const commands = navigationPaletteCommands(() => true);
  const row = (query: string) => [{ id: "ai:ask", label: `Спросить Гришу: ${query}`, group: "ai" as const }, ...filterPaletteCommands(commands, query)];
  // Активная строка — навигация: запрос игнорируется.
  assert.deepEqual(resolvePaletteSelection(commands, row("задачи"), 1, "задачи"), { kind: "screen", screen: "tasks" });
  // «Комнаты» — особый случай (переключение вкладки).
  const rooms = row("комнаты");
  assert.deepEqual(resolvePaletteSelection(commands, rooms, 1, "комнаты"), { kind: "rooms" });
  // Активна строка ai:ask, но есть совпадение по запросу — уходим на него.
  assert.deepEqual(resolvePaletteSelection(commands, row("память"), 0, "память"), { kind: "screen", screen: "memory" });
  // Совпадений нет — запрос уходит в чат (none + непустой текст).
  assert.deepEqual(resolvePaletteSelection(commands, row("нечто"), 0, "нечто"), { kind: "none" });
  // Пустой запрос и активный ai:ask — ничего не делаем.
  assert.deepEqual(resolvePaletteSelection(commands, row(""), 0, "   "), { kind: "none" });
});
