import { test } from "node:test";
import assert from "node:assert/strict";
import { skeletonHtml, emptyStateHtml, errorStateHtml } from "./states.js";

test("F11: skeletonHtml — aria-busy и строки", () => {
  const html = skeletonHtml("list", 4);
  assert.match(html, /aria-busy="true"/);
  assert.equal((html.match(/class="skeleton/g) ?? []).length, 4);
});

test("F11: emptyStateHtml — заголовок, текст, CTA", () => {
  const html = emptyStateHtml({ title: "Пока пусто", text: "Добавьте первую задачу", actionLabel: "Создать", action: "tasks-new" });
  assert.match(html, /role="status"/);
  assert.match(html, /<h2 class="ui-empty-title">Пока пусто<\/h2>/);
  assert.match(html, /data-action="tasks-new"/);
  assert.doesNotMatch(html, /style="/);
});

test("F11: errorStateHtml — alert и retry", () => {
  const html = errorStateHtml({ text: "Сеть недоступна", retryAction: "retry-load" });
  assert.match(html, /role="alert"/);
  assert.match(html, /data-action="retry-load"/);
  assert.match(html, />Повторить</);
  assert.doesNotMatch(html, /style="/);
});
