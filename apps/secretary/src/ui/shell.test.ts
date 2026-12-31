import { test } from "node:test";
import assert from "node:assert/strict";
import { chatsColumnHtml, shellClasses } from "./shell.js";

test("shellClasses: design2027 добавляет ph-nav, выключенный — прежняя строка", () => {
  assert.equal(shellClasses({ design2027: true, threadMode: true }), "mini-shell app-shell thread-mode ph-nav app");
  assert.equal(shellClasses({ design2027: false, threadMode: true }), "mini-shell app-shell thread-mode");
  assert.equal(shellClasses({ design2027: true, threadMode: false }), "mini-shell app-shell ph-nav app");
  assert.equal(shellClasses({ design2027: false, threadMode: false }), "mini-shell app-shell");
});

test("chatsColumnHtml: пустая строка при выключенном флаге", () => {
  assert.equal(chatsColumnHtml("<div>чаты</div>", false), "");
  const html = chatsColumnHtml("<div>чаты</div>", true);
  assert.match(html, /<aside class="ph-chats chats" aria-label="Чаты"><div>чаты<\/div><\/aside>/);
});
