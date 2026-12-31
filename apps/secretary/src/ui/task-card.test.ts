import { test } from "node:test";
import assert from "node:assert/strict";
import { sanitizeTaskCard, taskCardMessageHtml } from "./task-card.js";

const valid = {
  type: "task_card", taskId: "t-1", title: "Заказать воду", status: "open",
  assigneeName: "Боря", dueDate: "2027-01-02",
  permission: { accept: true, decline: true, complete: false }, extra: "drop me",
};

test("task-card: валидный payload → карточка с кнопками", () => {
  const card = sanitizeTaskCard(valid);
  assert.ok(card);
  assert.equal((card as unknown as Record<string, unknown>).extra, undefined);
  const html = taskCardMessageHtml(valid);
  assert.match(html, /role="group" aria-label="Поручение t-1"/);
  assert.match(html, /data-action="task-accept" data-task-id="t-1"/);
  assert.match(html, /data-action="task-decline"/);
  assert.doesNotMatch(html, /task-complete/);
});

test("task-card: XSS в заголовке экранируется", () => {
  const html = taskCardMessageHtml({ ...valid, title: `<img src=x onerror="alert(1)">` });
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /&lt;img src=x onerror=/);
});

test("task-card: неизвестный type, пустой title, плохой id → пусто", () => {
  assert.equal(taskCardMessageHtml({ ...valid, type: "chart" }), "");
  assert.equal(taskCardMessageHtml({ ...valid, title: "  " }), "");
  assert.equal(taskCardMessageHtml({ ...valid, taskId: "t 1 <x>" }), "");
  assert.equal(taskCardMessageHtml(null), "");
  assert.equal(taskCardMessageHtml([valid]), "");
});

test("task-card: done → зачёркнутый заголовок и без кнопки complete", () => {
  const html = taskCardMessageHtml({ ...valid, status: "done", permission: { accept: false, decline: false, complete: true } });
  assert.match(html, /<s>Заказать воду<\/s>/);
  assert.doesNotMatch(html, /task-complete/);
});
