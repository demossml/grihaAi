import { test } from "node:test";
import assert from "node:assert/strict";
import { roomPanelHtml } from "./room-panel.js";

test("room-panel: участники, галки, задачи", () => {
  const html = roomPanelHtml({ members: [{ name: "Анна", role: "admin" }, { name: "борис" }], delivery: { sent: 2, delivered: 1, read: 1 }, tasks: [{ id: "t1", title: "Свести <b>бюджет</b>", status: "open", dueDate: "2026-12-31" }] });
  assert.match(html, /Участники/);
  assert.match(html, /<span class="rav">А<\/span>/);
  assert.match(html, /<span class="rav">Б<\/span>/);
  assert.match(html, /Прочитано<\/span><time>1<\/time>/);
  assert.match(html, /Свести &lt;b&gt;бюджет&lt;\/b&gt;/);
  assert.match(html, /открыто · 2026-12-31/);
});

test("room-panel: пустые состояния", () => {
  const html = roomPanelHtml({ members: [], tasks: [] });
  assert.match(html, /Участников пока нет/);
  assert.match(html, /Задач в комнате нет/);
  assert.match(html, /Отправляется<\/span><time>0<\/time>/);
});
