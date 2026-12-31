import { test } from "node:test";
import assert from "node:assert/strict";
import { planThreadDiffKeys } from "./thread-diff.js";

test("thread-diff: новое сообщение в конец → один insert", () => {
  const ops = planThreadDiffKeys({ prevKeys: ["a", "b"], nextKeys: ["a", "b", "c"] });
  assert.deepEqual(ops, [{ type: "insert", key: "c", beforeKey: null }]);
});

test("thread-diff: изменённый текст → replace без move", () => {
  const ops = planThreadDiffKeys({ prevKeys: ["a", "b"], nextKeys: ["a", "b"], changedKeys: ["a"] });
  assert.deepEqual(ops, [{ type: "replace", key: "a" }]);
});

test("thread-diff: перестановка → move только для сдвинутого", () => {
  const ops = planThreadDiffKeys({ prevKeys: ["a", "b", "c"], nextKeys: ["b", "a", "c"] });
  assert.ok(ops.some((op) => op.type === "move" && op.key === "b"));
  assert.equal(ops.some((op) => op.type === "insert" || op.type === "remove"), false);
});

test("thread-diff: удаление из середины → remove", () => {
  const ops = planThreadDiffKeys({ prevKeys: ["a", "b", "c"], nextKeys: ["a", "c"] });
  assert.deepEqual(ops, [{ type: "remove", key: "b" }]);
});

test("thread-diff: без изменений → пусто; стриминг меняет только хвост", () => {
  assert.deepEqual(planThreadDiffKeys({ prevKeys: ["a", "b"], nextKeys: ["a", "b"] }), []);
  const ops = planThreadDiffKeys({ prevKeys: ["a", "b"], nextKeys: ["a", "b"], changedKeys: ["b"] });
  assert.deepEqual(ops, [{ type: "replace", key: "b" }]);
});
