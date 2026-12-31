import { test } from "node:test";
import assert from "node:assert/strict";
import { needsShellRender, shellKey, type ThreadShellInput } from "./thread-shell.js";

const base: ThreadShellInput = {
  screen: "chat", conversationId: "c1", activeRoomId: null, theme: "light",
  roomPanel: null, imagePreviewId: null, pdfPreviewId: null, toastId: null, booting: false,
};

test("shellKey: меняется при смене диалога/комнаты/экрана/темы", () => {
  const key = shellKey(base);
  assert.notEqual(shellKey({ ...base, conversationId: "c2" }), key);
  assert.notEqual(shellKey({ ...base, activeRoomId: "r1" }), key);
  assert.notEqual(shellKey({ ...base, screen: "rooms" }), key);
  assert.notEqual(shellKey({ ...base, theme: "dark" }), key);
  assert.notEqual(shellKey({ ...base, roomPanel: "members" }), key);
  assert.notEqual(shellKey({ ...base, imagePreviewId: "a1" }), key);
  assert.notEqual(shellKey({ ...base, pdfPreviewId: "p1" }), key);
  assert.notEqual(shellKey({ ...base, toastId: "t1" }), key);
  assert.notEqual(shellKey({ ...base, booting: true }), key);
});

test("shellKey: стабилен при одинаковых полях и needsShellRender", () => {
  assert.equal(shellKey(base), shellKey({ ...base }));
  assert.equal(needsShellRender(shellKey(base), shellKey({ ...base })), false);
  assert.equal(needsShellRender(null, shellKey(base)), true);
  assert.equal(needsShellRender(shellKey(base), shellKey({ ...base, conversationId: "c2" })), true);
});
