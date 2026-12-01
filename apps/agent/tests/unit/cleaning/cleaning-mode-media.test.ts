import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ListenerMediaPipeline } from "../../../src/services/documents/ListenerMediaPipeline.js";
import { DocumentsRepository } from "../../../src/services/documents/DocumentsRepository.js";
import type { DocumentExtractor } from "../../../src/services/documents/extractors/types.js";

const tmpDirs: string[] = [];
const tmpFiles: string[] = [];
afterEach(() => {
  while (tmpDirs.length) fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  while (tmpFiles.length) fs.rmSync(tmpFiles.pop()!, { force: true });
});

function makeRepo(): DocumentsRepository {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleaning-mode-"));
  tmpDirs.push(dir);
  return new DocumentsRepository(path.join(dir, "documents.sqlite"));
}

function makeFile(): string {
  const file = path.join(os.tmpdir(), `cm-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  tmpFiles.push(file);
  fs.writeFileSync(file, "bytes");
  return file;
}

const receiptExtractor: DocumentExtractor = {
  async extract() {
    return {
      kind: "receipt",
      docDate: "2026-12-01",
      supplier: "X",
      total: 100,
      currency: "RUB",
      rawText: "поставщик X 100 RUB",
      confidence: 0.7,
      needsReview: false,
    };
  },
};

const input = {
  chatId: "-100",
  threadId: "2",
  messageId: "7",
  fromUserId: "42",
  caption: "зона: бар",
  photo: [{ file_id: "p1", file_unique_id: "pu1" }],
};

describe("cleaning_mode media options (P03)", () => {
  it("skipExtraction + ocrIngest=false + archive=false → ни expense, ни archive, extractor не вызван", async () => {
    const repo = makeRepo();
    let extractCalls = 0;
    const extractor: DocumentExtractor = {
      async extract() {
        extractCalls++;
        return receiptExtractor.extract({ filePath: "x" });
      },
    };
    const pipeline = new ListenerMediaPipeline(repo, extractor, async () => makeFile());
    const res = await pipeline.process(input, {
      archive: false,
      ocrIngest: false,
      skipExtraction: true,
    });
    assert.equal(extractCalls, 0);
    assert.equal(res.ingestedExpense, false);
    assert.equal(res.archived, false);
    assert.equal((await repo.query({ chatId: "-100" })).count, 0);
  });

  it("baseline (без cleaning) создаёт expense — guard действительно нужен", async () => {
    const repo = makeRepo();
    const pipeline = new ListenerMediaPipeline(repo, receiptExtractor, async () => makeFile());
    const res = await pipeline.process(
      { ...input, chatId: "-200", photo: [{ file_id: "p2", file_unique_id: "pu2" }] },
      { archive: true, ocrIngest: true },
    );
    assert.equal(res.ingestedExpense, true);
    assert.equal((await repo.query({ chatId: "-200" })).count, 1);
  });
});
