/**
 * R5 — явная запись расхода «Гриша, запиши …» (без LLM).
 * paymentPurpose из фиксированного словаря; needsReview=false (явное поручение).
 * Пишет в существующий expense_documents (тот же источник, что у отчётов).
 */
import { randomUUID } from "node:crypto";
import type { DocumentsRepository } from "../documents/DocumentsRepository.js";
import type { ExpenseDocument } from "../documents/types.js";

export const PAYMENT_PURPOSES = [
  "materials",
  "equipment",
  "services",
  "rent",
  "utilities",
  "taxes",
  "collection",
  "salary",
  "household",
  "transport",
  "repair",
  "advertising",
  "refund",
  "accountable",
  "other",
] as const;

export type PaymentPurpose = (typeof PAYMENT_PURPOSES)[number];

export function isPaymentPurpose(v: string): v is PaymentPurpose {
  return (PAYMENT_PURPOSES as readonly string[]).includes(v);
}

/** Нормализовать ввод: неизвестное значение → "other". */
export function normalizePaymentPurpose(v: string | undefined): PaymentPurpose {
  if (v && isPaymentPurpose(v)) return v;
  return "other";
}

export interface SecretaryRecordExpenseInput {
  chatId: string;
  amount?: number;
  currency?: string;
  supplier?: string;
  paymentPurpose: string;
  note?: string;
  sourceMessageId?: string;
  docDate?: string; // YYYY-MM-DD; default — сегодня
  needsReview?: boolean;
}

export async function recordSecretaryExpense(
  repo: DocumentsRepository,
  input: SecretaryRecordExpenseInput,
  fromUserId?: string,
): Promise<ExpenseDocument> {
  if (input.amount !== undefined && (!Number.isFinite(input.amount) || input.amount <= 0)) {
    throw new Error("Expense amount must be a positive finite number.");
  }
  const currencyRaw = (input.currency || "RUB").trim().toUpperCase();
  const currency = currencyRaw === "₽" ? "RUB" : currencyRaw === "$" ? "USD" : currencyRaw === "€" ? "EUR" : currencyRaw;
  if (!/^[A-Z]{3}$/.test(currency)) throw new Error("Expense currency must be a 3-letter ISO code.");
  const now = new Date().toISOString();
  const docDate = input.docDate ?? now.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(docDate) || Number.isNaN(new Date(docDate).getTime())) {
    throw new Error("Expense date must be YYYY-MM-DD.");
  }
  if (input.sourceMessageId) {
    const existing = await repo.findByMessageId(input.chatId, input.sourceMessageId);
    if (existing) return existing;
  }
  const doc: ExpenseDocument = {
    id: randomUUID(),
    chatId: input.chatId,
    messageId: input.sourceMessageId,
    fromUserId,
    kind: "unknown", // ручная запись, не распознанный документ
    docDate,
    supplier: input.supplier?.trim() || undefined,
    total: input.amount,
    currency,
    rawText: input.note,
    paymentPurpose: normalizePaymentPurpose(input.paymentPurpose),
    confidence: 1,
    needsReview: input.needsReview ?? false,
    source: "secretary",
    createdAt: now,
    updatedAt: now,
  };
  return repo.insert(doc);
}
