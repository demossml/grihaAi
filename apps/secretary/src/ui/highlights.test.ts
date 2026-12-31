import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHighlightRegistry, findMatches, highlightsSupported } from "./highlights.js";

describe("find in thread", () => {
  it("finds case-insensitive matches across parts", () => {
    const matches = findMatches(
      [
        { messageId: "m1", partIndex: 0, text: "Привет, мир! Мир прекрасен." },
        { messageId: "m2", partIndex: 1, text: "ничего" },
      ],
      "МИР",
    );
    assert.deepEqual(matches, [
      { messageId: "m1", partIndex: 0, start: 8, end: 11 },
      { messageId: "m1", partIndex: 0, start: 13, end: 16 },
    ]);
  });

  it("returns nothing for empty query", () => {
    assert.deepEqual(findMatches([{ messageId: "m1", partIndex: 0, text: "abc" }], "   "), []);
  });

  it("registry cycles through matches and survives no-API environment", () => {
    assert.equal(highlightsSupported(), false);
    const registry = createHighlightRegistry();
    const count = registry.set("griha-find", [{ messageId: "m1", partIndex: 0, start: 0, end: 2 }], { querySelector: () => null } as unknown as ParentNode);
    assert.equal(count, 0);
    assert.deepEqual(registry.next(), { messageId: "m1", partIndex: 0, start: 0, end: 2 });
    assert.deepEqual(registry.prev(), { messageId: "m1", partIndex: 0, start: 0, end: 2 });
    assert.deepEqual(registry.current(), { messageId: "m1", partIndex: 0, start: 0, end: 2 });
    registry.clear("griha-find");
  });
});
