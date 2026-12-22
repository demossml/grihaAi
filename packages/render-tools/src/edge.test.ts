import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeOutputAtomically } from "./atomicWrite.js";
import { ensureReportFonts, resolveCyrillicFontPaths } from "./fonts.js";
import { renderPptxBuffer } from "./pptx.js";
import { getRenderer, listTemplates } from "./templates/registry.js";
import {
  buildExpenseReportSpec,
  buildMeetingMinutesSpec,
  buildSalesReportSpec,
  REPORT_COLORS,
  SpecBuilder,
} from "./templates/spec.js";
import { formatCount, formatMoney, parseMoneyLabel } from "./layout/format.js";
import {
  addHorizontalBarsTable,
  BAR_BLOCK,
  buildBarText,
  buildHorizontalBars,
  DEFAULT_MAX_BLOCKS,
} from "./layout/barChart.js";
import { buildReportShellSpec } from "./layout/shell.js";
import { addReportTable } from "./layout/table.js";
import { PAGE } from "./layout/tokens.js";

const envKeys = ["GRIHA_PDF_FONT_PATH", "GRIHA_PDF_FONT_BOLD_PATH"] as const;
const original = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
afterEach(() => {
  for (const key of envKeys) {
    if (original[key] === undefined) delete process.env[key];
    else process.env[key] = original[key];
  }
});

