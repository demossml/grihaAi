import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { classifyProblem, toProblemItem } from "./problems.js";
import { createReportDataService } from "./service.js";
import type { ExpenseRow, ExpensesReader } from "./types.js";

function row(overrides: Partial<ExpenseRow> = {}): ExpenseRow {
  return {
    id: "r1",
    chatId: "-1",
    docDate: "2026-01-01",
    supplier: "Shop",
    total: 10,
    currency: "RUB",
    confidence: 1,
    needsReview: false,
    rawText: "receipt",
    kind: "receipt",
    ...overrides,
  };
}

describe("problems classification", () => {
  it("classifies every reason and suggests missing fields", () => {
    assert.deepEqual(classifyProblem(row()), []);
    assert.deepEqual(
      classifyProblem(row({ total: Number.NaN, needsReview: true, rawText: "  ", kind: "unknown", confidence: 0.2 })),
      ["missing_total", "needs_review", "empty_raw_text", "unknown_kind", "parse_low_confidence"],
    );
    assert.deepEqual(classifyProblem(row({ confidence: 0 })), []);
    assert.deepEqual(classifyProblem(row({ confidence: 0.5 })), []);
    assert.equal(toProblemItem(row()), null);
    const item = toProblemItem(
      row({
        total: null,
        supplier: null,
        docDate: "",
        itemsJson: null,
        kind: "unknown",
        rawText: "  ",
        fileName: "f.pdf",
        messageId: "m1",
        currency: "",
      }),
    );
    assert.deepEqual(item?.reasons, ["missing_total", "empty_raw_text", "unknown_kind"]);
    assert.deepEqual(item?.suggestedFields, ["total", "supplier", "docDate", "items"]);
    assert.equal(item?.rawTextPreview, null);
    assert.equal(item?.currency, "RUB");
  });
});

describe("report-data service edge cases", () => {
  const reader: ExpensesReader = {
    async listExpenses() {
      return [
        row({ total: 10 }),
        row({ id: "r2", total: null, needsReview: true, supplier: null }),
      ];
    },
  };

  it("passes filters and returns problem list", async () => {
    const calls: Array<Record<string, unknown>> = [];
    const service = createReportDataService({
      reader: {
        async listExpenses(q) {
          calls.push(q as unknown as Record<string, unknown>);
          return reader.listExpenses(q);
        },
      },
      getGroupTitle: () => "Group",
    });
    const result = await service.listProblemExpenses({
      chatId: " -1 ",
      threadId: "t1",
      period: { fromDate: "2026-01-01", toDate: "2026-01-31" },
    });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.problems.count, 1);
    assert.equal(result.problems.groupTitle, "Group");
    assert.equal(calls[0]?.chatId, "-1");
    assert.equal(calls[0]?.threadId, "t1");
    assert.equal(calls[0]?.fromDate, "2026-01-01");
    assert.equal(calls[0]?.toDate, "2026-01-31");
  });

  it("validates period and catches internal errors", async () => {
    const service = createReportDataService({ reader });
    const badTo = await service.buildExpenseReport({
      chatId: "-1",
      format: "compact",
      period: { toDate: "2026-1-1" },
    });
    assert.equal(badTo.ok, false);
    if (!badTo.ok) assert.equal(badTo.code, "INVALID_PERIOD");

    const missing = await service.listProblemExpenses({ chatId: "" });
    assert.equal(missing.ok, false);
    if (!missing.ok) assert.equal(missing.code, "MISSING_CHAT_ID");

    const failing = createReportDataService({
      reader: {
        async listExpenses() {
          throw new Error("db down");
        },
      },
    });
    const report = await failing.buildExpenseReport({ chatId: "-1", format: "compact" });
    assert.deepEqual(report, { ok: false, code: "INTERNAL", message: "db down" });
    const problems = await failing.listProblemExpenses({ chatId: "-1" });
    assert.deepEqual(problems, { ok: false, code: "INTERNAL", message: "db down" });

    const unknown = createReportDataService({
      reader: {
        async listExpenses() {
          throw "string error";
        },
      },
    });
    const str = await unknown.buildExpenseReport({ chatId: "-1", format: "compact" });
    assert.deepEqual(str, { ok: false, code: "INTERNAL", message: "internal error" });
  });
});
