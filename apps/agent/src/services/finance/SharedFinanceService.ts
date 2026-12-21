import { canonicalStoreMode, isCanonicalStrict, openSharedSecretaryUser } from "../memory/SecretaryMemoryBridge.js";

export class CanonicalFinanceMappingError extends Error {
  readonly code = "canonical_user_unmapped";
  constructor(userId: string) {
    super(`Canonical finance is enforced but telegram user "${userId}" is not mapped to secretary.sqlite`);
    this.name = "CanonicalFinanceMappingError";
  }
}
import { FinanceService, type ExpenseAddInput, type InvoiceAddInput } from "../../../.pi/extensions/finance/FinanceService.js";
import type { Expense, Invoice, InvoiceStatus } from "../../../src/types/index.js";

function normalizeExpenseSource(source: string): Expense["source"] {
  if (source === "ocr" || source === "voice" || source === "manual") return source;
  return "manual";
}

function mapExpense(record: { id: string; userId: string; date: string; vendor: string; amount: number; currency: string; category?: string; paymentMethod?: string; source: string; confidence: number; createdAt: string }, publicUserId: string): Expense {
  return {
    id: record.id,
    userId: publicUserId,
    date: record.date,
    vendor: record.vendor,
    amount: record.amount,
    currency: record.currency,
    ...(record.category ? { category: record.category } : {}),
    ...(record.paymentMethod ? { paymentMethod: record.paymentMethod } : {}),
    confidence: record.confidence,
    source: normalizeExpenseSource(record.source),
    createdAt: record.createdAt,
  };
}

