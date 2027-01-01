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
});
