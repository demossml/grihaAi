import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ReceiptIntelligenceService } from "../../src/services/documents/ReceiptIntelligenceService.js";
import { ReceiptExtractionPipeline } from "../../src/services/documents/ReceiptExtractionPipeline.js";
import type { DocumentExtractor, ExtractorResult } from "../../src/services/documents/extractors/types.js";

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

function makeService(): ReceiptIntelligenceService {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "receipts-"));
  dirs.push(dir);
  return new ReceiptIntelligenceService(path.join(dir, "documents.sqlite"));
}

function extractor(result: ExtractorResult): DocumentExtractor {
  return { extract: async () => result };
}

describe("ReceiptExtractionPipeline", () => {
  it("runs deep pass only when light confidence is low", async () => {
    const svc = makeService();
    const light = { kind: "receipt", total: 100, supplier: "Coffee", docDate: "2026-12-01", confidence: 0.95, needsReview: false } as ExtractorResult;
    const deepResult = { kind: "receipt", total: 100, supplier: "Coffee", docDate: "2026-12-01", confidence: 0.99, needsReview: false } as ExtractorResult;
    const high = new ReceiptExtractionPipeline(extractor(light), extractor(deepResult), svc, 0.75);
    const res = await high.extract({ documentId: "d1", filePath: "/tmp/a.jpg" });
    assert.equal(res.mode, "light");
    assert.equal(res.attempts, 1);
    assert.equal(svc.latestExtraction("d1")?.mode, "light");

    const lowLight = { kind: "unknown", total: 100, docDate: "2026-12-01", confidence: 0.3, needsReview: true } as ExtractorResult;
    const low = new ReceiptExtractionPipeline(extractor(lowLight), extractor(deepResult), svc, 0.75);
    const res2 = await low.extract({ documentId: "d2", filePath: "/tmp/b.jpg" });
    assert.equal(res2.mode, "deep");
    assert.equal(res2.attempts, 2);
    assert.equal(svc.latestExtraction("d2")?.mode, "deep");
    svc.close();
  });
});

describe("ReceiptIntelligenceService", () => {
  it("imports transactions, reconciles, confirms and manages policy/tasks", () => {
    const svc = makeService();
    const imported = svc.importTransactions("w1", "bank_csv", [
      { externalId: "t1", amount: 1500, currency: "RUB", merchant: "Coffee Point", occurredOn: "2026-12-02" },
      { externalId: "t2", amount: 900, merchant: "Other Shop", occurredOn: "2026-12-03" },
    ]);
    assert.deepEqual(imported, { inserted: 2, skipped: 0 });
    assert.deepEqual(
      svc.importTransactions("w1", "bank_csv", [
        { externalId: "t1", amount: 1500, merchant: "Coffee Point" },
      ]),
      { inserted: 0, skipped: 1 },
    );

    const matched = svc.reconcileDocument({
      documentId: "doc-1",
      workspaceId: "w1",
      supplier: "Coffee Point",
      total: 1500,
      currency: "RUB",
      docDate: "2026-12-02",
    });
    assert.equal(matched.status, "auto_matched");
    assert.ok(matched.transactionId);

    const ambiguous = svc.reconcileDocument({
      documentId: "doc-2",
      workspaceId: "w1",
      supplier: "Unknown",
      total: 1500,
      docDate: "2026-12-02",
    });
    assert.equal(ambiguous.status, "needs_review");

    const review = svc.listReconciliations("w1", "needs_review");
    assert.equal(review.length, 1);
    assert.equal(svc.confirmReconciliation(ambiguous.id, matched.transactionId, "u1"), true);
    assert.equal(svc.listReconciliations("w1", "needs_review").length, 0);

    svc.setPolicy({ workspaceId: "w1", minAmountCents: 100000, requireReceipt: true, requireApproval: true });
    const policy = svc.evaluatePolicy("w1", { amountCents: 150000 });
    assert.equal(policy.requireReceipt, true);
    assert.equal(policy.requireApproval, true);
    assert.ok(policy.policyId);
    assert.equal(svc.evaluatePolicy("w1", { amountCents: 5000 }).requireApproval, false);

    const task = svc.upsertMissingReceiptTask({ workspaceId: "w1", chatId: "c1", transactionId: "tx1" });
    assert.equal(task.status, "open");
    assert.equal(svc.listMissingReceiptTasks("w1", "open").length, 1);
    assert.equal(svc.updateTaskStatus(task.id, "done")?.status, "done");
    assert.equal(svc.stats("w1").openTasks, 0);
    svc.close();
  });
});
