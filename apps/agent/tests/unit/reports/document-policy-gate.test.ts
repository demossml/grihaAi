import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DocumentsRepository } from "../../../src/services/documents/DocumentsRepository.js";
import { getReceiptIntelligenceService } from "../../../src/services/documents/ReceiptIntelligenceService.js";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { setSessionContext, clearSessionContext } from "../../../.pi/extensions/user-rules/context.js";
import documentsExtension from "../../../.pi/extensions/documents/index.js";
import type { GroupAccessDeps } from "../../../src/services/documents/groupHistoryTools.js";

const tmpDirs: string[] = [];
after(() => {
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const ctx = { sessionManager: { getSessionId: () => "sess-policy" } };
const acl: GroupAccessDeps = {
  isConfiguredSync: () => true,
  canManage: async () => false,
  isAllowed: async () => true,
  listConfiguredChatIds: async () => [],
};

async function captureDocumentFill(repo: DocumentsRepository) {
  const captured = new Map<string, {
    name: string;
    execute: (id: string, params: Record<string, unknown>, signal: unknown, onUpdate: unknown, ctx: unknown) => Promise<{ content: Array<{ type: string; text?: string }>; details?: Record<string, unknown> }>;
  }>();
  const pi = {
    registerTool: (tool: unknown) => {
      const candidate = tool as { name: string; execute: never };
      captured.set(candidate.name, candidate);
    },
  } as unknown as ExtensionAPI;
  documentsExtension(pi, { documentsRepo: repo, aclDeps: acl, listSetupRecords: async () => [] });
  const tool = captured.get("document_fill");
  if (!tool) throw new Error("document_fill not registered");
  return tool;
}

describe("document_fill policy approval gate", () => {
  it("blocks manual fill when workspace policy requires approval", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doc-policy-"));
    tmpDirs.push(dir);
    const oldReceiptsDb = process.env.GRISH_AI_RECEIPTS_DB;
    process.env.GRISH_AI_RECEIPTS_DB = path.join(dir, "documents.sqlite");
    try {
      setSessionContext("sess-policy", { chatId: "-100555", userId: "1" });
      const repo = new DocumentsRepository(path.join(dir, "documents.sqlite"));
      await repo.insert({
        id: "e-policy",
        chatId: "-100555",
        docDate: "2026-12-21",
        supplier: "Shop",
        total: undefined,
        currency: "RUB",
        kind: "receipt",
        confidence: 0.4,
        needsReview: true,
        rawText: "чек",
        source: "telegram",
        createdAt: "2026-12-21T00:00:00.000Z",
        updatedAt: "2026-12-21T00:00:00.000Z",
      });
      getReceiptIntelligenceService().setPolicy({
        workspaceId: "-100555",
        minAmountCents: 10_000,
        requireApproval: true,
        requireReceipt: false,
      });
      const tool = await captureDocumentFill(repo);
      const res = await tool.execute("c1", { expenseId: "e-policy", total: 500 }, null, null, ctx);
      const parsed = JSON.parse(res.content[0]?.text ?? "{}") as { ok: boolean; code?: string };
      assert.equal(parsed.ok, false);
      assert.equal(parsed.code, "APPROVAL_REQUIRED");
      assert.equal(repo.getExpenseById("e-policy")?.total, undefined);
    } finally {
      clearSessionContext("sess-policy");
      if (oldReceiptsDb === undefined) delete process.env.GRISH_AI_RECEIPTS_DB;
      else process.env.GRISH_AI_RECEIPTS_DB = oldReceiptsDb;
    }
  });
});
