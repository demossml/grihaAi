import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import ExcelJS from "exceljs";
import { DocumentsRepository } from "../../src/services/documents/DocumentsRepository.js";
import type { ExpenseDocument } from "../../src/services/documents/types.js";
import {
  buildExcelBuffer,
  buildExpensesExcelSpec,
  purposeLabel,
} from "../../src/services/excel/index.js";

const tmpDirs: string[] = [];
afterEach(() => {
  while (tmpDirs.length) fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});

function makeRepo(): DocumentsRepository {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "excel-expenses-"));
  tmpDirs.push(dir);
  return new DocumentsRepository(path.join(dir, "documents.sqlite"));
}

function doc(over: Partial<ExpenseDocument>): ExpenseDocument {
  const now = new Date().toISOString();
  return {
    id: over.id ?? Math.random().toString(36).slice(2),
    chatId: "-100",
    kind: "receipt",
    docDate: "2026-01-05",
    currency: "RUB",
    confidence: 1,
    needsReview: false,
    source: "telegram",
    createdAt: now,
    updatedAt: now,
    ...over,
  };
}

function fillArgb(cell: ExcelJS.Cell): string | undefined {
  const fill = cell.fill;
  return fill && fill.type === "pattern" ? fill.fgColor?.argb : undefined;
}

describe("buildExpensesExcelSpec", () => {
  it("строит лист расходов + сводки с формулами SUMIF/COUNTIF", async () => {
    const repo = makeRepo();
    repo.insert(doc({ id: "d1", docDate: "2026-01-05", supplier: "Ромашка", paymentPurpose: "materials", total: 1000 }));
    repo.insert(doc({ id: "d2", docDate: "2026-01-06", supplier: "Лютик", paymentPurpose: "services", total: 2500 }));
    repo.insert(
      doc({
        id: "d3",
        docDate: "2026-01-07",
        supplier: "Ромашка",
        paymentPurpose: "materials",
        total: 500,
        needsReview: true,
      }),
    );

    const result = buildExpensesExcelSpec(repo, { chatId: "-100" }, { chatTitle: "Ремонт" });
    assert.equal(result.ok, true);
    if (!result.ok) return;

    assert.deepEqual(
      result.spec.sheets.map((s) => s.name),
      ["Расходы", "По назначению", "По поставщикам"],
    );
    const detail = result.spec.sheets[0];
    assert.equal(detail.rows.length, 3);
    assert.deepEqual(
      detail.rows.map((r) => r.date),
      ["2026-01-05", "2026-01-06", "2026-01-07"],
    );
    assert.equal(detail.rows[0].purpose, "Материалы");
    assert.match(String(detail.subtitle), /Ремонт/);

    const byPurpose = result.spec.sheets[1];
    assert.deepEqual(byPurpose.rows.map((r) => r.label), ["Материалы", "Услуги"]);
    const materialsAmount = byPurpose.rows[0].amount as { formula: string };
    assert.match(materialsAmount.formula, /SUMIF\('Расходы'!\$C\$4:\$C\$6,A4,'Расходы'!\$D\$4:\$D\$6\)/);
    const materialsCount = byPurpose.rows[0].count as { formula: string };
    assert.match(materialsCount.formula, /COUNTIF\('Расходы'!\$C\$4:\$C\$6,A4\)/);

    const bySupplier = result.spec.sheets[2];
    const romashka = bySupplier.rows.find((r) => r.label === "Ромашка");
    assert.ok(romashka);
    assert.match((romashka!.amount as { formula: string }).formula, /SUMIF\('Расходы'!\$B\$4:\$B\$6/);

    const buffer = await buildExcelBuffer(result.spec);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer as unknown as ArrayBuffer);

    const ws = wb.getWorksheet("Расходы");
    assert.ok(ws);
    const total = ws.getCell("D7").value as { formula?: string };
    assert.equal(total.formula, "SUM(D4:D6)");
    // Проблемный чек подсвечен.
    assert.equal(fillArgb(ws.getCell("A6")), "FFFFF3CD");

    const summary = wb.getWorksheet("По назначению");
    assert.ok(summary);
    assert.match(
      String((summary!.getCell("C4").value as { formula?: string }).formula),
      /SUMIF/,
    );
    repo.close();
  });

  it("пустая БД → понятное сообщение без файла", () => {
    const repo = makeRepo();
    const result = buildExpensesExcelSpec(repo, { chatId: "-100" });
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.message, /Нет записей/);
    repo.close();
  });

  it("purposeLabel: словарь и неизвестное значение", () => {
    assert.equal(purposeLabel("materials"), "Материалы");
    assert.equal(purposeLabel("custom"), "custom");
    assert.equal(purposeLabel(undefined), "Прочее");
  });
});
