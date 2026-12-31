import { test } from "node:test";
import assert from "node:assert/strict";
import { designGalleryScreenHtml } from "./design.js";

test("design gallery: все группы компонентов присутствуют", () => {
  const html = designGalleryScreenHtml();
  for (const needle of ["btn pri", "btn ink", "btn ghost", "pill ok", "pill err", "Обзор", "Пока пусто", "skeleton", "data-tip", "confirm-dialog", "md-table"]) {
    assert.ok(html.includes(needle), `missing ${needle}`);
  }
  assert.doesNotMatch(html, /<script|onclick=/);
});
