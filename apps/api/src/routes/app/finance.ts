import { Hono } from "hono";
import { z } from "zod";
import { actionHash, type FinanceExpenseRecord, type FinanceInvoiceRecord, type User } from "@griha/secretary-core";
import type { SecretaryStore } from "@griha/secretary-data";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";

const ExpenseCreate = z.object({
  date: z.string(),
  vendor: z.string().trim().min(1).max(200),
  amount: z.number().positive(),
  currency: z.string().trim().min(1).max(8),
  category: z.string().max(80).optional(),
  paymentMethod: z.string().max(80).optional(),
  conversationId: z.string().min(1).optional(),
  scope: z.enum(["personal", "chat", "workspace"]).optional(),
});
const InvoiceCreate = z.object({
  number: z.string().trim().min(1).max(120),
  vendor: z.string().max(200).optional(),
  amount: z.number().positive(),
  currency: z.string().trim().min(1).max(8),
  dueDate: z.string().optional(),
  conversationId: z.string().min(1).optional(),
  scope: z.enum(["personal", "chat", "workspace"]).optional(),
});
const InvoiceStatusPatch = z.object({
  status: z.enum(["draft", "sent", "due", "overdue", "paid", "cancelled"]),
  approvalId: z.string().optional(),
});

function financeError(error: unknown): Response | null {
  if (error instanceof Error && /Finance |Finance amount|Finance currency|Finance date|Finance invoice|Cannot change invoice/.test(error.message)) {
    return new Response(JSON.stringify({ ok: false, error: "validation_error", details: { message: error.message } }), {
      status: 400,
      headers: { "content-type": "application/json" },
    });
  }
  return null;
}

function optionalQuery(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

export function financeInvoiceStatusActionHash(input: {
  userId: string;
  invoiceId: string;
  status: FinanceInvoiceRecord["status"];
}): string {
  return actionHash({
    tool: "finance.invoice.status",
    userId: input.userId,
    invoiceId: input.invoiceId,
    status: input.status,
  });
}

function resolveFinanceScope(
  store: SecretaryStore,
  user: User,
  scopeRaw: string | undefined,
  conversationIdRaw: string | undefined,
): { scope: FinanceExpenseRecord["scope"]; conversationId?: string } {
  const scope = scopeRaw === "personal" || scopeRaw === "chat" || scopeRaw === "workspace" ? scopeRaw : "personal";
  if (scope === "personal") return { scope };
  const conversationId = conversationIdRaw?.trim();
  if (!conversationId) throw new AppError(400, "conversation_id_required");
  if (!store.canAccessConversation(conversationId, user.tenantId, user.id)) {
    throw new AppError(403, "conversation_forbidden");
  }
  return { scope, conversationId };
}

export function createFinanceRoutes(store: SecretaryStore): Hono {
  const app = new Hono();

  app.get("/expenses", (c) => {
    try {
      const user = appUser(c);
      const scope = resolveFinanceScope(store, user, c.req.query("scope"), c.req.query("conversationId"));
      const items = store.listFinanceExpenses(user.tenantId, user.id, {
        ...(optionalQuery(c.req.query("from")) ? { from: optionalQuery(c.req.query("from")) } : {}),
        ...(optionalQuery(c.req.query("to")) ? { to: optionalQuery(c.req.query("to")) } : {}),
        ...(optionalQuery(c.req.query("category")) ? { category: optionalQuery(c.req.query("category")) } : {}),
        ...scope,
      });
      return c.json({ ok: true, items });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/expenses", async (c) => {
    try {
      const user = appUser(c);
      const parsed = ExpenseCreate.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const scope = resolveFinanceScope(store, user, parsed.data.scope, parsed.data.conversationId);
      const expense = store.addFinanceExpense({
        tenantId: user.tenantId,
        userId: user.id,
        ...parsed.data,
        ...scope,
      });
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "finance.expense.add", targetType: "finance_expense", targetId: expense.id, meta: { currency: expense.currency, amountMinor: expense.amountMinor } });
      return c.json({ ok: true, expense }, 201);
    } catch (error) {
      const mapped = financeError(error);
      if (mapped) return mapped;
      return appErrorResponse(error);
    }
  });

  app.get("/summary", (c) => {
    try {
      const user = appUser(c);
      const scope = resolveFinanceScope(store, user, c.req.query("scope"), c.req.query("conversationId"));
      const totals = store.summarizeFinanceExpenses(user.tenantId, user.id, {
        ...(optionalQuery(c.req.query("from")) ? { from: optionalQuery(c.req.query("from")) } : {}),
        ...(optionalQuery(c.req.query("to")) ? { to: optionalQuery(c.req.query("to")) } : {}),
        ...scope,
      });
      return c.json({ ok: true, byCurrency: totals, mixedCurrencies: totals.length > 1 });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/invoices", (c) => {
    try {
      const user = appUser(c);
      store.refreshFinanceInvoiceStatuses(user.tenantId, user.id);
      const scope = resolveFinanceScope(store, user, c.req.query("scope"), c.req.query("conversationId"));
      const status = c.req.query("status");
      const allowed: FinanceInvoiceRecord["status"][] = ["draft", "sent", "due", "overdue", "paid", "cancelled"];
      const filter = allowed.includes(status as FinanceInvoiceRecord["status"]) ? (status as FinanceInvoiceRecord["status"]) : undefined;
      return c.json({ ok: true, invoices: store.listFinanceInvoices(user.tenantId, user.id, filter, scope) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/invoices", async (c) => {
    try {
      const user = appUser(c);
      const parsed = InvoiceCreate.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const scope = resolveFinanceScope(store, user, parsed.data.scope, parsed.data.conversationId);
      const invoice = store.addFinanceInvoice({ tenantId: user.tenantId, userId: user.id, ...parsed.data, ...scope });
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "finance.invoice.add", targetType: "finance_invoice", targetId: invoice.id });
      return c.json({ ok: true, invoice }, 201);
    } catch (error) {
      const mapped = financeError(error);
      if (mapped) return mapped;
      return appErrorResponse(error);
    }
  });

  app.patch("/invoices/:id/status", async (c) => {
    try {
      const user = appUser(c);
      const parsed = InvoiceStatusPatch.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const current = store.getFinanceInvoice(c.req.param("id"), user.tenantId, user.id);
      if (!current) throw new AppError(404, "invoice_not_found");
      if (parsed.data.status === "paid" || parsed.data.status === "cancelled") {
        if (!parsed.data.approvalId) throw new AppError(409, "approval_required");
        const approval = store.getApproval(parsed.data.approvalId);
        if (!approval || approval.tenantId !== user.tenantId || approval.userId !== user.id || approval.status !== "approved" || approval.toolName !== "finance.invoice.status") {
          throw new AppError(403, "approval_invalid");
        }
        const expectedHash = financeInvoiceStatusActionHash({
          userId: user.id,
          invoiceId: current.id,
          status: parsed.data.status,
        });
        if (!store.consumeApproval(approval.id, expectedHash)) throw new AppError(409, "approval_not_consumable");
      }
      const invoice = store.setFinanceInvoiceStatus(current.id, user.tenantId, user.id, parsed.data.status);
      if (!invoice) throw new AppError(404, "invoice_not_found");
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "finance.invoice.status", targetType: "finance_invoice", targetId: invoice.id, meta: { status: invoice.status } });
      return c.json({ ok: true, invoice });
    } catch (error) {
      const mapped = financeError(error);
      if (mapped) return mapped;
      return appErrorResponse(error);
    }
  });

  return app;
}
