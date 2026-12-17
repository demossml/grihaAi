import { test } from "node:test";
import assert from "node:assert/strict";
import {
  detectFormatIntent,
  shouldGeneratePdf,
  shouldRunReportPdfFastPath,
} from "../../../src/runtime/routing/format-intent.js";

test("Excel-запрос: формат xlsx, PDF запрещён, fast-path выключен", () => {
  const text = "скинь таблицу в Excel с данными, которые мы собрали из нашей базы данных";
  const intent = detectFormatIntent(text);
  assert.deepEqual(intent.explicitFormats, ["xlsx"]);
  assert.equal(intent.chatOnly, false);
  assert.equal(shouldGeneratePdf(intent), false);
  assert.equal(shouldRunReportPdfFastPath({ kind: "report_dispatch" }, text), false);
});

test("другой формат (CSV/Word/PPTX/TXT/JSON) запрещает PDF", () => {
  for (const [text, format] of [
    ["пришли расходы в CSV", "csv"],
    ["сделай документ в Word", "docx"],
    ["нужна презентация по расходам", "pptx"],
    ["скинь данные в txt", "txt"],
    ["выгрузи всё в json", "json"],
  ] as const) {
    const intent = detectFormatIntent(text);
    assert.deepEqual(intent.explicitFormats, [format]);
    assert.equal(shouldGeneratePdf(intent), false, text);
  }
});

test("явный PDF разрешает PDF и fast-path", () => {
  const intent = detectFormatIntent("сделай PDF отчёт по расходам");
  assert.deepEqual(intent.explicitFormats, ["pdf"]);
  assert.equal(shouldGeneratePdf(intent), true);
  assert.equal(
    shouldRunReportPdfFastPath({ kind: "report_dispatch" }, "сделай PDF отчёт по расходам"),
    true,
  );
});

test("«ответь в чате» запрещает любой файл и PDF", () => {
  const intent = detectFormatIntent("ответь в чате сколько мы потратили за месяц");
  assert.equal(intent.chatOnly, true);
  assert.equal(shouldGeneratePdf(intent), false);
  assert.equal(
    shouldRunReportPdfFastPath(
      { kind: "report_dispatch" },
      "ответь в чате сколько мы потратили за месяц",
    ),
    false,
  );
});

test("«без файла» запрещает файл", () => {
  const intent = detectFormatIntent("напиши итог расходов без файла");
  assert.equal(intent.chatOnly, true);
});

test("запрос документа без формата → PDF допустим", () => {
  const intent = detectFormatIntent("пришли отчёт по расходам за месяц");
  assert.deepEqual(intent.explicitFormats, []);
  assert.equal(intent.documentRequested, true);
  assert.equal(shouldGeneratePdf(intent), true);
});

test("generic data-вопрос → ответ в чате, не PDF", () => {
  const text = "сколько мы потратили на материалы за прошлую неделю";
  const intent = detectFormatIntent(text);
  assert.deepEqual(intent.explicitFormats, []);
  assert.equal(intent.documentRequested, false);
  assert.equal(shouldGeneratePdf(intent), false);
  assert.equal(shouldRunReportPdfFastPath({ kind: "report_dispatch" }, text), false);
});

test("явный формат сильнее «не pdf»", () => {
  const intent = detectFormatIntent("сделай в Excel, не pdf");
  assert.deepEqual(intent.explicitFormats, ["xlsx"]);
  assert.equal(intent.chatOnly, false);
});

test("отрицание «не нужен pdf» не добавляет PDF", () => {
  const intent = detectFormatIntent("не нужен pdf, сделай таблицу в Excel");
  assert.deepEqual(intent.explicitFormats, ["xlsx"]);
  assert.equal(shouldGeneratePdf(intent), false);
});

test("запрос веб-страницы/виджета запрещает PDF и fast-path", () => {
  for (const text of [
    "Отправь мне веб-страницу с моими расходами и бюджетом в виде интерактивного виджета",
    "сделай виджет с расходами",
    "покажи интерактивную карточку",
  ]) {
    const intent = detectFormatIntent(text);
    assert.equal(intent.widgetRequested, true, text);
    assert.equal(shouldGeneratePdf(intent), false);
    assert.equal(shouldRunReportPdfFastPath({ kind: "report_dispatch" }, text), false);
  }
});

test("не report_dispatch → fast-path всегда выключен", () => {
  assert.equal(shouldRunReportPdfFastPath({ kind: "chat_reply" }, "пришли pdf"), false);
  assert.equal(shouldRunReportPdfFastPath(null, "пришли pdf"), false);
});

test("табель без явного формата разрешает PDF", () => {
  const intent = detectFormatIntent("сделай табель за декабрь");
  assert.equal(intent.documentRequested, true);
  assert.equal(shouldGeneratePdf(intent), true);
});
