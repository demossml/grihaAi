/**
 * Stage 6 receipt intelligence: extraction history, bank/1C reconciliation,
 * expense policies and missing-receipt tasks.
 *
 * Additive tables in the documents SQLite DB (override: GRISH_AI_RECEIPTS_DB).
 */
import path from "node:path";
import type Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { getConfigDir, loadConfig } from "@griha/config";
import type { ExtractorResult } from "./extractors/types.js";
import { openSqlite, runMigrations } from "../../runtime/storage/sqlite.js";

export function getReceiptIntelligenceDbPath(): string {
  if (process.env.GRISH_AI_RECEIPTS_DB) return process.env.GRISH_AI_RECEIPTS_DB;
  const cfg = loadConfig();
  return cfg?.documents?.dbPath ?? path.join(getConfigDir(), "documents.sqlite");
}

const MIGRATIONS = [
  {
    id: "001_receipt_intelligence",
    up(db: Database.Database) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS document_extractions (
          id TEXT PRIMARY KEY,
          document_id TEXT NOT NULL,
          attempt INTEGER NOT NULL,
          mode TEXT NOT NULL,
          model TEXT,
          fields_json TEXT NOT NULL,
          confidence_json TEXT NOT NULL,
          reasons_json TEXT,
          status TEXT NOT NULL DEFAULT 'ok',
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_doc_extract_doc
          ON document_extractions(document_id, attempt);

        CREATE TABLE IF NOT EXISTS expense_transactions (
          id TEXT PRIMARY KEY,
          workspace_id TEXT NOT NULL,
          source TEXT NOT NULL,
          external_id TEXT,
          amount REAL NOT NULL,
          currency TEXT NOT NULL DEFAULT 'RUB',
          merchant TEXT,
          occurred_on TEXT,
          raw_json TEXT,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_tx_workspace
          ON expense_transactions(workspace_id, occurred_on);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_tx_external
          ON expense_transactions(workspace_id, source, external_id)
          WHERE external_id IS NOT NULL;

        CREATE TABLE IF NOT EXISTS document_reconciliations (
          id TEXT PRIMARY KEY,
          document_id TEXT NOT NULL,
          workspace_id TEXT NOT NULL,
          transaction_id TEXT,
          status TEXT NOT NULL,
          score REAL,
          matched_by TEXT,
          reasons_json TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          UNIQUE(document_id, workspace_id)
        );

        CREATE TABLE IF NOT EXISTS expense_policies (
          id TEXT PRIMARY KEY,
          workspace_id TEXT NOT NULL,
          min_amount_cents INTEGER,
          max_amount_cents INTEGER,
          category TEXT,
          supplier_pattern TEXT,
          require_receipt INTEGER NOT NULL DEFAULT 1,
          require_approval INTEGER NOT NULL DEFAULT 0,
          enabled INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_expense_policies_ws
          ON expense_policies(workspace_id, enabled);

        CREATE TABLE IF NOT EXISTS missing_receipt_tasks (
          id TEXT PRIMARY KEY,
          workspace_id TEXT NOT NULL,
          chat_id TEXT,
          user_id TEXT,
          transaction_id TEXT,
          status TEXT NOT NULL DEFAULT 'open',
          attempts INTEGER NOT NULL DEFAULT 0,
          next_run_at TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `);
    },
  },
];

export interface RecordExtractionInput {
  documentId: string;
  attempt: number;
  mode: "light" | "deep";
  model?: string;
  fields: ExtractorResult;
  confidence: Record<string, number>;
  reasons?: string[];
  status?: string;
}

export interface TransactionInput {
  externalId?: string;
  amount: number;
  currency?: string;
  merchant?: string;
  occurredOn?: string;
  raw?: Record<string, unknown>;
}

export interface ReconciliationInput {
  documentId: string;
  workspaceId: string;
  supplier?: string;
  total?: number;
  currency?: string;
  docDate?: string;
}

export interface ReconciliationRecord {
  id: string;
  documentId: string;
  workspaceId: string;
  transactionId?: string;
  status: "auto_matched" | "needs_review" | "unmatched" | "duplicate";
  score?: number;
  matchedBy?: string;
  reasons: string[];
  updatedAt: string;
}

export interface ExpensePolicyInput {
  workspaceId: string;
  minAmountCents?: number;
  maxAmountCents?: number;
  category?: string;
  supplierPattern?: string;
  requireReceipt?: boolean;
  requireApproval?: boolean;
  enabled?: boolean;
}

export interface MissingReceiptTask {
  id: string;
  workspaceId: string;
  chatId?: string;
  userId?: string;
  transactionId?: string;
  status: "open" | "reminded" | "done" | "dismissed";
  attempts: number;
  nextRunAt?: string;
  createdAt: string;
  updatedAt: string;
}

interface TransactionRow {
  id: string;
  workspace_id: string;
  source: string;
  external_id: string | null;
  amount: number;
  currency: string;
  merchant: string | null;
  occurred_on: string | null;
  raw_json: string | null;
  created_at: string;
}

function normalize(value: string | undefined): string {
  return (value ?? "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function daysBetween(a: string | undefined, b: string | undefined): number | null {
  if (!a || !b) return null;
  const da = new Date(a.slice(0, 10)).getTime();
  const db = new Date(b.slice(0, 10)).getTime();
  if (!Number.isFinite(da) || !Number.isFinite(db)) return null;
  return Math.abs(da - db) / (24 * 60 * 60 * 1000);
}

export class ReceiptIntelligenceService {
  private readonly db: Database.Database;

  constructor(
    dbPath: string = getReceiptIntelligenceDbPath(),
    private readonly now: () => string = () => new Date().toISOString(),
  ) {
    this.db = openSqlite(dbPath);
    runMigrations(this.db, MIGRATIONS, this.now);
  }

  close(): void {
    this.db.close();
  }

  recordExtraction(input: RecordExtractionInput): string {
    const id = randomUUID();
    this.db
      .prepare(
        `INSERT INTO document_extractions
         (id, document_id, attempt, mode, model, fields_json, confidence_json, reasons_json, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.documentId,
        input.attempt,
        input.mode,
        input.model ?? null,
        JSON.stringify(input.fields),
        JSON.stringify(input.confidence),
        JSON.stringify(input.reasons ?? []),
        input.status ?? "ok",
        this.now(),
      );
    return id;
  }

  latestExtraction(documentId: string): RecordExtractionInput | undefined {
    const row = this.db
      .prepare(
        `SELECT * FROM document_extractions WHERE document_id = ? ORDER BY attempt DESC, created_at DESC LIMIT 1`,
      )
      .get(documentId) as
      | {
          document_id: string;
          attempt: number;
          mode: string;
          model: string | null;
          fields_json: string;
          confidence_json: string;
          reasons_json: string | null;
          status: string;
        }
      | undefined;
    if (!row) return undefined;
    return {
      documentId: row.document_id,
      attempt: row.attempt,
      mode: row.mode as "light" | "deep",
      ...(row.model ? { model: row.model } : {}),
      fields: JSON.parse(row.fields_json) as ExtractorResult,
      confidence: JSON.parse(row.confidence_json) as Record<string, number>,
      reasons: row.reasons_json ? (JSON.parse(row.reasons_json) as string[]) : [],
      status: row.status,
    };
  }

  importTransactions(
    workspaceId: string,
    source: string,
    rows: TransactionInput[],
  ): { inserted: number; skipped: number } {
    let inserted = 0;
    let skipped = 0;
    const tx = this.db.transaction(() => {
      for (const row of rows) {
        if (row.externalId) {
          const exists = this.db
            .prepare(
              `SELECT 1 AS ok FROM expense_transactions WHERE workspace_id = ? AND source = ? AND external_id = ?`,
            )
            .get(workspaceId, source, row.externalId);
          if (exists) {
            skipped++;
            continue;
          }
        }
        this.db
          .prepare(
            `INSERT INTO expense_transactions
             (id, workspace_id, source, external_id, amount, currency, merchant, occurred_on, raw_json, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            randomUUID(),
            workspaceId,
            source,
            row.externalId ?? null,
            row.amount,
            row.currency ?? "RUB",
            row.merchant ?? null,
            row.occurredOn ?? null,
            row.raw ? JSON.stringify(row.raw) : null,
            this.now(),
          );
        inserted++;
      }
    });
    tx();
    return { inserted, skipped };
  }

  private listTransactions(workspaceId: string): TransactionRow[] {
    return this.db
      .prepare(`SELECT * FROM expense_transactions WHERE workspace_id = ? ORDER BY occurred_on DESC`)
      .all(workspaceId) as TransactionRow[];
  }

  reconcileDocument(input: ReconciliationInput): ReconciliationRecord {
    const existingForDoc = this.db
      .prepare(`SELECT * FROM document_reconciliations WHERE document_id = ? AND workspace_id = ?`)
      .get(input.documentId, input.workspaceId) as
      | {
          id: string;
          document_id: string;
          workspace_id: string;
          transaction_id: string | null;
          status: string;
          score: number | null;
          matched_by: string | null;
          reasons_json: string | null;
          created_at: string;
          updated_at: string;
        }
      | undefined;
    const txns = this.listTransactions(input.workspaceId);
    const normalizedSupplier = normalize(input.supplier);
    const candidates: Array<{ row: TransactionRow; score: number; reasons: string[] }> = [];
    if (input.total != null) {
      for (const row of txns) {
        if (Math.abs(row.amount - input.total) > 0.01) continue;
        const reasons: string[] = ["amount_exact"];
        let score = 2;
        if ((row.currency || "RUB").toUpperCase() !== (input.currency ?? "RUB").toUpperCase()) {
          continue;
        }
        const days = daysBetween(row.occurred_on ?? undefined, input.docDate);
        if (days !== null && days <= 7) {
          score += 1;
          reasons.push("date_within_7d");
        }
        const txMerchant = normalize(row.merchant ?? undefined);
        if (normalizedSupplier && txMerchant) {
          if (txMerchant === normalizedSupplier) {
            score += 3;
            reasons.push("supplier_exact");
          } else if (txMerchant.includes(normalizedSupplier) || normalizedSupplier.includes(txMerchant)) {
            score += 2;
            reasons.push("supplier_partial");
          }
        }
        candidates.push({ row, score, reasons });
      }
    }
    candidates.sort((a, b) => b.score - a.score);
    const best = candidates[0];
    let status: ReconciliationRecord["status"] = "unmatched";
    let score: number | undefined;
    let matchedBy: string | undefined;
    let reasons: string[] = [];
    let transactionId: string | undefined;

    if (existingForDoc?.status === "auto_matched" || existingForDoc?.status === "confirmed") {
      status = existingForDoc.status as ReconciliationRecord["status"];
      score = existingForDoc.score ?? undefined;
      matchedBy = existingForDoc.matched_by ?? undefined;
      reasons = existingForDoc.reasons_json ? (JSON.parse(existingForDoc.reasons_json) as string[]) : [];
      transactionId = existingForDoc.transaction_id ?? undefined;
    } else if (best) {
      score = best.score;
      matchedBy = "amount+date+supplier";
      reasons = best.reasons;
      if (best.score >= 5 && candidates.length === 1) {
        status = "auto_matched";
        transactionId = best.row.id;
      } else {
        status = "needs_review";
        transactionId = best.row.id;
        reasons.push(candidates.length > 1 ? "multiple_candidates" : "low_confidence_match");
      }
    } else if (input.total != null) {
      reasons = ["no_amount_match"];
    }
    const ts = this.now();
    const id = existingForDoc?.id ?? randomUUID();
    this.db
      .prepare(
        `INSERT INTO document_reconciliations
         (id, document_id, workspace_id, transaction_id, status, score, matched_by, reasons_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(document_id, workspace_id) DO UPDATE SET
           transaction_id = excluded.transaction_id,
           status = excluded.status,
           score = excluded.score,
           matched_by = excluded.matched_by,
           reasons_json = excluded.reasons_json,
           updated_at = excluded.updated_at`,
      )
      .run(
        id,
        input.documentId,
        input.workspaceId,
        transactionId ?? null,
        status,
        score ?? null,
        matchedBy ?? null,
        JSON.stringify(reasons),
        existingForDoc?.created_at ?? ts,
        ts,
      );
    return {
      id,
      documentId: input.documentId,
      workspaceId: input.workspaceId,
      ...(transactionId ? { transactionId } : {}),
      status,
      ...(score !== undefined ? { score } : {}),
      ...(matchedBy ? { matchedBy } : {}),
      reasons,
      updatedAt: ts,
    };
  }

  listReconciliations(
    workspaceId: string,
    status?: ReconciliationRecord["status"],
    limit = 50,
  ): ReconciliationRecord[] {
    const params: Array<string | number> = [workspaceId];
    let where = "workspace_id = ?";
    if (status) {
      where += " AND status = ?";
      params.push(status);
    }
    params.push(Math.max(1, Math.min(200, limit)));
    const rows = this.db
      .prepare(`SELECT * FROM document_reconciliations WHERE ${where} ORDER BY updated_at DESC LIMIT ?`)
      .all(...params) as Array<{
      id: string;
      document_id: string;
      workspace_id: string;
      transaction_id: string | null;
      status: string;
      score: number | null;
      matched_by: string | null;
      reasons_json: string | null;
      updated_at: string;
    }>;
    return rows.map((row) => ({
      id: row.id,
      documentId: row.document_id,
      workspaceId: row.workspace_id,
      ...(row.transaction_id ? { transactionId: row.transaction_id } : {}),
      status: row.status as ReconciliationRecord["status"],
      ...(row.score !== null ? { score: row.score } : {}),
      ...(row.matched_by ? { matchedBy: row.matched_by } : {}),
      reasons: row.reasons_json ? (JSON.parse(row.reasons_json) as string[]) : [],
      updatedAt: row.updated_at,
    }));
  }

  confirmReconciliation(id: string, transactionId?: string, actorId?: string): boolean {
    const ts = this.now();
    const row = this.db.prepare(`SELECT * FROM document_reconciliations WHERE id = ?`).get(id) as
      | { id: string; transaction_id: string | null }
      | undefined;
    if (!row) return false;
    const txId = transactionId ?? row.transaction_id ?? undefined;
    const reason = actorId ? `confirmed_by:${actorId}` : "confirmed";
    const info = this.db
      .prepare(
        `UPDATE document_reconciliations
         SET status = 'auto_matched', transaction_id = ?, matched_by = ?, reasons_json = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(txId ?? null, "manual", JSON.stringify([reason]), ts, id);
    return info.changes > 0;
  }

  setPolicy(input: ExpensePolicyInput): string {
    const id = randomUUID();
    const ts = this.now();
    this.db
      .prepare(
        `INSERT INTO expense_policies
         (id, workspace_id, min_amount_cents, max_amount_cents, category, supplier_pattern,
          require_receipt, require_approval, enabled, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.workspaceId,
        input.minAmountCents ?? null,
        input.maxAmountCents ?? null,
        input.category ?? null,
        input.supplierPattern ?? null,
        input.requireReceipt === false ? 0 : 1,
        input.requireApproval ? 1 : 0,
        input.enabled === false ? 0 : 1,
        ts,
        ts,
      );
    return id;
  }

  evaluatePolicy(
    workspaceId: string,
    input: { amountCents: number; category?: string; supplier?: string },
  ): { requireReceipt: boolean; requireApproval: boolean; policyId?: string } {
    const rows = this.db
      .prepare(
        `SELECT * FROM expense_policies WHERE workspace_id = ? AND enabled = 1 ORDER BY created_at DESC`,
      )
      .all(workspaceId) as Array<{
      id: string;
      min_amount_cents: number | null;
      max_amount_cents: number | null;
      category: string | null;
      supplier_pattern: string | null;
      require_receipt: number;
      require_approval: number;
    }>;
    const supplier = normalize(input.supplier);
    for (const row of rows) {
      if (row.min_amount_cents != null && input.amountCents < row.min_amount_cents) continue;
      if (row.max_amount_cents != null && input.amountCents > row.max_amount_cents) continue;
      if (row.category && normalize(row.category) !== normalize(input.category)) continue;
      if (row.supplier_pattern && !supplier.includes(normalize(row.supplier_pattern))) continue;
      return {
        requireReceipt: row.require_receipt !== 0,
        requireApproval: row.require_approval !== 0,
        policyId: row.id,
      };
    }
    return { requireReceipt: true, requireApproval: false };
  }

  upsertMissingReceiptTask(input: {
    workspaceId: string;
    chatId?: string;
    userId?: string;
    transactionId?: string;
    nextRunAt?: string;
  }): MissingReceiptTask {
    const ts = this.now();
    const id = randomUUID();
    this.db
      .prepare(
        `INSERT INTO missing_receipt_tasks
         (id, workspace_id, chat_id, user_id, transaction_id, status, attempts, next_run_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'open', 0, ?, ?, ?)`,
      )
      .run(
        id,
        input.workspaceId,
        input.chatId ?? null,
        input.userId ?? null,
        input.transactionId ?? null,
        input.nextRunAt ?? null,
        ts,
        ts,
      );
    return this.getTask(id)!;
  }

  getTask(id: string): MissingReceiptTask | undefined {
    const row = this.db.prepare(`SELECT * FROM missing_receipt_tasks WHERE id = ?`).get(id) as
      | {
          id: string;
          workspace_id: string;
          chat_id: string | null;
          user_id: string | null;
          transaction_id: string | null;
          status: string;
          attempts: number;
          next_run_at: string | null;
          created_at: string;
          updated_at: string;
        }
      | undefined;
    if (!row) return undefined;
    return {
      id: row.id,
      workspaceId: row.workspace_id,
      ...(row.chat_id ? { chatId: row.chat_id } : {}),
      ...(row.user_id ? { userId: row.user_id } : {}),
      ...(row.transaction_id ? { transactionId: row.transaction_id } : {}),
      status: row.status as MissingReceiptTask["status"],
      attempts: row.attempts,
      ...(row.next_run_at ? { nextRunAt: row.next_run_at } : {}),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  listMissingReceiptTasks(
    workspaceId: string,
    status?: MissingReceiptTask["status"],
  ): MissingReceiptTask[] {
    const params: string[] = [workspaceId];
    let where = "workspace_id = ?";
    if (status) {
      where += " AND status = ?";
      params.push(status);
    }
    const rows = this.db
      .prepare(`SELECT id FROM missing_receipt_tasks WHERE ${where} ORDER BY created_at ASC`)
      .all(...params) as Array<{ id: string }>;
    return rows.map((row) => this.getTask(row.id)!).filter(Boolean);
  }

  updateTaskStatus(id: string, status: MissingReceiptTask["status"]): MissingReceiptTask | undefined {
    const ts = this.now();
    const info = this.db
      .prepare(`UPDATE missing_receipt_tasks SET status = ?, updated_at = ? WHERE id = ?`)
      .run(status, ts, id);
    return info.changes > 0 ? this.getTask(id) : undefined;
  }

  stats(workspaceId: string): {
    documents: number;
    needsReview: number;
    autoMatched: number;
    unmatched: number;
    openTasks: number;
  } {
    const rows = this.db
      .prepare(
        `SELECT status, COUNT(*) AS n FROM document_reconciliations WHERE workspace_id = ? GROUP BY status`,
      )
      .all(workspaceId) as Array<{ status: string; n: number }>;
    const count = (status: string): number => rows.find((r) => r.status === status)?.n ?? 0;
    const openTasksRow = this.db
      .prepare(`SELECT COUNT(*) AS n FROM missing_receipt_tasks WHERE workspace_id = ? AND status = 'open'`)
      .get(workspaceId) as { n: number };
    const docs = this.db
      .prepare(`SELECT COUNT(*) AS n FROM document_reconciliations WHERE workspace_id = ?`)
      .get(workspaceId) as { n: number };
    return {
      documents: Number(docs.n),
      needsReview: count("needs_review"),
      autoMatched: count("auto_matched"),
      unmatched: count("unmatched"),
      openTasks: Number(openTasksRow.n),
    };
  }
}

let singleton: ReceiptIntelligenceService | null = null;

export function getReceiptIntelligenceService(): ReceiptIntelligenceService {
  if (!singleton) singleton = new ReceiptIntelligenceService();
  return singleton;
}
