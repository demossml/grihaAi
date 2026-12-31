import { test } from "node:test";
import assert from "node:assert/strict";
import { markdownLiteHtml } from "./markdown-lite.js";

test("markdown-lite: жирный, списки, таблица", () => {
  assert.match(markdownLiteHtml("**3 задачи** закрыты"), /<strong>3 задачи<\/strong>/);
  const ul = markdownLiteHtml("Что сделать:\n- раз\n- два");
  assert.match(ul, /<ul><li>раз<\/li><li>два<\/li><\/ul>/);
  const ol = markdownLiteHtml("1. первое\n2. второе");
  assert.match(ol, /<ol><li>первое<\/li><li>второе<\/li><\/ol>/);
  const table = markdownLiteHtml("| Задача | Статус |\n|---|---|\n| Макет | готово |\n| Бюджет | ждёт |");
  assert.match(table, /<table class="md-table"><thead><tr><th>Задача<\/th><th>Статус<\/th><\/tr><\/thead>/);
  assert.match(table, /<tbody><tr><td>Макет<\/td><td>готово<\/td><\/tr><tr><td>Бюджет<\/td><td>ждёт<\/td><\/tr><\/tbody>/);
});

test("markdown-lite: XSS и экранирование", () => {
  const html = markdownLiteHtml("<script>alert(1)</script> **<img onerror=x>**\n| <b>a</b> |\n|---|\n| <i>b</i> |");
  assert.doesNotMatch(html, /<script|<img|<b>|<i>/);
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /<strong>&lt;img onerror=x&gt;<\/strong>/);
  assert.match(markdownLiteHtml("| a |\n|---|"), /<table class="md-table"><thead><tr><th>a<\/th><\/tr><\/thead><tbody><\/tbody><\/table>/);
});
