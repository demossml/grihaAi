import { test } from "node:test";
import assert from "node:assert/strict";
import { tabsHtml } from "./tabs.js";

test("tabsHtml: радио-группа, активный таб отмечен, панели экранируются через вызывающего", () => {
  const html = tabsHtml("run", [
    { id: "overview", label: "Обзор", html: "<div>узлы</div>" },
    { id: "activity", label: "Активность", html: "<div>использование</div>" },
    { id: "files", label: "Файлы", html: "<div>файлы</div>" },
  ], "files");
  assert.equal((html.match(/type="radio"/g) ?? []).length, 3);
  assert.equal((html.match(/role="tabpanel"/g) ?? []).length, 3);
  assert.match(html, /id="tab-run-files" data-tab="files" checked/);
  assert.match(html, /<label for="tab-run-files">Файлы<\/label>/);
  const fallback = tabsHtml("run", [{ id: "a;b", label: "A", html: "" }]);
  assert.match(fallback, /data-tabs="run"/);
});
