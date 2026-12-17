import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { normalizeCoffeeTimesheetToReport } from "../../src/utils/reports/timesheet-normalize.js";
import { renderPdfReport } from "../../src/utils/reports/report-renderer.js";
import { detectFormatIntent, shouldGeneratePdf } from "../../src/runtime/routing/format-intent.js";
import { applyOutputFormatGuidance } from "../../.pi/extensions/telegram-bot/pool-routing.js";

test("normalizeCoffeeTimesheetToReport: raw /timesheet → строки, сотрудники, сводка", () => {
  const raw = {
    month: "2026-12",
    storeName: "6.7 Coffee",
    reconciliation: [
      {
        employeeName: "Иван",
        day: "2026-12-01",
        plannedMinutes: 540,
        actualMinutes: 480,
        plannedStart: "09:00",
        plannedEnd: "18:00",
        match: "ok",
        warnings: [],
      },
      {
        employeeName: "Анна",
        day: "2026-12-02",
        plannedMinutes: 480,
        actualMinutes: 540,
        plannedStart: "12:00",
        plannedEnd: "20:00",
        match: "expected",
        warnings: ["Ожидается подтверждение"],
      },
    ],
  };
  const data = normalizeCoffeeTimesheetToReport(raw);
  assert.equal(data.storeName, "6.7 Coffee");
  assert.equal(data.month, "2026-12");
  assert.equal(data.rows.length, 2);
  assert.equal(data.rows[0]?.employee, "Иван");
  assert.equal(data.rows[0]?.shift, "09:00–18:00");
  assert.equal(data.rows[0]?.hours, 8);
  assert.equal(data.rows[1]?.overtime, 1);
  assert.equal(data.rows[1]?.status, "Ожидается");
  assert.equal(data.employees?.length, 2);
  assert.equal(data.summary?.hours, 17);
  assert.equal(data.summary?.overtime, 1);
  assert.equal(data.summary?.pending, 1);
});

test("табель без формата разрешает PDF и получает PDF-инструкцию", () => {
  const intent = detectFormatIntent("покажи табель за декабрь");
  assert.equal(intent.documentRequested, true);
  assert.equal(shouldGeneratePdf(intent), true);
  const guided = applyOutputFormatGuidance("покажи табель за декабрь");
  assert.match(guided, /coffee_timesheet_pdf/);
  assert.match(guided, /timesheet-report/);
  assert.doesNotMatch(guided, /use mini_widget_create/);
});

test("renderPdfReport(timesheet-report) создаёт валидный PDF", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griha-timesheet-pdf-"));
  try {
    const data = normalizeCoffeeTimesheetToReport({
      month: "2026-12",
      storeName: "6.7 Coffee",
      reconciliation: [
        { employeeName: "Иван", day: "2026-12-01", plannedMinutes: 480, actualMinutes: 480, plannedStart: "09:00", plannedEnd: "18:00", match: "ok" },
      ],
    });
    const filePath = await renderPdfReport("timesheet-report", data as unknown as Record<string, unknown>, { outputDir: dir });
    assert.ok(fs.existsSync(filePath));
    assert.ok(fs.statSync(filePath).size > 5000);
    assert.equal(fs.readFileSync(filePath).subarray(0, 4).toString("latin1"), "%PDF");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
