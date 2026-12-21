/**
 * documents — расходы по чекам/накладным: tools expenses_sum / expenses_list.
 *
 * Жёсткие правила (см. SKILL expenses):
 * - цифры ТОЛЬКО из store/tool;
 * - default период = вся история чата, period передавать только по явному запросу;
 * - пустой результат → «Записей ... нет».
 */
import { Type } from "typebox";
import type { AgentToolResult, ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { getUsersService } from "../../../src/services/UsersService.js";
import { getDocumentsRepository } from "../../../src/services/documents/index.js";
import { expensesListHandler, expensesSumHandler, type ExpensesToolArgs } from "../../../src/services/documents/expensesTools.js";
import { buildExpenseReport, type ExpenseReportInputDoc } from "../../../src/services/documents/expenseReport.js";
import { getSessionContext } from "../user-rules/context.js";
import { createReportDataService, type ReportDataService } from "@griha/report-data";
import { createDocumentsExpensesReader } from "../../../src/services/documents/reportDataAdapter.js";
import { getChatSetupService } from "../chat-setup/ChatSetupService.js";
import type { DocumentsRepository } from "../../../src/services/documents/DocumentsRepository.js";
import { resolveReportDataScope, type ReportChatType } from "../../../src/services/documents/reportDataScope.js";
import { resolveGroupQuery, type GroupTitleRecord } from "../../../src/services/documents/resolveGroupQuery.js";
import { assertCanReadChat, type GroupAccessDeps } from "../../../src/services/documents/groupHistoryTools.js";
import { fillExpenseDocumentService } from "../../../src/services/documents/documentFill.js";
import { recordSecretaryExpense } from "../../../src/services/secretary/secretary-record-expense.js";
import { getReceiptIntelligenceService } from "../../../src/services/documents/ReceiptIntelligenceService.js";
import { emit } from "@griha/observability";
import { consumeApprovedAction } from "../approval-gate/index.js";
import { HybridFinanceService } from "../../../src/services/finance/SharedFinanceService.js";
import { isCanonicalStrict } from "../../../src/services/memory/SecretaryMemoryBridge.js";
import path from "node:path";
import { getConfigDir } from "@griha/config";

const PERIOD = Type.Optional(Type.Union([Type.Literal("7d"), Type.Literal("14d"), Type.Literal("30d"), Type.Literal("month")]));

function requireExpensePolicyApproval(input: {
  chatId: string;
  amountCents: number;
  supplier?: string;
  action: "expense.fill" | "expense.match" | "expense.reconcile.import";
  approvalId?: string;
  approvalArgs: Record<string, unknown>;
  userId?: string;
  policy?: { requireReceipt: boolean; requireApproval: boolean; policyId?: string };
}): { ok: true } | { ok: false; code: "APPROVAL_REQUIRED" | "APPROVAL_REJECTED" | "IDENTITY_REQUIRED"; text: string } {
  const policy =
    input.policy ??
    getReceiptIntelligenceService().evaluatePolicy(input.chatId, {
      amountCents: input.amountCents,
      supplier: input.supplier,
    });
  if (!policy.requireApproval) return { ok: true };
  if (!input.approvalId) {
    return {
      ok: false,
      code: "APPROVAL_REQUIRED",
      text: `Операция требует подтверждения по политике workspace. Создай approval_required (action="${input.action}") и повтори с approvalId.`,
    };
  }
  if (!input.userId) return { ok: false, code: "IDENTITY_REQUIRED", text: "Не определён пользователь сессии." };
  const approval = consumeApprovedAction(input.approvalId, input.userId, {
    action: input.action,
    args: input.approvalArgs,
  });
  if (!approval.ok) {
    return { ok: false, code: "APPROVAL_REJECTED", text: `Подтверждение не принято (${approval.code ?? "NOT_APPROVED"}).` };
  }
  return { ok: true };
}

const ExpensesSchema = Type.Object({
  chatId: Type.Optional(Type.String({ description: "Default: current chat" })),
  scope: Type.Optional(
    Type.Union([Type.Literal("thread"), Type.Literal("chat")], {
      description:
        "thread = current topic only (default when message is in a forum topic). chat = entire group across all topics. Use chat only if user asks for whole group.",
    }),
  ),
  threadId: Type.Optional(Type.String({ description: "Optional override; normally from context" })),
  supplier: Type.Optional(Type.String({ description: "Optional supplier substring" })),
  fromDate: Type.Optional(Type.String({ description: "Optional YYYY-MM-DD; omit for full history" })),
  toDate: Type.Optional(Type.String({ description: "Optional YYYY-MM-DD; omit for full history" })),
  period: PERIOD,
});

function toolContext(ctx: ExtensionContext): {
  chatId?: string;
  threadId?: string;
  userId?: string;
  canManage: (userId: string) => Promise<boolean>;
} {
  const tctx = getSessionContext(ctx.sessionManager.getSessionId());
  return {
    chatId: tctx?.chatId,
    threadId: tctx?.threadId,
    userId: tctx?.userId,
    canManage: (userId) => getUsersService().canManage(userId),
  };
}

function getReportDataService(repo: DocumentsRepository): ReportDataService {
  return createReportDataService({
    reader: createDocumentsExpensesReader(repo),
    getGroupTitle: (chatId) => {
      try {
        return getChatSetupService().getChatTitleSync(chatId);
      } catch {
        return undefined;
      }
    },
  });
}

/** Эвристика: Telegram group/supergroup имеют отрицательный chatId. */
function isGroupLikeChatId(chatId?: string): boolean {
  if (!chatId) return false;
  const n = Number(chatId);
  return Number.isFinite(n) && n < 0;
}

function reportAclDeps(): GroupAccessDeps {
  const setup = getChatSetupService();
  const users = getUsersService();
  return {
    isConfiguredSync: (chatId) => setup.isConfiguredSync(chatId),
    canManage: (userId) => users.canManage(userId),
    isAllowed: (userId, chatId) => users.isAllowed(userId, chatId),
    listConfiguredChatIds: async () =>
      (await setup.list()).filter((c) => c.status === "active").map((c) => c.chatId),
  };
}

type ResolveChatOutcome =
  | { ok: true; chatId: string; threadId?: string }
  | {
      ok: false;
      code: string;
      message: string;
      candidates?: Array<{ chatId: string; title: string | null }>;
    };

/**
 * Финальный chatId для report_data_*: группа → свой ctx; личка → args.chatId
 * или groupQuery (название → chatId) + ACL. aclDeps/listSetupRecords injectable.
 */
async function resolveReportDataChat(
  ctx: ExtensionContext,
  args: { chatId?: string; groupQuery?: string; threadId?: string },
  aclDeps: GroupAccessDeps,
  listSetupRecords: () => Promise<Array<{ chatId: string; chatTitle: string | null }>>,
): Promise<ResolveChatOutcome> {
  const tctx = getSessionContext(ctx.sessionManager.getSessionId());
  const ctxChatId = tctx?.chatId;
  const isGroupLike = isGroupLikeChatId(ctxChatId);
  const ctxChatType: ReportChatType = isGroupLike ? "group" : "private";

  if (isGroupLike) {
    const scope = resolveReportDataScope({
      ctxChatId,
      ctxChatType,
      ctxThreadId: tctx?.threadId,
      ctxUserId: tctx?.userId,
      argsChatId: args.chatId,
      argsThreadId: args.threadId,
    });
    if (!scope.ok) return { ok: false, code: scope.code, message: scope.message };
    return { ok: true, chatId: scope.chatId, threadId: scope.threadId };
  }

  // private
  const userId = tctx?.userId;
  if (!userId) {
    return { ok: false, code: "DENY", message: "Не определён пользователь сессии." };
  }
  const uid = userId;

  async function accessibleRecords(): Promise<GroupTitleRecord[]> {
    const active = await listSetupRecords();
    const records: GroupTitleRecord[] = [];
    for (const c of active) {
      if (await assertCanReadChat(uid, c.chatId, aclDeps)) {
        records.push({ chatId: c.chatId, chatTitle: c.chatTitle ?? null });
      }
    }
    return records;
  }

  let chatId: string | undefined;
  if (args.chatId?.trim()) {
    chatId = args.chatId.trim();
    if (!isGroupLikeChatId(chatId)) {
      return {
        ok: false,
        code: "DENY",
        message: "Это не chatId группы. В личке передайте отрицательный chatId группы или groupQuery (название из /groups).",
      };
    }
    const allowed = await assertCanReadChat(userId, chatId, aclDeps);
    if (!allowed) {
      const accessible = await accessibleRecords();
      return {
        ok: false,
        code: "DENY",
        message: "Чат не настроен или нет доступа.",
        ...(accessible.length > 0
          ? { candidates: accessible.slice(0, 10).map((c) => ({ chatId: c.chatId, title: c.chatTitle ?? null })) }
          : {}),
      };
    }
  } else if (args.groupQuery?.trim()) {
    const records = await accessibleRecords();
    const resolved = resolveGroupQuery(args.groupQuery, records);
    if (!resolved.ok) {
      return {
        ok: false,
        code: resolved.code,
        message: resolved.message,
        candidates:
          resolved.candidates ??
          records.slice(0, 10).map((c) => ({ chatId: c.chatId, title: c.chatTitle ?? null })),
      };
    }
    chatId = resolved.chatId;
  } else {
    const records = await accessibleRecords();
    if (records.length === 1) {
      chatId = records[0].chatId;
    } else {
      return {
        ok: false,
        code: "MISSING_CHAT_ID",
        message:
          records.length === 0
            ? "Укажите chatId группы или groupQuery (название из /groups). Доступных настроенных групп не найдено."
            : "Укажите chatId группы или groupQuery (название из /groups).",
        ...(records.length > 1
          ? { candidates: records.slice(0, 10).map((c) => ({ chatId: c.chatId, title: c.chatTitle ?? null })) }
          : {}),
      };
    }
  }

  return { ok: true, chatId, threadId: args.threadId || undefined };
}

function denyJson(outcome: {
  code: string;
  message: string;
  candidates?: Array<{ chatId: string; title: string | null }>;
}): string {
  return JSON.stringify({
    ok: false,
    code: outcome.code,
    message: outcome.message,
    ...(outcome.candidates ? { candidates: outcome.candidates } : {}),
  });
}

export default function documents(
  pi: ExtensionAPI,
  deps?: {
    documentsRepo?: DocumentsRepository;
    aclDeps?: GroupAccessDeps;
    listSetupRecords?: () => Promise<Array<{ chatId: string; chatTitle: string | null }>>;
  },
): void {
  const aclDeps = deps?.aclDeps ?? reportAclDeps();
  const listSetupRecords =
    deps?.listSetupRecords ??
    (async () => {
      const setup = getChatSetupService();
      return (await setup.list())
        .filter((c) => c.status === "active")
        .map((c) => ({ chatId: c.chatId, chatTitle: c.chatTitle ?? null }));
    });
  pi.registerTool({
    name: "expenses_sum",
    label: "Sum expenses",
    description:
      "Sum stored expense documents. Default scope: if the user message is in a forum topic, " +
      "aggregate THAT topic's full history (unless user asks for the whole group); if not in a topic, " +
      "aggregate the whole chat. Date filters only when user explicitly asks for a period. Never invent numbers.",
    parameters: ExpensesSchema,
    async execute(
      _id: string,
      params: ExpensesToolArgs,
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<{ result: string }>> {
      const text = await expensesSumHandler(params, toolContext(ctx), getDocumentsRepository());
      return { content: [{ type: "text", text }], details: { result: text } };
    },
  });

  pi.registerTool({
    name: "expenses_list",
    label: "List expenses",
    description:
      "List stored expense documents. Default scope: if the user message is in a forum topic, " +
      "list THAT topic's full history (unless user asks for the whole group); if not in a topic, " +
      "list the whole chat. Date filters only when user explicitly asks for a period. Never invent numbers.",
    parameters: ExpensesSchema,
    async execute(
      _id: string,
      params: ExpensesToolArgs,
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<{ result: string }>> {
      const text = await expensesListHandler(params, toolContext(ctx), getDocumentsRepository());
      return { content: [{ type: "text", text }], details: { result: text } };
    },
  });

  const SecretaryExpenseSchema = Type.Object({
    chatId: Type.Optional(Type.String({ description: "Только в личке; в группе — из контекста сессии." })),
    amount: Type.Optional(Type.Number({ description: "Сумма (число)." })),
    currency: Type.Optional(Type.String({ description: "Default RUB." })),
    supplier: Type.Optional(Type.String({ description: "Поставщик/контрагент." })),
    paymentPurpose: Type.String({ description: "Назначение платежа (materials/equipment/services/rent/utilities/taxes/collection/salary/household/transport/repair/advertising/refund/accountable/other)." }),
    note: Type.Optional(Type.String({ description: "Свободное примечание." })),
    sourceMessageId: Type.Optional(Type.String({ description: "id исходного сообщения." })),
    approvalId: Type.Optional(Type.String({ description: "ID одобрения, если policy требует approval." })),
  });

  pi.registerTool({
    name: "secretary_record_expense",
    label: "Record expense (secretary)",
    description:
      "Явная запись расхода «Гриша, запиши…» (R5). В группе chatId берётся из сессии; " +
      "в личке — args.chatId с ACL. paymentPurpose из словаря; needs_review=false.",
    parameters: SecretaryExpenseSchema,
    async execute(
      _id: string,
      params: {
        chatId?: string;
        amount?: number;
        currency?: string;
        supplier?: string;
        paymentPurpose: string;
        note?: string;
        sourceMessageId?: string;
        approvalId?: string;
      },
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<{ id: string; paymentPurpose: string; canonicalId?: string; canonicalError?: string }>> {
      const tctx = getSessionContext(ctx.sessionManager.getSessionId());
      const userId = tctx?.userId;
      if (!userId) {
        return { content: [{ type: "text", text: "Не определён пользователь сессии." }], details: { id: "", paymentPurpose: "other" } };
      }
      const ctxChatId = tctx?.chatId;
      let chatId: string;
      if (isGroupLikeChatId(ctxChatId)) {
        chatId = ctxChatId!;
      } else {
        if (!params.chatId?.trim()) {
          return { content: [{ type: "text", text: "В личке укажите chatId группы." }], details: { id: "", paymentPurpose: "other" } };
        }
        chatId = params.chatId.trim();
      }
      if (!(await assertCanReadChat(userId, chatId, aclDeps))) {
        return { content: [{ type: "text", text: "Чат не настроен или нет доступа." }], details: { id: "", paymentPurpose: "other" } };
      }
      const policy = getReceiptIntelligenceService().evaluatePolicy(chatId, {
        amountCents: Math.round((params.amount ?? 0) * 100),
        supplier: params.supplier,
      });
      if (policy.requireApproval) {
        if (!params.approvalId) {
          return {
            content: [{ type: "text", text: "Запись расхода требует подтверждения по политике workspace. Создай approval_required (action=\"expense.record\") и повтори с approvalId." }],
            details: { id: "", paymentPurpose: "other" },
          };
        }
        const approval = consumeApprovedAction(params.approvalId, userId, {
          action: "expense.record",
          args: { chatId, amount: params.amount, currency: params.currency ?? "RUB", supplier: params.supplier, paymentPurpose: params.paymentPurpose },
        });
        if (!approval.ok) {
          return { content: [{ type: "text", text: `Подтверждение не принято (${approval.code ?? "NOT_APPROVED"}).` }], details: { id: "", paymentPurpose: "other" } };
        }
      }
      const doc = await recordSecretaryExpense(
        getDocumentsRepository(),
        {
          chatId,
          amount: params.amount,
          currency: params.currency,
          supplier: params.supplier,
          paymentPurpose: params.paymentPurpose,
          note: params.note,
          sourceMessageId: params.sourceMessageId,
          needsReview: Boolean(policy.policyId) && policy.requireReceipt,
        },
        userId,
      );
      // Canonical personal ledger dual-write (HybridFinance → secretary.sqlite when enforce+mapped).
      let canonicalId: string | undefined;
      let canonicalError: string | undefined;
      try {
        if (typeof params.amount === "number" && Number.isFinite(params.amount)) {
          const hybrid = new HybridFinanceService(path.join(getConfigDir(), "finance.sqlite"));
          hybrid.init();
          try {
            const expense = hybrid.addExpenseForSession({
              userId,
              chatId,
              date: doc.docDate,
              vendor: params.supplier?.trim() || "unknown",
              amount: params.amount,
              currency: (params.currency ?? "RUB").toUpperCase(),
              category: params.paymentPurpose,
              source: "manual",
              confidence: 1,
              sourceKey: `secretary-expense:${chatId}:${doc.id}`,
            });
            canonicalId = expense.id;
          } finally {
            hybrid.close();
          }
        }
      } catch (error) {
        if (isCanonicalStrict()) throw error;
        canonicalError = error instanceof Error ? error.name : "canonical_write_failed";
      }
      emit({
        component: "secretary",
        event: "secretary.expense.write",
        chatId,
        ok: true,
        data: { id: doc.id, paymentPurpose: doc.paymentPurpose, canonicalId },
      });
      return {
        content: [{ type: "text", text: `Записал расход ${doc.id} (${doc.paymentPurpose ?? "other"})${canonicalId ? ` / ledger ${canonicalId}` : ""}.` }],
        details: { id: doc.id, paymentPurpose: doc.paymentPurpose ?? "other", canonicalId, ...(canonicalError ? { canonicalError } : {}) },
      };
    },
  });

  const ReportSchema = Type.Object({
    chatId: Type.Optional(Type.String({ description: "Default: current chat" })),
    scope: Type.Optional(
      Type.Union([Type.Literal("thread"), Type.Literal("chat")], {
        description: "thread = current topic only (default when in a forum topic). chat = entire group.",
      }),
    ),
    threadId: Type.Optional(Type.String()),
    fromDate: Type.Optional(Type.String({ description: "Optional YYYY-MM-DD; omit for full history" })),
    toDate: Type.Optional(Type.String({ description: "Optional YYYY-MM-DD; omit for full history" })),
    period: PERIOD,
  });

  pi.registerTool({
    name: "generate_expense_report",
    label: "Generate expense report (эталонный формат)",
    description:
      "Generate the expense report strictly in the эталон format for группа «ремонт» " +
      "(заголовок → ЗАКУПКА МАТЕРИАЛА с позициями → УСЛУГИ → ИТОГО ЗА ПЕРИОД). " +
      "Sums only from stored documents; never invent numbers. Date filters only when " +
      "the user explicitly asks for a period.",
    parameters: ReportSchema,
    async execute(
      _id: string,
      params: ExpensesToolArgs,
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<{ result: string }>> {
      const resolved = await resolveReportDataChat(ctx, { chatId: params.chatId, threadId: params.threadId }, aclDeps, listSetupRecords);
      if (!resolved.ok) {
        const text = denyJson(resolved);
        return { content: [{ type: "text", text }], details: { result: text } };
      }
      const repo = getDocumentsRepository();
      const q = await repo.query({
        chatId: resolved.chatId,
        threadId: resolved.threadId,
        fromDate: params.fromDate,
        toDate: params.toDate,
        limit: 200,
      });

      const docs: ExpenseReportInputDoc[] = (q.documents ?? []).map((d) => ({
        docDate: d.docDate,
        supplier: d.supplier,
        total: d.total,
        currency: d.currency,
        items: d.items,
        needsReview: d.needsReview,
      }));

      if (docs.length === 0) {
        return {
          content: [{ type: "text", text: "Записей по заданным фильтрам нет." }],
          details: { result: "Записей по заданным фильтрам нет." },
        };
      }

      const periodLabel = params.fromDate || params.toDate
        ? `${params.fromDate ?? "…"} — ${params.toDate ?? "…"}`
        : "весь период";
      const report = buildExpenseReport(docs, { periodLabel });
      const text = q.truncated ? `${report}\n\nВнимание: показаны первые 200 документов из ${q.totalCount}; отчёт неполный.` : report;
      return { content: [{ type: "text", text }], details: { result: text } };
    },
  });

  const ReportDataExpensesSchema = Type.Object({
    chatId: Type.Optional(
      Type.String({ description: "Telegram chat id группы. В личке можно передать groupQuery вместо chatId." }),
    ),
    groupQuery: Type.Optional(
      Type.String({ description: "Название группы (из /groups), если chatId неизвестен. Только личка." }),
    ),
    format: Type.Union([Type.Literal("compact"), Type.Literal("expanded")], {
      description: "compact = сводка+поставщики; expanded = + позиции чеков",
    }),
    fromDate: Type.Optional(Type.String({ description: "Optional YYYY-MM-DD; omit = вся история" })),
    toDate: Type.Optional(Type.String({ description: "Optional YYYY-MM-DD; omit = вся история" })),
    threadId: Type.Optional(Type.String()),
  });

  const ReportDataProblemsSchema = Type.Object({
    chatId: Type.Optional(
      Type.String({ description: "Telegram chat id группы. В личке можно передать groupQuery вместо chatId." }),
    ),
    groupQuery: Type.Optional(
      Type.String({ description: "Название группы (из /groups), если chatId неизвестен. Только личка." }),
    ),
    fromDate: Type.Optional(Type.String({ description: "Optional YYYY-MM-DD" })),
    toDate: Type.Optional(Type.String({ description: "Optional YYYY-MM-DD" })),
    threadId: Type.Optional(Type.String()),
  });

  pi.registerTool({
    name: "report_data_expenses",
    label: "Report data: expenses",
    description:
      "Собрать расходы группы из БД (без повторного OCR). " +
      "В группе — всегда текущая группа; в личке укажи chatId группы или groupQuery (название из /groups, напр. 'Ремонт'). " +
      "format: compact | expanded. Без fromDate/toDate — вся история. Не используй group_history для сумм чеков.",
    parameters: ReportDataExpensesSchema,
    async execute(
      _id: string,
      params: {
        chatId?: string;
        groupQuery?: string;
        format: "compact" | "expanded";
        fromDate?: string;
        toDate?: string;
        threadId?: string;
      },
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<{ result: string }>> {
      const resolved = await resolveReportDataChat(ctx, params, aclDeps, listSetupRecords);
      if (!resolved.ok) {
        const text = denyJson(resolved);
        return { content: [{ type: "text", text }], details: { result: text } };
      }
      const result = await getReportDataService(
        deps?.documentsRepo ?? getDocumentsRepository(),
      ).buildExpenseReport({
        chatId: resolved.chatId,
        format: params.format,
        period: { fromDate: params.fromDate, toDate: params.toDate },
        threadId: resolved.threadId,
      });
      const text = JSON.stringify(result);
      return { content: [{ type: "text", text }], details: { result: text } };
    },
  });

  pi.registerTool({
    name: "report_data_problems",
    label: "Report data: problems",
    description:
      "Список проблемных чеков группы (нет суммы, needs_review, пустой OCR) для ручного дополнения. " +
      "В группе — текущая группа; в личке — chatId или groupQuery (название из /groups).",
    parameters: ReportDataProblemsSchema,
    async execute(
      _id: string,
      params: {
        chatId?: string;
        groupQuery?: string;
        fromDate?: string;
        toDate?: string;
        threadId?: string;
      },
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<{ result: string }>> {
      const resolved = await resolveReportDataChat(ctx, params, aclDeps, listSetupRecords);
      if (!resolved.ok) {
        const text = denyJson(resolved);
        return { content: [{ type: "text", text }], details: { result: text } };
      }
      const result = await getReportDataService(
        deps?.documentsRepo ?? getDocumentsRepository(),
      ).listProblemExpenses({
        chatId: resolved.chatId,
        period: { fromDate: params.fromDate, toDate: params.toDate },
        threadId: resolved.threadId,
      });
      const text = JSON.stringify(result);
      return { content: [{ type: "text", text }], details: { result: text } };
    },
  });

  const DocumentFillSchema = Type.Object({
    expenseId: Type.String({ description: "id чека (из report_data_problems / expense_documents.id)" }),
    supplier: Type.Optional(Type.String()),
    total: Type.Optional(Type.Number()),
    docDate: Type.Optional(Type.String({ description: "YYYY-MM-DD" })),
    currency: Type.Optional(Type.String()),
    items: Type.Optional(
      Type.Array(
        Type.Object({
          name: Type.String(),
          qty: Type.Optional(Type.Number()),
          sum: Type.Optional(Type.Number()),
        }),
      ),
    ),
    note: Type.Optional(Type.String({ description: "Дописать в raw_text с префиксом [manual]" })),
    chatId: Type.Optional(Type.String({ description: "В личке: chatId группы" })),
    groupQuery: Type.Optional(Type.String({ description: "В личке: название группы (из /groups)" })),
    approvalId: Type.Optional(Type.String({ description: "ID одобрения, если policy требует approval." })),
  });

  pi.registerTool({
    name: "document_fill",
    label: "Fill expense document",
    description:
      "Дозаполнить проблемный чек вручную (supplier, total, docDate, items). " +
      "Сначала report_data_problems, затем document_fill с expenseId. " +
      "В группе — только чеки этой группы. В личке — chatId или groupQuery + ACL.",
    parameters: DocumentFillSchema,
    async execute(
      _id: string,
      params: {
        expenseId: string;
        supplier?: string;
        total?: number;
        docDate?: string;
        currency?: string;
        items?: Array<{ name: string; qty?: number; sum?: number }>;
        note?: string;
        chatId?: string;
        groupQuery?: string;
        approvalId?: string;
      },
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<{ result: string }>> {
      const resolved = await resolveReportDataChat(ctx, {
        chatId: params.chatId,
        groupQuery: params.groupQuery,
      }, aclDeps, listSetupRecords);
      if (!resolved.ok) {
        const text = denyJson(resolved);
        return { content: [{ type: "text", text }], details: { result: text } };
      }
      const repo = deps?.documentsRepo ?? getDocumentsRepository();
      const existing = repo.getExpenseById(params.expenseId.trim());
      const effectiveTotal = params.total ?? existing?.total;
      const gate = requireExpensePolicyApproval({
        chatId: resolved.chatId,
        amountCents: typeof effectiveTotal === "number" && Number.isFinite(effectiveTotal) ? Math.round(effectiveTotal * 100) : 0,
        supplier: params.supplier ?? existing?.supplier,
        action: "expense.fill",
        approvalId: params.approvalId,
        approvalArgs: {
          chatId: resolved.chatId,
          expenseId: params.expenseId,
          total: effectiveTotal ?? null,
          supplier: params.supplier ?? existing?.supplier ?? null,
          currency: params.currency ?? existing?.currency ?? null,
          docDate: params.docDate ?? null,
        },
        userId: getSessionContext(ctx.sessionManager.getSessionId())?.userId,
      });
      if (!gate.ok) {
        const text = JSON.stringify({ ok: false, code: gate.code, message: gate.text });
        return { content: [{ type: "text", text }], details: { result: text } };
      }
      const result = await fillExpenseDocumentService(
        {
          expenseId: params.expenseId,
          supplier: params.supplier,
          total: params.total,
          docDate: params.docDate,
          currency: params.currency,
          items: params.items,
          note: params.note,
        },
        { repo: deps?.documentsRepo ?? getDocumentsRepository(), expectedChatId: resolved.chatId },
      );
      const text = JSON.stringify(result);
      return { content: [{ type: "text", text }], details: { result: text } };
    },
  });

  const ReceiptImportSchema = Type.Object({
    chatId: Type.Optional(Type.String()),
    groupQuery: Type.Optional(Type.String()),
    source: Type.String({ description: "bank_csv | 1c | manual" }),
    rows: Type.Array(
      Type.Object({
        externalId: Type.Optional(Type.String()),
        amount: Type.Number(),
        currency: Type.Optional(Type.String()),
        merchant: Type.Optional(Type.String()),
        occurredOn: Type.Optional(Type.String()),
      }),
    ),
    approvalId: Type.Optional(Type.String({ description: "ID одобрения, если policy требует approval." })),
  });

  pi.registerTool({
    name: "expense_reconcile_import",
    label: "Import expense transactions",
    description:
      "Импортировать транзакции (банк CSV / 1С / manual) в workspace для сверки с чеками. Только owner/admin.",
    parameters: ReceiptImportSchema,
    async execute(
      _id: string,
      params: {
        chatId?: string;
        groupQuery?: string;
        source: string;
        rows: Array<{ externalId?: string; amount: number; currency?: string; merchant?: string; occurredOn?: string }>;
        approvalId?: string;
      },
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<{ result: string }>> {
      const tctx = toolContext(ctx);
      if (!tctx.userId || !(await tctx.canManage(tctx.userId))) {
        return { content: [{ type: "text", text: "Недостаточно прав. Нужна роль owner или admin." }], details: { result: "" } };
      }
      const resolved = await resolveReportDataChat(ctx, { chatId: params.chatId, groupQuery: params.groupQuery }, aclDeps, listSetupRecords);
      if (!resolved.ok) {
        const text = denyJson(resolved);
        return { content: [{ type: "text", text }], details: { result: text } };
      }
      const service = getReceiptIntelligenceService();
      const policy = params.rows
        .map((row) =>
          service.evaluatePolicy(resolved.chatId, {
            amountCents: Math.round((Number.isFinite(row.amount) ? row.amount : 0) * 100),
            supplier: row.merchant,
          }),
        )
        .find((candidate) => candidate.requireApproval);
      if (policy) {
        const gate = requireExpensePolicyApproval({
          chatId: resolved.chatId,
          amountCents: 0,
          action: "expense.reconcile.import",
          approvalId: params.approvalId,
          approvalArgs: { chatId: resolved.chatId, source: params.source, rows: params.rows },
          userId: tctx.userId,
          policy,
        });
        if (!gate.ok) {
          return { content: [{ type: "text", text: gate.text }], details: { result: gate.text } };
        }
      }
      const res = service.importTransactions(resolved.chatId, params.source, params.rows);
      const text = JSON.stringify(res);
      return { content: [{ type: "text", text }], details: { result: text } };
    },
  });

  pi.registerTool({
    name: "expenses_match",
    label: "Reconcile expense document",
    description:
      "Сопоставить чек/документ с банковской транзакцией (amount/date/supplier). Возвращает статус auto_matched/needs_review/unmatched.",
    parameters: Type.Object({
      documentId: Type.String(),
      chatId: Type.Optional(Type.String()),
      groupQuery: Type.Optional(Type.String()),
      approvalId: Type.Optional(Type.String({ description: "ID одобрения, если policy требует approval." })),
    }),
    async execute(
      _id: string,
      params: { documentId: string; chatId?: string; groupQuery?: string; approvalId?: string },
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<{ result: string }>> {
      const resolved = await resolveReportDataChat(ctx, { chatId: params.chatId, groupQuery: params.groupQuery }, aclDeps, listSetupRecords);
      if (!resolved.ok) {
        const text = denyJson(resolved);
        return { content: [{ type: "text", text }], details: { result: text } };
      }
      const repo = deps?.documentsRepo ?? getDocumentsRepository();
      const doc = repo.getExpenseById(params.documentId);
      if (!doc || doc.chatId !== resolved.chatId) {
        return { content: [{ type: "text", text: "Документ не найден." }], details: { result: "" } };
      }
      const gate = requireExpensePolicyApproval({
        chatId: resolved.chatId,
        amountCents: typeof doc.total === "number" && Number.isFinite(doc.total) ? Math.round(doc.total * 100) : 0,
        supplier: doc.supplier,
        action: "expense.match",
        approvalId: params.approvalId,
        approvalArgs: { chatId: resolved.chatId, documentId: doc.id },
        userId: getSessionContext(ctx.sessionManager.getSessionId())?.userId,
      });
      if (!gate.ok) {
        const text = JSON.stringify({ ok: false, code: gate.code, message: gate.text });
        return { content: [{ type: "text", text }], details: { result: text } };
      }
      const rec = getReceiptIntelligenceService().reconcileDocument({
        documentId: doc.id,
        workspaceId: resolved.chatId,
        supplier: doc.supplier,
        total: doc.total,
        currency: doc.currency,
        docDate: doc.docDate,
      });
      const text = JSON.stringify(rec);
      return { content: [{ type: "text", text }], details: { result: text } };
    },
  });

  pi.registerTool({
    name: "expenses_review",
    label: "Review reconciled expenses",
    description:
      "Очередь сверки: needs_review / unmatched / auto_matched по workspace. Read-only.",
    parameters: Type.Object({
      chatId: Type.Optional(Type.String()),
      groupQuery: Type.Optional(Type.String()),
      status: Type.Optional(
        Type.Union([
          Type.Literal("needs_review"),
          Type.Literal("unmatched"),
          Type.Literal("auto_matched"),
          Type.Literal("duplicate"),
        ]),
      ),
      limit: Type.Optional(Type.Number()),
    }),
    async execute(
      _id: string,
      params: { chatId?: string; groupQuery?: string; status?: "needs_review" | "unmatched" | "auto_matched" | "duplicate"; limit?: number },
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<{ result: string }>> {
      const resolved = await resolveReportDataChat(ctx, { chatId: params.chatId, groupQuery: params.groupQuery }, aclDeps, listSetupRecords);
      if (!resolved.ok) {
        const text = denyJson(resolved);
        return { content: [{ type: "text", text }], details: { result: text } };
      }
      const items = getReceiptIntelligenceService().listReconciliations(
        resolved.chatId,
        params.status,
        params.limit ?? 50,
      );
      const text = JSON.stringify({ items, stats: getReceiptIntelligenceService().stats(resolved.chatId) });
      return { content: [{ type: "text", text }], details: { result: text } };
    },
  });

  pi.registerTool({
    name: "expenses_missing_receipts",
    label: "Missing receipt tasks",
    description:
      "Открытые задачи на отсутствующие чеки по workspace. action=create требует transactionId; action=done/dismissed закрывает задачу.",
    parameters: Type.Object({
      chatId: Type.Optional(Type.String()),
      groupQuery: Type.Optional(Type.String()),
      action: Type.Optional(
        Type.Union([Type.Literal("list"), Type.Literal("create"), Type.Literal("done"), Type.Literal("dismissed")]),
      ),
      taskId: Type.Optional(Type.String()),
      transactionId: Type.Optional(Type.String()),
      userId: Type.Optional(Type.String()),
    }),
    async execute(
      _id: string,
      params: { chatId?: string; groupQuery?: string; action?: "list" | "create" | "done" | "dismissed"; taskId?: string; transactionId?: string; userId?: string },
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<{ result: string }>> {
      const resolved = await resolveReportDataChat(ctx, { chatId: params.chatId, groupQuery: params.groupQuery }, aclDeps, listSetupRecords);
      if (!resolved.ok) {
        const text = denyJson(resolved);
        return { content: [{ type: "text", text }], details: { result: text } };
      }
      const svc = getReceiptIntelligenceService();
      if (params.action === "create") {
        const task = svc.upsertMissingReceiptTask({
          workspaceId: resolved.chatId,
          chatId: resolved.chatId,
          userId: params.userId,
          transactionId: params.transactionId,
        });
        const text = JSON.stringify(task);
        return { content: [{ type: "text", text }], details: { result: text } };
      }
      if ((params.action === "done" || params.action === "dismissed") && params.taskId) {
        const task = svc.updateTaskStatus(params.taskId, params.action);
        const text = JSON.stringify(task ?? null);
        return { content: [{ type: "text", text }], details: { result: text } };
      }
      const tasks = svc.listMissingReceiptTasks(resolved.chatId);
      const text = JSON.stringify(tasks);
      return { content: [{ type: "text", text }], details: { result: text } };
    },
  });
}
