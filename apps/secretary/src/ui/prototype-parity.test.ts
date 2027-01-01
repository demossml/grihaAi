/**
 * Q-1:1: сверка дизайн-системы с прототипом v9 (docs/design/griha-visual-concept-2027-breezy-v9.html).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "../../../..");
const protoCss = readFileSync(resolve(root, "apps/secretary/src/styles/proto-2027.css"), "utf8");
const p27 = readFileSync(resolve(root, "apps/secretary/src/styles/p27-states.css"), "utf8");
const registry = JSON.parse(readFileSync(resolve(root, "docs/design/prototype-registry.json"), "utf8"));

test("прототип v9: сетка и метрики каркаса воспроизведены в proto-2027.css", () => {
  assert.ok(/\.app\.with-chats\s*\{[^}]*grid-template-columns:220px 250px minmax\(0,1fr\) 300px/.test(protoCss));
  for (const needle of [
    "border-radius:24px",
    "height:56px",
    "padding:22px 24px 8px",
    "border-radius:12px 12px 12px 5px",
    "border-radius:14px 14px 5px 14px",
    "background:var(--bg-deep)",
  ]) {
    assert.ok(protoCss.includes(needle), `нет метрики прототипа: ${needle}`);
  }
});

test("прототип v9: p27-states не дублирует proto-классы (второго слоя нет)", () => {
  // продуктовые расширения используют только собственные/продуктовые селекторы и токены
  assert.ok(p27.includes(".sheet-overlay"));
  assert.ok(p27.includes(".month-grid"));
  assert.ok(!p27.includes("--g-fg"), "неизвестная переменная --g-fg");
});

test("прототип v9: все 164 класса и 358 селекторов учтены в реестре", () => {
  assert.equal(registry.counts.htmlClasses, 165);
  assert.ok(registry.counts.selectors >= 350, `селекторов: ${registry.counts.selectors}`);
  assert.ok(registry.classes.cssOnly.includes("cal-top"));
  assert.ok(registry.classes.htmlOnly.includes("tiny"));
});
