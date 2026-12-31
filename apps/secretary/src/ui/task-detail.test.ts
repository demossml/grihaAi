import { test } from "node:test";
import assert from "node:assert/strict";
import { taskDetailHtml } from "./task-detail.js";

test("task-detail: табы и экранирование", () => {
  assert.equal(taskDetailHtml(null), "");
  const base = { id: "t1", title: "Свести <b>бюджет</b>", status: "open", tab: "overview" as const };
  const overview = taskDetailHtml({ ...base, details: "до пятницы", dueDate: "2026-12-31" });
  assert.match(overview, /role="dialog"/);
  assert.match(overview, /&lt;b&gt;бюджет&lt;\/b&gt;/);
  assert.match(overview, /aria-selected="true" class="active" data-action="task-detail-tab" data-tab="overview"/);
  assert.match(overview, /срок 2026-12-31/);
  const files = taskDetailHtml({ ...base, tab: "files" });
  assert.match(files, /Файлов пока нет/);
  const files1 = taskDetailHtml({ ...base, tab: "files", files: [{ name: "a.txt" }] });
  assert.match(files1, /<span>a\.txt<\/span>/);
  const activity = taskDetailHtml({ ...base, tab: "activity" });
  assert.match(activity, /Текущий статус/);
});