function mapInvoice(record: { id: string; userId: string; number: string; vendor?: string; amount: number; currency: string; dueDate?: string; status: InvoiceStatus; createdAt: string; updatedAt: string }, publicUserId: string): Invoice {
  return {
    id: record.id,
    userId: publicUserId,
    number: record.number,
    ...(record.vendor ? { vendor: record.vendor } : {}),
    amount: record.amount,
    currency: record.currency,
    ...(record.dueDate ? { dueDate: record.dueDate } : {}),
    status: record.status,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

export class SharedFinanceBackend {
  constructor(private readonly shared: NonNullable<ReturnType<typeof openSharedSecretaryUser>>, private readonly publicUserId: string) {}

  addExpense(input: ExpenseAddInput): Expense {
    const record = this.shared.store.addFinanceExpense({
      tenantId: this.shared.user.tenantId,
      userId: this.shared.user.id,
      date: input.date,
      vendor: input.vendor,
      amount: input.amount,
      currency: input.currency,
      ...(input.category ? { category: input.category } : {}),
      ...(input.paymentMethod ? { paymentMethod: input.paymentMethod } : {}),
      source: input.source ?? "telegram",
      ...(input.sourceKey ? { sourceKey: input.sourceKey } : {}),
      ...(input.scope ? { scope: input.scope } : {}),
      ...(input.conversationId ? { conversationId: input.conversationId } : {}),
      ...(input.confidence !== undefined ? { confidence: input.confidence } : {}),
    });
    return mapExpense(record, this.publicUserId);
  }

  listExpenses(userId: string, options?: { from?: string; to?: string; category?: string; scope?: "personal" | "chat" | "workspace"; conversationId?: string }): Expense[] {
    return this.shared.store
      .listFinanceExpenses(this.shared.user.tenantId, this.shared.user.id, options ?? {})
      .map((record) => mapExpense(record, userId));
  }

  vendorHistory(userId: string): Array<{ vendor: string; category: string }> {
    const seen = new Set<string>();
    const result: Array<{ vendor: string; category: string }> = [];
    for (const expense of this.listExpenses(userId)) {
      if (!expense.category) continue;
      const key = `${expense.vendor}::${expense.category}`;
      if (seen.has(key)) continue;
      seen.add(key);
      result.push({ vendor: expense.vendor, category: expense.category });
    }
    return result;
  }

  addInvoice(input: InvoiceAddInput): Invoice {
    const record = this.shared.store.addFinanceInvoice({
      tenantId: this.shared.user.tenantId,
      userId: this.shared.user.id,
      number: input.number,
      amount: input.amount,
      currency: input.currency,
      ...(input.vendor ? { vendor: input.vendor } : {}),
      ...(input.dueDate ? { dueDate: input.dueDate } : {}),
      ...(input.scope ? { scope: input.scope } : {}),
      ...(input.conversationId ? { conversationId: input.conversationId } : {}),
    });
    return mapInvoice(record, input.userId);
  }

  getInvoice(id: string, userId: string): Invoice | undefined {
    const record = this.shared.store.getFinanceInvoice(id, this.shared.user.tenantId, this.shared.user.id);
    return record ? mapInvoice(record, userId) : undefined;
  }

  listInvoices(
    userId: string,
    options?: { status?: InvoiceStatus; scope?: "personal" | "chat" | "workspace"; conversationId?: string },
  ): Invoice[] {
    return this.shared.store
      .listFinanceInvoices(this.shared.user.tenantId, this.shared.user.id, options?.status, options)
      .map((record) => mapInvoice(record, userId));
  }

  setInvoiceStatus(id: string, userId: string, status: InvoiceStatus): Invoice | undefined {
    const record = this.shared.store.setFinanceInvoiceStatus(id, this.shared.user.tenantId, this.shared.user.id, status);
    return record ? mapInvoice(record, userId) : undefined;
  }

  refreshInvoiceStatuses(now: Date = new Date(), userId?: string): number {
    if (!userId) return this.shared.store.refreshFinanceInvoiceStatuses(this.shared.user.tenantId, this.shared.user.id, now);
    return this.shared.store.refreshFinanceInvoiceStatuses(this.shared.user.tenantId, this.shared.user.id, now);
  }
}

/**
 * Finance facade for Telegram tools: production users with a secretary profile
 * use the canonical secretary ledger; legacy installs keep finance.sqlite.
 */
export class HybridFinanceService {
  private legacy!: FinanceService;

  constructor(private readonly legacyDbPath: string) {}

  init(): void {
    this.legacy = new FinanceService(this.legacyDbPath);
    this.legacy.init();
  }

  close(): void {
    this.legacy?.close();
  }

  private withShared<T>(userId: string, legacyCall: (legacy: FinanceService) => T, sharedCall: (backend: SharedFinanceBackend) => T): T {
    if (canonicalStoreMode(process.env, "GRIHA_CANONICAL_FINANCE") !== "enforce") return legacyCall(this.legacy);
    const shared = openSharedSecretaryUser(userId);
    if (!shared) {
      if (isCanonicalStrict()) throw new CanonicalFinanceMappingError(userId);
      return legacyCall(this.legacy);
    }
    try {
      return sharedCall(new SharedFinanceBackend(shared, userId));
    } finally {
      shared.store.close();
    }
  }

  addExpense(input: ExpenseAddInput): Expense {
    return this.withShared(input.userId, (legacy) => legacy.addExpense(input), (shared) => shared.addExpense(input));
  }

  /** Canonical entry point for Telegram tools: chat/group scope is derived from the session chat. */
  addExpenseForSession(input: ExpenseAddInput & { chatId?: string }): Expense {
    const scope = input.scope ?? (input.chatId && Number(input.chatId) < 0 ? "chat" : "personal");
    return this.addExpense({
      ...input,
      scope,
      ...(scope === "chat" && input.chatId ? { conversationId: input.chatId } : {}),
    });
  }

  listExpenses(userId: string, options?: { from?: string; to?: string; category?: string; scope?: "personal" | "chat" | "workspace"; conversationId?: string }): Expense[] {
    return this.withShared(userId, (legacy) => legacy.listExpenses(userId, options), (shared) => shared.listExpenses(userId, options));
  }

  vendorHistory(userId: string): Array<{ vendor: string; category: string }> {
    return this.withShared(userId, (legacy) => legacy.vendorHistory(userId), (shared) => shared.vendorHistory(userId));
  }

  addInvoice(input: InvoiceAddInput): Invoice {
    return this.withShared(input.userId, (legacy) => legacy.addInvoice(input), (shared) => shared.addInvoice(input));
  }

  getInvoice(id: string, userId: string): Invoice | undefined {
    return this.withShared(userId, (legacy) => legacy.getInvoice(id, userId), (shared) => shared.getInvoice(id, userId));
  }

  listInvoices(
    userId: string,
    options?: { status?: InvoiceStatus; scope?: "personal" | "chat" | "workspace"; conversationId?: string },
  ): Invoice[] {
    return this.withShared(userId, (legacy) => legacy.listInvoices(userId, options), (shared) => shared.listInvoices(userId, options));
  }

  setInvoiceStatus(id: string, userId: string, status: InvoiceStatus): Invoice | undefined {
    return this.withShared(userId, (legacy) => legacy.setInvoiceStatus(id, userId, status), (shared) => shared.setInvoiceStatus(id, userId, status));
  }

  refreshInvoiceStatuses(now: Date = new Date(), userId?: string): number {
    if (!userId) return this.legacy.refreshInvoiceStatuses(now);
    return this.withShared(userId, (legacy) => legacy.refreshInvoiceStatuses(now, userId), (shared) => shared.refreshInvoiceStatuses(now, userId));
  }
}
