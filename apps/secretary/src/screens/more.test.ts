import assert from "node:assert/strict";
import test from "node:test";
import { moreScreenHtml } from "./more.js";

const owner = moreScreenHtml({ canUse: () => true, isOwner: true, isAdmin: true });

test("AUD-03/15: плитки «Ещё» содержат artifacts, rooms, search", () => {
  for (const screen of ["artifacts", "rooms", "search"]) {
    assert.match(owner, new RegExp(`data-action="go-screen" data-screen="${screen}"`), `нет плитки ${screen}`);
  }
});

test("AUD-12: иконки плиток — непустые SVG из icon(), без Unicode-глифов", () => {
  const icons = owner.match(/<span class="ic" aria-hidden="true">[\s\S]*?<\/span>/g) ?? [];
  assert.ok(icons.length >= 15, `ожидались плитки «Ещё», найдено ${icons.length}`);
  for (const ic of icons) assert.match(ic, /^<span class="ic" aria-hidden="true"><svg [^>]*><(path|circle|rect)\b/, `плитка без SVG-иконки: ${ic.slice(0, 90)}`);
  assert.doesNotMatch(owner, /<span class="ic" aria-hidden="true">[^<]/);
});
