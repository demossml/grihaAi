import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import ExcelJS from "exceljs";
import {
  buildExcelBuffer,
  writeExcelFile,
  type ExcelWorkbookSpec,
} from "../../src/services/excel/index.js";

const tmpDirs: string[] = [];
afterEach(() => {
  while (tmpDirs.length) fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});

function tmpDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

const SPEC: ExcelWorkbookSpec = {
  title: "Тестовая таблица",
  fileName: "test.xlsx",
  sheets: [
    {
      name: "Данные",
      title: "Данные",
      subtitle: "Период: весь период",
      columns: [
        { key: "date", header: "Дата", type: "date" },
        { key: "name", header: "Название", type: "text" },
        { key: "amount", header: "Сумма", type: "money" },
      ],
      rows: [
        { date: "2026-01-05", name: "Цемент", amount: 1200 },
        { date: "2026-01-06", name: "Песок", amount: 800.5 },
      ],
      totals: true,
    },
  ],
};

function fillArgb(cell: ExcelJS.Cell): string | undefined {
  const fill = cell.fill;
  return fill && fill.type === "pattern" ? fill.fgColor?.argb : undefined;
}

async function load(buffer: Buffer): Promise<ExcelJS.Workbook> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer as unknown as ArrayBuffer);
  return wb;
}

describe("buildExcelBuffer", () => {
  it("создаёт валидный xlsx с заголовком, стилями и формулой ИТОГО", async () => {
    const buffer = await buildExcelBuffer(SPEC);
    assert.equal(buffer.subarray(0, 2).toString("latin1"), "PK");

    const wb = await load(buffer);
    const ws = wb.getWorksheet("Данные");
    assert.ok(ws);

    assert.equal(ws.getCell("A1").value, "Данные");
    assert.equal(ws.getCell("A2").value, "Период: весь период");
    assert.equal(ws.getCell("A3").value, "Дата");
    assert.equal(ws.getCell("B3").value, "Название");
    assert.equal(ws.getCell("C3").value, "Сумма");

    assert.equal(ws.getCell("B4").value, "Цемент");
    assert.equal(ws.getCell("C4").value, 1200);

    // ИТОГО — реальная формула Excel, а не посчитанное число.
    const total = ws.getCell("C6").value as { formula?: string };
    assert.equal(total.formula, "SUM(C4:C5)");
    assert.equal(ws.getCell("A6").value, "ИТОГО");

    // Оформление и удобство.
    assert.equal(ws.getCell("C4").numFmt, "#,##0.00");
    assert.equal(ws.getCell("A3").font?.bold, true);
    assert.equal(fillArgb(ws.getCell("A3")), "FF2B6CB0");
    assert.deepEqual(ws.views?.[0]?.state, "frozen");
    assert.ok(ws.autoFilter);
  });

  it("экранирует имя листа и не падает на пустых строках", async () => {
    const buffer = await buildExcelBuffer({
      title: "Листы",
      sheets: [
        {
          name: "Отчёт: расходы/2026?",
          columns: [{ key: "a", header: "A" }],
          rows: [{ a: "x" }],
        },
      ],
    });
    const wb = await load(buffer);
    const names = wb.worksheets.map((w) => w.name);
    assert.ok(names[0].length <= 31);
    assert.ok(!/[[\]:*?/\\]/.test(names[0]));
  });

  it("writeExcelFile пишет файл в указанную папку", async () => {
    const dir = tmpDir("excel-export-");
    const written = await writeExcelFile(SPEC, dir);
    assert.ok(fs.existsSync(written.filePath));
    assert.equal(written.rowCount, 2);
    assert.equal(written.sheetCount, 1);
    assert.ok(written.filePath.endsWith(".xlsx"));
  });
});
