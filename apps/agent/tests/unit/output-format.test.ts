import { test } from "node:test";
import assert from "node:assert/strict";
import {
  checkFileDelivery,
  clearRequestedFormat,
  formatGuardMessage,
  formatGuardUserNote,
  setRequestedFormat,
} from "../../src/utils/telegram/output-format.js";
import { detectFormatIntent } from "../../src/runtime/routing/format-intent.js";

test("нет контракта → доставка разрешена (legacy)", () => {
  assert.deepEqual(checkFileDelivery("s-legacy", "pdf"), { allowed: true });
});

test("Excel-запрос блокирует PDF (format_mismatch)", () => {
  setRequestedFormat("s-xlsx", detectFormatIntent("скинь таблицу в Excel"));
  const guard = checkFileDelivery("s-xlsx", "pdf");
  assert.equal(guard.allowed, false);
  assert.equal(guard.reason, "format_mismatch");
  assert.match(formatGuardMessage(guard.reason, "PDF"), /Подменять формат нельзя/);
  assert.match(formatGuardUserNote("s-xlsx") ?? "", /xlsx/);
  clearRequestedFormat("s-xlsx");
  assert.deepEqual(checkFileDelivery("s-xlsx", "pdf"), { allowed: true });
});

test("«ответь в чате» блокирует любой файл (chat_only)", () => {
  setRequestedFormat("s-chat", detectFormatIntent("ответь в чате, сколько потратили"));
  const guard = checkFileDelivery("s-chat", "pdf");
  assert.equal(guard.allowed, false);
  assert.equal(guard.reason, "chat_only");
  assert.equal(checkFileDelivery("s-chat", "xlsx").allowed, false);
  assert.match(formatGuardUserNote("s-chat") ?? "", /в чате/);
  clearRequestedFormat("s-chat");
});

test("явный PDF разрешает PDF, но не Excel", () => {
  setRequestedFormat("s-pdf", detectFormatIntent("пришли pdf отчёт"));
  assert.equal(checkFileDelivery("s-pdf", "pdf").allowed, true);
  assert.equal(checkFileDelivery("s-pdf", "xlsx").allowed, false);
  clearRequestedFormat("s-pdf");
});

test("без явного формата PDF не прикладываем «по умолчанию», прочие файлы можно", () => {
  setRequestedFormat("s-any", detectFormatIntent("найди фото кота"));
  assert.equal(checkFileDelivery("s-any", "pdf").allowed, false);
  assert.equal(checkFileDelivery("s-any", "other").allowed, true);
  assert.match(formatGuardUserNote("s-any") ?? "", /PDF не запрашивался/);
  clearRequestedFormat("s-any");
});

test("явный запрос документа/отчёта разрешает PDF", () => {
  setRequestedFormat("s-doc", detectFormatIntent("пришли отчёт по расходам"));
  assert.equal(checkFileDelivery("s-doc", "pdf").allowed, true);
  clearRequestedFormat("s-doc");
});

test("запрос веб-страницы/виджета блокирует PDF и файлы (widget_requested)", () => {
  setRequestedFormat(
    "s-widget",
    detectFormatIntent("Отправь мне веб-страницу с расходами и бюджетом в виде интерактивного виджета"),
  );
  const guard = checkFileDelivery("s-widget", "pdf");
  assert.equal(guard.allowed, false);
  assert.equal(guard.reason, "widget_requested");
  assert.equal(checkFileDelivery("s-widget", "xlsx").allowed, false);
  assert.match(formatGuardMessage(guard.reason, "PDF"), /send_mini_app/);
  assert.match(formatGuardUserNote("s-widget") ?? "", /веб-страницу/);
  clearRequestedFormat("s-widget");
});
