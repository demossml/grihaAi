import path from "node:path";
import type { AgentToolResult, ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { getConfigDir } from "@griha/config";
import {
  ExpenseAddSchema,
  ExpenseListSchema,
  FinanceSummarySchema,
  InvoiceAddSchema,
  InvoiceSetStatusSchema,
  TransactionCategorizeSchema,
  type ExpenseAddParams,
  type ExpenseListParams,
  type FinanceSummaryParams,
  type InvoiceAddParams,
  type InvoiceSetStatusParams,
  type TransactionCategorizeParams,
} from "../../../src/types/index.js";
import {
  categorizeTransaction,
  comparePeriods,
  summarizeExpenses,
} from "../../../src/utils/finance/finance.js";
import { detectDuplicateInvoices } from "../../../src/utils/finance/anomaly-detect.js";
import { FinanceValidationError } from "./FinanceService.js";
import { HybridFinanceService } from "../../../src/services/finance/SharedFinanceService.js";
import { consumeApprovedAction } from "../approval-gate/index.js";
import { AnomalyService } from "../proactive-assistant/AnomalyService.js";
import { getSessionContext } from "../user-rules/context.js";

const FINANCE_DB = path.join(getConfigDir(), "finance.sqlite");
const ANOMALIES_DB = path.join(getConfigDir(), "anomalies.sqlite");

let finance: HybridFinanceService | null = null;
let anomalies: AnomalyService | null = null;

function getFinance(): HybridFinanceService {
  if (!finance) {
    finance = new HybridFinanceService(FINANCE_DB);
    finance.init();
  }
  return finance;
}

function getAnomalies(): AnomalyService {
  if (!anomalies) {
    anomalies = new AnomalyService(ANOMALIES_DB);
    anomalies.init();
  }
  return anomalies;
}

function resolveUserId(ctx: ExtensionContext): string {
  const userId = getSessionContext(ctx.sessionManager.getSessionId())?.userId;
  if (!userId) throw new FinanceValidationError("identity_required", "Session identity is required for finance tools.");
  return userId;
}

function resolveFinanceScope(ctx: ExtensionContext): { scope: "personal" | "chat"; conversationId?: string } {
  const chatId = getSessionContext(ctx.sessionManager.getSessionId())?.chatId;
  if (chatId && Number(chatId) < 0) return { scope: "chat", conversationId: chatId };
  return { scope: "personal" };
}

export default function financeExtension(pi: ExtensionAPI): void {
  pi.on("session_start", () => {
    getFinance();
    getAnomalies();
  });

  pi.on("session_shutdown", () => {
    if (finance) {
      finance.close();
      finance = null;
    }
    if (anomalies) {
      anomalies.close();
      anomalies = null;
    }
  });

  pi.registerTool({
    name: "expense_add",
    label: "Add expense",
    description:
      "Зафиксировать расход (дата, поставщик, сумма, валюта, категория). Сумму/валюту/дату никогда не выдумывай — при неуверенности спроси.",
    parameters: ExpenseAddSchema,
    async execute(
      _toolCallId: string,
      params: ExpenseAddParams,
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<{ id: string }>> {
      const chatId = getSessionContext(ctx.sessionManager.getSessionId())?.chatId;
      const expense = getFinance().addExpenseForSession({
        userId: resolveUserId(ctx),
        ...params,
        ...(chatId ? { chatId } : {}),
      });
      return {
        content: [{ type: "text", text: `Expense ${expense.id} recorded.` }],
        details: { id: expense.id },
      };
    },
  });

  pi.registerTool({
    name: "expense_list",
    label: "List expenses",
    description: "Список расходов (опционально по периоду/категории).",
    parameters: ExpenseListSchema,
    async execute(
      _toolCallId: string,
      params: ExpenseListParams,
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<{ expenses: unknown[] }>> {
      const expenses = getFinance().listExpenses(resolveUserId(ctx), {
        from: params.from,
        to: params.to,
        category: params.category,
        ...resolveFinanceScope(ctx),
      });
      const text =
        expenses.length === 0
          ? "Расходов нет."
          : expenses.map((e) => `- ${e.date} ${e.vendor} ${e.amount} ${e.currency}${e.category ? ` [${e.category}]` : ""}`).join("\n");
      return { content: [{ type: "text", text }], details: { expenses } };
    },
  });

  pi.registerTool({
    name: "transaction_categorize",
    label: "Categorize transaction",
    description:
      "Определить категорию транзакции: сначала история подтверждённых категорий, затем — уточнение у пользователя. Похожие названия не наследуют категорию автоматически.",
    parameters: TransactionCategorizeSchema,
    async execute(
      _toolCallId: string,
      params: TransactionCategorizeParams,
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<{ category?: string; needsConfirmation: boolean; reason: string }>> {
      const history = getFinance().vendorHistory(resolveUserId(ctx));
      const result = categorizeTransaction(params.vendor, history);
      return {
        content: [
          {
            type: "text",
            text: result.category
              ? `${result.needsConfirmation ? "Предполагаемая" : "Категория"}: ${result.category} (${result.reason})`
              : `Категория неизвестна — спроси пользователя (${result.reason})`,
          },
        ],
        details: {
          category: result.category,
          needsConfirmation: result.needsConfirmation,
          reason: result.reason,
        },
      };
    },
  });

  pi.registerTool({
    name: "invoice_add",
    label: "Add invoice",
    description: "Зафиксировать счёт (номер, сумма, валюта, due date).",
    parameters: InvoiceAddSchema,
    async execute(
      _toolCallId: string,
      params: InvoiceAddParams,
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<{ id: string }>> {
      const invoice = getFinance().addInvoice({ userId: resolveUserId(ctx), ...params, ...resolveFinanceScope(ctx) });
      return {
        content: [{ type: "text", text: `Invoice ${invoice.number} (${invoice.id}) created.` }],
        details: { id: invoice.id },
      };
    },
  });

  pi.registerTool({
    name: "invoice_list",
    label: "List invoices",
    description: "Список счетов (статусы обновляются автоматически по due date).",
    parameters: FinanceSummarySchema,
    async execute(
      _toolCallId: string,
      _params: FinanceSummaryParams,
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<{ invoices: unknown[] }>> {
      const userId = resolveUserId(ctx);
      getFinance().refreshInvoiceStatuses(new Date(), userId);
      const invoices = getFinance().listInvoices(userId, resolveFinanceScope(ctx));
      const text =
        invoices.length === 0
          ? "Счетов нет."
          : invoices.map((i) => `- [${i.status}] ${i.number} ${i.amount} ${i.currency}${i.dueDate ? ` (до ${i.dueDate.slice(0, 10)})` : ""}`).join("\n");
      return { content: [{ type: "text", text }], details: { invoices } };
    },
  });

  pi.registerTool({
    name: "invoice_set_status",
    label: "Set invoice status",
    description:
      "Изменить статус счёта. Статус paid — финансовое действие и требует approval policy.",
    parameters: InvoiceSetStatusSchema,
    async execute(
      _toolCallId: string,
      params: InvoiceSetStatusParams,
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<{ updated: boolean; approvalRequired?: boolean }>> {
      const userId = resolveUserId(ctx);
      const invoice = getFinance().getInvoice(params.id, userId);
      if (!invoice) {
        return { content: [{ type: "text", text: "Invoice not found." }], details: { updated: false } };
      }
      if (params.status === "paid" || params.status === "cancelled") {
        if (!params.approvalId) {
          return {
            content: [{ type: "text", text: `Смена статуса на ${params.status} требует подтверждения. Создай approval_required с action="invoice.${params.status === "paid" ? "pay" : "cancel"}" и передай approvalId после одобрения пользователем.` }],
            details: { updated: false, approvalRequired: true },
          };
        }
        const action = params.status === "paid" ? "invoice.pay" : "invoice.cancel";
        const approval = consumeApprovedAction(params.approvalId, userId, {
          action,
          args: { invoiceId: invoice.id, amount: invoice.amount, currency: invoice.currency, status: params.status },
        });
        if (!approval.ok) {
          return {
            content: [{ type: "text", text: `Подтверждение не принято (${approval.code ?? "NOT_APPROVED"}).` }],
            details: { updated: false, approvalRequired: true },
          };
        }
      }
      const updated = getFinance().setInvoiceStatus(params.id, userId, params.status);
      return {
        content: [{ type: "text", text: updated ? `Invoice ${params.status}.` : "Invoice not found." }],
        details: { updated: Boolean(updated) },
      };
    },
  });

  pi.registerTool({
    name: "finance_summary",
    label: "Finance summary",
    description:
      "Детерминированная агрегация расходов: total, по категориям, по поставщикам, сравнение с прошлым периодом.",
    parameters: FinanceSummarySchema,
    async execute(
      _toolCallId: string,
      params: FinanceSummaryParams,
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<{ summary: unknown; comparison?: unknown }>> {
      const userId = resolveUserId(ctx);
      const service = getFinance();

      // Refresh derived invoice statuses before anomalies and summaries.
      service.refreshInvoiceStatuses(new Date(), userId);
      const invoices = service.listInvoices(userId);
      getAnomalies().record(
        detectDuplicateInvoices(
          invoices.map((i) => ({ id: i.id, vendor: i.vendor, amount: i.amount, currency: i.currency, date: i.dueDate })),
        ),
      );
      const overdue = invoices
        .filter((i) => i.status === "overdue")
        .map((i) => ({
          userId,
          type: "invoice_overdue",
          severity: "critical" as const,
          explanation: `Счёт просрочен: ${i.number} ${i.amount} ${i.currency}`,
          evidence: { invoiceId: i.id },
        }));
      getAnomalies().record(overdue);

      const expenses = service.listExpenses(userId, { from: params.from, to: params.to, ...resolveFinanceScope(ctx) });
      const summary = summarizeExpenses(expenses);

      // Comparison with the previous period of equal length (single-currency only).
      let comparison;
      if (params.from && params.to && !summary.mixedCurrencies) {
        const from = new Date(params.from).getTime();
        const to = new Date(params.to).getTime();
        if (Number.isFinite(from) && Number.isFinite(to)) {
          const length = to - from;
          const prevFrom = new Date(from - length).toISOString();
          const prevTo = new Date(to - length).toISOString();
          const previous = summarizeExpenses(service.listExpenses(userId, { from: prevFrom, to: prevTo }));
          comparison = comparePeriods(summary.total, previous.total);
        }
      }

      const currencyLines = Object.entries(summary.byCurrency).map(([currency, bucket]) => {
        const categories = Object.entries(bucket.byCategory).map(([key, value]) => `  - ${key}: ${value} ${currency}`).join("\n");
        return `Итого ${currency}: ${bucket.total} (${bucket.count})\n${categories}`;
      });
      const text = currencyLines.length > 0 ? currencyLines.join("\n") : "Расходов нет.";
      return {
        content: [{ type: "text", text }],
        details: { summary, comparison },
      };
    },
  });
}
