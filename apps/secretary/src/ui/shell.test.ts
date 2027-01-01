import { test } from "node:test";
import assert from "node:assert/strict";
import { chatsColumnHtml, shellClasses } from "./shell.js";

test("shellClasses: design2027 использует .app/.app.with-chats, выключенный — прежняя строка", () => {
  assert.equal(shellClasses({ design2027: true, threadMode: true }), "app app-shell");
  assert.equal(shellClasses({ design2027: true, threadMode: true, withChats: true }), "app app-shell with-chats");
  assert.equal(shellClasses({ design2027: true, threadMode: false }), "app app-shell");
  assert.equal(shellClasses({ design2027: false, threadMode: true }), "mini-shell app-shell thread-mode");
  assert.equal(shellClasses({ design2027: false, threadMode: false }), "mini-shell app-shell");
});

test("chatsColumnHtml: пустая строка при выключенном флаге", () => {
  assert.equal(chatsColumnHtml("<div>чаты</div>", false), "");
  const html = chatsColumnHtml("<div>чаты</div>", true);
  assert.match(html, /<aside class="chats" aria-label="Чаты"><div>чаты<\/div><\/aside>/);
});
