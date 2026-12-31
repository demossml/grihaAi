import { test } from "node:test";
import assert from "node:assert/strict";
import { confirmDialogHtml } from "./confirm-dialog.js";

test("confirmDialogHtml: пустое состояние и разметка диалога", () => {
  assert.equal(confirmDialogHtml(null), "");
  const html = confirmDialogHtml({ title: "Удалить подписку?", text: "События останутся в календаре.", confirmLabel: "Удалить", action: "calendar-ics-delete-confirm", payload: { id: "c1", "bad key": "x" }, tone: "danger" });
  assert.match(html, /role="dialog" aria-modal="true"/);
  assert.match(html, /data-action="confirm-cancel"/);
  assert.match(html, /data-action="calendar-ics-delete-confirm" data-id="c1">Удалить/);
  assert.match(html, /btn pri danger/);
  assert.doesNotMatch(html, /bad key/);
  assert.doesNotMatch(html, /<script/);
});
