import { test } from "node:test";
import assert from "node:assert/strict";
import { designGalleryScreenHtml } from "./design.js";

test("design gallery: все группы компонентов присутствуют", () => {
  const html = designGalleryScreenHtml();
  for (const needle of ["btn pri", "btn ink", "btn ghost", "pill ok", "pill err", "Обзор", "Пока пусто", "sk w60", "bcard c6", "Подтвердить действие?"]) {
    assert.ok(html.includes(needle), `missing ${needle}`);
  }
  assert.equal((html.match(/class="bcard c6"/g) ?? []).length, 4);
  assert.doesNotMatch(html, /<script|onclick=/);
  // AUD-13: у экрана есть h1, образцы помечены как неинтерактивные (disabled + data-demo)
  assert.match(html, /<h1 class="design-title">/);
  const buttons = html.match(/<button[^>]*>/g) ?? [];
  assert.ok(buttons.length >= 7, `кнопок-образцов мало: ${buttons.length}`);
  for (const button of buttons) assert.match(button, /disabled tabindex="-1" data-demo="1"/, `образец без пометки: ${button}`);
});