describe("render-tools atomic write and fonts", () => {
  it("writes atomically with generated filename and rejects non-directory outDir", async () => {
    const dir = mkdtempSync(join(tmpdir(), "render-edge-"));
    try {
      const outDir = join(dir, "out");
      mkdirSync(outDir);
      const filePath = await writeOutputAtomically({
        outDir,
        prefix: "expense-report",
        ext: "pdf",
        buffer: Buffer.from("hello"),
      });
      assert.match(filePath, /expense-report_\d{8}_[a-z0-9]{6}\.pdf$/);
      assert.equal(readFileSync(filePath, "utf8"), "hello");
      await assert.rejects(
        () =>
          writeOutputAtomically({
            outDir: filePath,
            prefix: "x",
            ext: "pdf",
            buffer: Buffer.from("x"),
          }),
        /outDir is not a directory/,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("resolves configured fonts and registers them once", () => {
    const dir = mkdtempSync(join(tmpdir(), "render-fonts-"));
    try {
      const regular = join(dir, "regular.ttf");
      const bold = join(dir, "bold.ttf");
      writeFileSync(regular, "font");
      writeFileSync(bold, "font-bold");
      process.env.GRIHA_PDF_FONT_PATH = join(dir, "missing.ttf");
      assert.throws(() => resolveCyrillicFontPaths(), /несуществующий файл/);
      process.env.GRIHA_PDF_FONT_PATH = regular;
      delete process.env.GRIHA_PDF_FONT_BOLD_PATH;
      assert.deepEqual(resolveCyrillicFontPaths(), { regular, bold: regular });
      process.env.GRIHA_PDF_FONT_BOLD_PATH = join(dir, "missing-bold.ttf");
      assert.deepEqual(resolveCyrillicFontPaths(), { regular, bold: regular });
      process.env.GRIHA_PDF_FONT_BOLD_PATH = bold;
      assert.deepEqual(resolveCyrillicFontPaths(), { regular, bold });

      const calls: Array<{ type: string; value: unknown }> = [];
      const font = {
        clear: () => calls.push({ type: "clear", value: null }),
        register: (data: unknown) => calls.push({ type: "register", value: data }),
      };
      ensureReportFonts(font);
      assert.equal(calls[0]?.type, "clear");
      assert.equal(calls.filter((c) => c.type === "register").length, 4);
      ensureReportFonts(font);
      assert.equal(calls.length, 5);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("render-tools layout and specs", () => {
  it("formats money/counts and bars", () => {
    assert.match(formatMoney(1234.5), /1.?234,50/);
    assert.match(formatMoney(Number.NaN), /0,00/);
    assert.equal(formatCount(12), "12");
    assert.equal(formatCount(Number.POSITIVE_INFINITY), "0");
    assert.equal(parseMoneyLabel(""), 0);
    assert.equal(parseMoneyLabel("10 000,00 ₽"), 10000);
    assert.equal(parseMoneyLabel("1.234,56 ₽"), 1234.56);
    assert.equal(parseMoneyLabel("not money"), 0);

    assert.equal(buildBarText(10, 0), "");
    assert.equal(buildBarText(-1, 10), "");
    assert.equal(buildBarText(10, 10, 5), BAR_BLOCK.repeat(5));
    assert.equal(buildBarText(100, 10, 5), BAR_BLOCK.repeat(5));
    assert.equal(buildBarText(5, 10), BAR_BLOCK.repeat(Math.round(0.5 * DEFAULT_MAX_BLOCKS)));
    assert.deepEqual(buildHorizontalBars([{ label: "A", value: 0, valueLabel: "0" }, { label: "B", value: 10, valueLabel: "10" }]), [
      ["A", "", "0"],
      ["B", BAR_BLOCK.repeat(DEFAULT_MAX_BLOCKS), "10"],
    ]);
    assert.deepEqual(buildHorizontalBars([]), []);

    const builder = new SpecBuilder();
    const tableId = addHorizontalBarsTable(builder, [{ label: "A", value: 1, valueLabel: "1" }], { fontSize: 12 });
    assert.match(tableId, /^el-/);
    assert.ok(builder.build("root").elements[tableId]);
  });

  it("builds shells, tables and report specs", () => {
    const shell = buildReportShellSpec(
      {
        documentTitle: "Title",
        subtitleLines: ["Group", "Period"],
        footerText: "Footer",
        orientation: "landscape",
      },
      (b) => {
        addReportTable(b, { columns: [{ header: "A" }, { header: "B", align: "right", width: "20%" }], rows: [["1", "2"]] });
      },
    );
    assert.equal(shell.elements[shell.root]?.type, "Document");
    const types = Object.values(shell.elements).map((e) => e.type);
    assert.ok(types.includes("Page"));
    assert.ok(types.includes("Heading"));
    assert.ok(types.includes("Table"));
    assert.ok(types.includes("PageNumber"));
    const page = Object.values(shell.elements).find((e) => e.type === "Page");
    assert.equal(page?.props?.orientation, "landscape");
    assert.equal(PAGE.size, "A4");

    const plainShell = buildReportShellSpec({ documentTitle: "T", subtitleLines: [] }, () => {});
    assert.equal(Object.values(plainShell.elements).some((e) => e.props?.text === "Footer"), false);

    const sales = buildSalesReportSpec({
      period: "Today",
      totalRevenue: 100,
      categories: [{ name: "A", revenue: 50 }],
      topDeals: [{ title: "Deal", amount: 10 }],
    });
    assert.equal(Object.values(sales.elements).some((e) => e.type === "Table"), true);
    assert.equal(REPORT_COLORS.accent, "#1f3864");

    const expense = buildExpenseReportSpec({
      period: "Today",
      totalAmount: 200,
      categories: [{ name: "A", amount: 100 }],
      items: [{ date: "2026-01-01", category: "A", description: "desc", amount: 100 }],
    });
    assert.equal(Object.values(expense.elements).filter((e) => e.type === "Table").length, 2);

    const minutes = buildMeetingMinutesSpec({
      title: "Meeting",
      date: "2026-01-01",
      attendees: ["A", "B"],
      agenda: ["Item"],
      decisions: [{ text: "Do", owner: "A" }],
    });
    assert.equal(Object.values(minutes.elements).some((e) => e.type === "List"), true);
  });

  it("exposes template registry and honest pptx failure", async () => {
    assert.deepEqual(listTemplates().sort(), [
      "expense-report",
      "generic-table-report",
      "meeting-minutes",
      "profit-report",
      "revenue-report",
      "sales-report",
      "sellers-report",
      "timesheet-report",
    ]);
    assert.equal(typeof getRenderer("expense-report"), "function");
    assert.equal(getRenderer("missing"), undefined);
    await assert.rejects(() => renderPptxBuffer({} as never), /pptx not implemented/);
  });
});
