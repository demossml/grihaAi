import Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import type { Expense, Invoice, InvoiceStatus } from "../../../src/types/index.js";

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS expenses (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL,
  date           TEXT NOT NULL,
  vendor         TEXT NOT NULL,
  amount         REAL NOT NULL,
  currency       TEXT NOT NULL,
  category       TEXT,
  payment_method TEXT,
  document_id    TEXT,
  confidence     REAL NOT NULL DEFAULT 1,
  source         TEXT NOT NULL DEFAULT 'manual',
  created_at     TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS invoices (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  number     TEXT NOT NULL,
  vendor     TEXT,
  amount     REAL NOT NULL,
  currency   TEXT NOT NULL,
  due_date   TEXT,
  status     TEXT NOT NULL DEFAULT 'draft',
  contact_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_expenses_user ON expenses(user_id);
CREATE INDEX IF NOT EXISTS idx_expenses_date ON expenses(date);
CREATE INDEX IF NOT EXISTS idx_invoices_user_status ON invoices(user_id, status);
`;

interface ExpenseRow {
  id: string;
  user_id: string;
  date: string;
  vendor: string;
  amount: number;
  currency: string;
  category: string | null;
  payment_method: string | null;
  document_id: string | null;
  confidence: number;
  source: string;
  created_at: string;
}

interface InvoiceRow {
  id: string;
  user_id: string;
  number: string;
  vendor: string | null;
  amount: number;
  currency: string;
  due_date: string | null;
  status: string;
  contact_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface ExpenseAddInput {
  userId: string;
  date: string;
  vendor: string;
  amount: number;
  currency: string;
  category?: string;
  paymentMethod?: string;
  documentId?: string;
  confidence?: number;
  source?: Expense["source"];
  sourceKey?: string;
  scope?: "personal" | "chat" | "workspace";
  conversationId?: string;
}

export interface InvoiceAddInput {
  userId: string;
  number: string;
  vendor?: string;
  amount: number;
  currency: string;
  dueDate?: string;
  contactId?: string;
  sourceKey?: string;
  scope?: "personal" | "chat" | "workspace";
  conversationId?: string;
}

export class FinanceValidationError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "FinanceValidationError";
    this.code = code;
  }
}

const TERMINAL_INVOICE: Set<InvoiceStatus> = new Set(["paid", "cancelled"]);
const INVOICE_TRANSITIONS: Record<InvoiceStatus, readonly InvoiceStatus[]> = {
  draft: ["sent", "cancelled"],
  sent: ["due", "overdue", "paid", "cancelled"],
  due: ["sent", "overdue", "paid", "cancelled"],
  overdue: ["sent", "due", "paid", "cancelled"],
  paid: [],
  cancelled: [],
};

export function normalizeCurrencyCode(raw: string): string {
  const token = raw.trim().toUpperCase();
  if (token === "₽") return "RUB";
  if (token === "$") return "USD";
  if (token === "€") return "EUR";
  if (!/^[A-Z]{3}$/.test(token)) {
    throw new FinanceValidationError("invalid_currency", "Currency must be a 3-letter ISO code (RUB, USD, EUR).");
  }
  return token;
}

export function validatePositiveAmount(amount: number): number {
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new FinanceValidationError("invalid_amount", "Amount must be a positive finite number.");
  }
  const roundedMinor = Math.round(amount * 100);
  if (!Number.isFinite(roundedMinor) || roundedMinor <= 0) {
    throw new FinanceValidationError("invalid_amount", "Amount must be at least 0.01.");
  }
  return roundedMinor / 100;
}

export function validateFinanceDate(raw: string, field: string, required: boolean): string | undefined {
  const value = raw.trim();
  if (!value) {
    if (required) throw new FinanceValidationError("invalid_date", `${field} is required.`);
    return undefined;
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:T.*)?$/.exec(value);
  if (!match) {
    throw new FinanceValidationError("invalid_date", `${field} must be an ISO date (YYYY-MM-DD or ISO timestamp).`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const calendar = new Date(Date.UTC(year, month - 1, day));
  if (calendar.getUTCFullYear() !== year || calendar.getUTCMonth() !== month - 1 || calendar.getUTCDate() !== day) {
    throw new FinanceValidationError("invalid_date", `${field} is not a valid calendar date.`);
  }
  return `${match[1]}-${match[2]}-${match[3]}`;
}

function rowToExpense(row: ExpenseRow): Expense {
  return {
    id: row.id,
    userId: row.user_id,
    date: row.date,
    vendor: row.vendor,
    amount: row.amount,
    currency: row.currency,
    category: row.category ?? undefined,
    paymentMethod: row.payment_method ?? undefined,
    documentId: row.document_id ?? undefined,
    confidence: row.confidence,
    source: row.source as Expense["source"],
    createdAt: row.created_at,
  };
}

function rowToInvoice(row: InvoiceRow): Invoice {
  return {
    id: row.id,
    userId: row.user_id,
    number: row.number,
    vendor: row.vendor ?? undefined,
    amount: row.amount,
    currency: row.currency,
    dueDate: row.due_date ?? undefined,
    status: row.status as InvoiceStatus,
    contactId: row.contact_id ?? undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** Derive due/overdue from the due date (terminal statuses are sticky). */
export function deriveInvoiceStatus(current: InvoiceStatus, dueDate: string | undefined, now: Date): InvoiceStatus {
  if (TERMINAL_INVOICE.has(current)) return current;
  if (!dueDate || current === "draft") return current;
  const due = new Date(dueDate).getTime();
  if (Number.isNaN(due)) return current;
  if (due <= now.getTime()) return "overdue";
  return "sent";
}

/** Deterministic SQLite store for expenses and invoices. */
export class FinanceService {
  private db: Database.Database | null = null;

  constructor(private readonly dbPath: string) {}

  private requireDb(): Database.Database {
    if (!this.db) throw new Error("FinanceService not initialized — call init() first");
    return this.db;
  }

  init(): void {
    if (this.db) this.db.close();
    this.db = new Database(this.dbPath);
    this.db.pragma("journal_mode = WAL");
    this.db.exec(SCHEMA_SQL);
  }

  close(): void {
    if (this.db) {
      this.db.close();
      this.db = null;
    }
  }

  addExpense(input: ExpenseAddInput): Expense {
    const userId = input.userId.trim();
    const vendor = input.vendor.trim();
    if (!userId) throw new FinanceValidationError("invalid_user", "User id is required.");
    if (!vendor) throw new FinanceValidationError("invalid_vendor", "Vendor is required.");
    const amount = validatePositiveAmount(input.amount);
    const currency = normalizeCurrencyCode(input.currency);
    const date = validateFinanceDate(input.date, "date", true)!;
    const db = this.requireDb();
    const id = randomUUID();
    db.prepare(
      `INSERT INTO expenses
       (id, user_id, date, vendor, amount, currency, category, payment_method, document_id, confidence, source, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      userId,
      date,
      vendor,
      amount,
      currency,
      input.category?.trim() || null,
      input.paymentMethod?.trim() || null,
      input.documentId ?? null,
      input.confidence ?? 1,
      input.source ?? "manual",
      new Date().toISOString(),
    );
    return this.getExpense(id, userId)!;
  }

  getExpense(id: string, userId: string): Expense | undefined {
    const row = this.requireDb().prepare(`SELECT * FROM expenses WHERE id = ? AND user_id = ?`).get(id, userId) as
      | ExpenseRow
      | undefined;
    return row ? rowToExpense(row) : undefined;
  }

  listExpenses(userId: string, options?: { from?: string; to?: string; category?: string; scope?: "personal" | "chat" | "workspace"; conversationId?: string }): Expense[] {
    const db = this.requireDb();
    let sql = `SELECT * FROM expenses WHERE user_id = ?`;
    const params: unknown[] = [userId];
    if (options?.from) {
      sql += ` AND date >= ?`;
      params.push(options.from);
    }
    if (options?.to) {
      sql += ` AND date <= ?`;
      params.push(options.to);
    }
    if (options?.category) {
      sql += ` AND category = ?`;
      params.push(options.category);
    }
    sql += ` ORDER BY date ASC`;
    return (db.prepare(sql).all(...params) as ExpenseRow[]).map(rowToExpense);
  }

  /** Vendor→category history from past confirmed expenses (for categorization). */
  vendorHistory(userId: string): Array<{ vendor: string; category: string }> {
    const rows = this.requireDb()
      .prepare(`SELECT DISTINCT vendor, category FROM expenses WHERE user_id = ? AND category IS NOT NULL`)
      .all(userId) as Array<{ vendor: string; category: string }>;
    return rows;
  }

  addInvoice(input: InvoiceAddInput): Invoice {
    const userId = input.userId.trim();
    const number = input.number.trim();
    if (!userId) throw new FinanceValidationError("invalid_user", "User id is required.");
    if (!number) throw new FinanceValidationError("invalid_number", "Invoice number is required.");
    const amount = validatePositiveAmount(input.amount);
    const currency = normalizeCurrencyCode(input.currency);
    const dueDate = validateFinanceDate(input.dueDate ?? "", "dueDate", false);
    const now = new Date();
    const id = randomUUID();
    const nowIso = now.toISOString();
    const status = dueDate ? deriveInvoiceStatus("sent", dueDate, now) : "draft";
    this.requireDb()
      .prepare(
        `INSERT INTO invoices (id, user_id, number, vendor, amount, currency, due_date, status, contact_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        userId,
        number,
        input.vendor?.trim() || null,
        amount,
        currency,
        dueDate ?? null,
        status,
        input.contactId ?? null,
        nowIso,
        nowIso,
      );
    return this.getInvoice(id, userId)!;
  }

  getInvoice(id: string, userId: string): Invoice | undefined {
    const row = this.requireDb().prepare(`SELECT * FROM invoices WHERE id = ? AND user_id = ?`).get(id, userId) as
      | InvoiceRow
      | undefined;
    return row ? rowToInvoice(row) : undefined;
  }

  listInvoices(userId: string, options?: { status?: InvoiceStatus }): Invoice[] {
    const db = this.requireDb();
    const rows = options?.status
      ? (db
          .prepare(`SELECT * FROM invoices WHERE user_id = ? AND status = ? ORDER BY created_at ASC`)
          .all(userId, options.status) as InvoiceRow[])
      : (db
          .prepare(`SELECT * FROM invoices WHERE user_id = ? ORDER BY created_at ASC`)
          .all(userId) as InvoiceRow[]);
    return rows.map(rowToInvoice);
  }

  setInvoiceStatus(id: string, userId: string, status: InvoiceStatus): Invoice | undefined {
    const existing = this.getInvoice(id, userId);
    if (!existing) return undefined;
    if (existing.status !== status && !INVOICE_TRANSITIONS[existing.status].includes(status)) {
      throw new FinanceValidationError("invalid_invoice_transition", `Cannot change invoice from ${existing.status} to ${status}.`);
    }
    this.requireDb()
      .prepare(`UPDATE invoices SET status = ?, updated_at = ? WHERE id = ? AND user_id = ?`)
      .run(status, new Date().toISOString(), id, userId);
    return this.getInvoice(id, userId);
  }

  /** Re-derive due/overdue for non-terminal invoices. Returns count changed. */
  refreshInvoiceStatuses(now: Date = new Date(), userId?: string): number {
    const db = this.requireDb();
    const rows = (userId
      ? db.prepare(`SELECT * FROM invoices WHERE user_id = ?`).all(userId)
      : db.prepare(`SELECT * FROM invoices`).all()) as InvoiceRow[];
    let changed = 0;
    for (const row of rows) {
      const current = row.status as InvoiceStatus;
      const next = deriveInvoiceStatus(current, row.due_date ?? undefined, now);
      if (next !== current) {
        db.prepare(`UPDATE invoices SET status = ?, updated_at = ? WHERE id = ? AND user_id = ?`).run(
          next,
          now.toISOString(),
          row.id,
          row.user_id,
        );
        changed++;
      }
    }
    return changed;
  }
}
