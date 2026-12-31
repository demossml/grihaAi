import { test } from "node:test";
import assert from "node:assert/strict";
import { ariaSort, nextSort, sortRows } from "./table.js";

const rows = [
  { name: "OpenAI", tokens: 100 },
  { name: "Anthropic", tokens: 30 },
  { name: "Local", tokens: null },
];

test("F10: nextSort переключает asc/desc и сбрасывает на новом ключе", () => {
  assert.deepEqual(nextSort(null, "name"), { key: "name", direction: "asc" });
  assert.deepEqual(nextSort({ key: "name", direction: "asc" }, "name"), { key: "name", direction: "desc" });
  assert.deepEqual(nextSort({ key: "name", direction: "desc" }, "tokens"), { key: "tokens", direction: "asc" });
  assert.equal(ariaSort({ key: "name", direction: "desc" }, "name"), "descending");
  assert.equal(ariaSort(null, "name"), "none");
});

test("F10: sortRows сортирует строки и числа, null — в конец", () => {
  assert.deepEqual(sortRows(rows, { key: "name", direction: "asc" }, (row, key) => row[key as "name"]).map((row) => row.name), ["Anthropic", "Local", "OpenAI"]);
  assert.deepEqual(sortRows(rows, { key: "tokens", direction: "asc" }, (row) => row.tokens).map((row) => row.name), ["Anthropic", "OpenAI", "Local"]);
  assert.deepEqual(sortRows(rows, { key: "tokens", direction: "desc" }, (row) => row.tokens).map((row) => row.name), ["OpenAI", "Anthropic", "Local"]);
});
