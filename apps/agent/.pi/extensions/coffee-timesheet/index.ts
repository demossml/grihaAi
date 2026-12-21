/**
 * coffee-timesheet — 6.7 Coffee agent API integration for Griha.
 *
 * Reads: me/stores/timesheet/periods/rates/export/proposals.
 * Writes: only proposals (never direct timesheet mutation); every write is
 * owner/admin-only and consumes a bound approval_required request.
 *
 * Configuration (process env, never committed):
 *   GRIHA_COFFEE_TOKEN=agt_...
 *   GRIHA_COFFEE_STORE_UUID=<uuid>          (optional; one store)
 *   GRIHA_COFFEE_STORE_UUIDS=<uuid,uuid>    (optional; several)
 *   GRIHA_COFFEE_BASE_URL=...               (optional override)
 */
import path from "node:path";
import { Type } from "typebox";
import type { AgentToolResult, ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { getConfigDir, resolveMasterKey } from "@griha/config";
import { AppSecretVault, openSecretaryStore } from "@griha/secretary-data";
import { getCoffeeTimesheetConfig } from "../../../src/services/coffee-timesheet/config.js";
import type { RenderRequest } from "@griha/render-contracts";
import { ApprovalService } from "../approval-gate/ApprovalService.js";
import { getSessionContext } from "../user-rules/context.js";
import { getUsersService } from "../../../src/services/UsersService.js";
import { renderViaCliOrLegacy } from "../../../src/services/render/renderViaCliOrLegacy.js";
import { renderPdfReport } from "../../../src/utils/reports/report-renderer.js";
import { normalizeCoffeeTimesheetToReport } from "../../../src/utils/reports/timesheet-normalize.js";
import { setSessionFile } from "../../../src/utils/telegram/session-files.js";
import { checkFileDelivery, formatGuardMessage } from "../../../src/utils/telegram/output-format.js";
import {
  CoffeeTimesheetApiError,
  CoffeeTimesheetClient,
  type CoffeeStore,
} from "../../../src/services/coffee-timesheet/CoffeeTimesheetClient.js";

const APPROVALS_DB = path.join(getConfigDir(), "approvals.sqlite");

interface ToolFailure {
  ok: false;
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

function failure(err: unknown): AgentToolResult<{ result: string }> {
  let payload: ToolFailure;
  if (err instanceof CoffeeTimesheetApiError) {
    payload = {
      ok: false,
      code: err.code,
      message: err.message,
      ...(err.details ? { details: err.details } : {}),
    };
  } else {
    payload = {
      ok: false,
      code: "ERROR",
      message: err instanceof Error ? err.message : String(err),
    };
  }
  const text = JSON.stringify(payload);
  return { content: [{ type: "text", text }], details: { result: text } };
}

function success(data: unknown, extra: Record<string, unknown> = {}): AgentToolResult<{ result: string }> {
  const payload = { ok: true, ...extra, data };
  const text = JSON.stringify(payload);
  return { content: [{ type: "text", text }], details: { result: text } };
}

function savedCoffeeToken(ctx?: ExtensionContext): string | undefined {
  const sessionId = ctx?.sessionManager.getSessionId();
  const tctx = sessionId ? getSessionContext(sessionId) : undefined;
  if (!tctx?.userId || !tctx.chatId || Number(tctx.chatId) <= 0) return undefined;
  // Explicit agent-secret ref via env wins; env:NAME is read directly.
  const explicitRef = process.env.GRIHA_COFFEE_AGENT_SECRET_REF?.trim();
  if (explicitRef?.startsWith("env:")) {
    return process.env[explicitRef.slice("env:".length)]?.trim() || undefined;
  }
  const store = openSecretaryStore();
  try {
    const user = store.getUserByTelegramId(tctx.userId);
    if (!user) return undefined;
    const vault = new AppSecretVault(store, resolveMasterKey());
    const secrets = vault.list(user.tenantId, user.id);
    // Select the agent (agt_) secret explicitly: an explicit secret:NAME ref or
    // the canonical API_APP_67COFFEE_RU. Never a broad "67coffee" match, which
    // could select the external scx_ key (API_APP_67COFFEE_RU_EXTERNAL).
    const AGENT_SECRET_NAME = "API_APP_67COFFEE_RU";
    const name =
      explicitRef?.startsWith("secret:")
        ? explicitRef.slice("secret:".length).trim()
        : secrets.some((secret) => secret.name === AGENT_SECRET_NAME)
          ? AGENT_SECRET_NAME
          : undefined;
    if (!name) return undefined;
    try {
      return vault.resolveRef({
        tenantId: user.tenantId,
        userId: user.id,
        ref: `secret:${name}`,
        targetHost: "app.67coffee.ru",
      });
    } catch {
      return undefined;
    }
  } finally {
    store.close();
  }
}

function createClient(ctx?: ExtensionContext): CoffeeTimesheetClient {
  if (getCoffeeTimesheetConfig().token) return new CoffeeTimesheetClient();
  const saved = savedCoffeeToken(ctx);
  return saved ? new CoffeeTimesheetClient({ config: { token: saved } }) : new CoffeeTimesheetClient();
}

function validateMonth(month?: string): string | undefined {
  if (month === undefined || month.trim() === "") return undefined;
  const trimmed = month.trim();
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(trimmed)) {
    throw new CoffeeTimesheetApiError(400, "INVALID_MONTH", "month должен быть в формате YYYY-MM");
  }
  return trimmed;
}

function validateDay(day?: string): string | undefined {
  if (day === undefined || day.trim() === "") return undefined;
  const trimmed = day.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    throw new CoffeeTimesheetApiError(400, "INVALID_DAY", "day должен быть в формате YYYY-MM-DD");
  }
  return trimmed;
}

function requireMonth(month: string): string {
  const value = validateMonth(month);
  if (!value) throw new CoffeeTimesheetApiError(400, "INVALID_MONTH", "month обязателен (YYYY-MM)");
  return value;
}

async function resolveStore(
  client: CoffeeTimesheetClient,
  input: { storeUuid?: string; storeName?: string },
): Promise<CoffeeStore> {
  return client.resolveStore({ storeUuid: input.storeUuid, storeName: input.storeName });
}

function storeParamsSchema() {
  return {
    storeUuid: Type.Optional(
      Type.String({ description: "UUID точки 6.7 Coffee. Если не указан и точка одна/задана в env — выберется автоматически." }),
    ),
    storeName: Type.Optional(
      Type.String({ description: "Название точки из /stores (альтернатива storeUuid)." }),
    ),
  };
}

function actorIdFromContext(ctx: ExtensionContext): string {
  const tctx = getSessionContext(ctx.sessionManager.getSessionId());
  if (tctx) {
    if (!tctx.userId || tctx.userId === "owner") throw new CoffeeTimesheetApiError(403, "DENY", "Identity required for Telegram/PWA tool path.");
    return tctx.userId;
  }
  return "owner";
}

async function ensureManager(ctx: ExtensionContext): Promise<void> {
  const actorId = actorIdFromContext(ctx);
  if (!(await getUsersService().canManage(actorId))) {
    throw new CoffeeTimesheetApiError(
      403,
      "DENY",
      "Создавать и отзывать предложения по табелю могут только owner/admin бота.",
    );
  }
}

function consumeApproval(
  approvalId: string | undefined,
  action: string,
  args: Record<string, unknown>,
  target: string,
): AgentToolResult<{ result: string }> | null {
  if (!approvalId) {
    const request = { action, arguments: args, target };
    const payload = {
      ok: false,
      code: "APPROVAL_REQUIRED",
      message:
        `Сначала запросите approval_required(action='${action}', arguments=..., target='${target}'), ` +
        "дождитесь одобрения и передайте approvalId.",
      required: request,
    };
    const text = JSON.stringify(payload);
    return { content: [{ type: "text", text }], details: { result: text } };
  }
  const approvals = new ApprovalService(APPROVALS_DB);
  approvals.init();
  try {
    const check = approvals.consumeAction(approvalId, { action, args, target });
    if (!check.ok) {
      return failure(
        new CoffeeTimesheetApiError(
          403,
          "APPROVAL_INVALID",
          `Approval не подтверждён для этого действия: ${check.code ?? "UNKNOWN"}`,
        ),
      );
    }
  } finally {
    approvals.close();
  }
  return null;
}

export default function coffeeTimesheet(pi: ExtensionAPI): void {
  pi.registerTool({
    name: "coffee_timesheet_status",
    label: "6.7 Coffee connection status",
    description:
      "Проверить подключение к 6.7 Coffee: GET /me и GET /stores. Показывает доступные точки (uuid/name). " +
      "Используй перед чтением табеля, если не знаешь storeUuid.",
    parameters: Type.Object({}),
    async execute(
      _toolCallId: string,
      _params: unknown,
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<{ result: string }>> {
      try {
        const client = createClient(ctx);
        const [me, stores] = await Promise.all([client.me(), client.stores()]);
        return success(
          {
            me,
            stores: stores.map((s) => ({ uuid: s.uuid, name: s.name })),
            configuredStoreUuids: client.configuredStoreUuids,
            defaultMonth: client.defaultMonth,
          },
          { configured: true },
        );
      } catch (err: unknown) {
        return failure(err);
      }
    },
  });

  pi.registerTool({
    name: "coffee_timesheet_get",
    label: "Get 6.7 Coffee timesheet",
    description:
      "Получить реальный табель 6.7 Coffee за месяц (или день) через GET /timesheet. " +
      "Возвращает employees, planned, actual, rawActual, reconciliation, mismatches, published, summary. " +
      "Никогда не выдумывай цифры: отвечай только по данным инструмента. В рабочей группе доступно, если чат активирован.",
    parameters: Type.Object({
      ...storeParamsSchema(),
      month: Type.Optional(Type.String({ description: "YYYY-MM; по умолчанию текущий месяц по Москве." })),
      day: Type.Optional(Type.String({ description: "YYYY-MM-DD (необязательно)." })),
      staffId: Type.Optional(Type.Number({ description: "ID сотрудника (необязательно)." })),
    }),
    async execute(
      _toolCallId: string,
      params: { storeUuid?: string; storeName?: string; month?: string; day?: string; staffId?: number },
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<{ result: string }>> {
      try {
        const client = createClient(ctx);
        const store = await resolveStore(client, params);
        const data = await client.timesheet({
          storeUuid: store.uuid,
          month: validateMonth(params.month) ?? client.defaultMonth,
          day: validateDay(params.day),
          staffId: params.staffId,
        });
        return success(data, { store: { uuid: store.uuid, name: store.name } });
      } catch (err: unknown) {
        return failure(err);
      }
    },
  });

  pi.registerTool({
    name: "coffee_timesheet_periods",
    label: "Get 6.7 Coffee timesheet periods",
    description: "Получить расчётные периоды точки 6.7 Coffee: GET /timesheet/periods.",
    parameters: Type.Object({
      ...storeParamsSchema(),
      year: Type.Optional(Type.Number({ description: "Год, например 2026." })),
    }),
    async execute(
      _toolCallId: string,
      params: { storeUuid?: string; storeName?: string; year?: number },
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<{ result: string }>> {
      try {
        const client = createClient(ctx);
        const store = await resolveStore(client, params);
        const data = await client.periods(store.uuid, params.year);
        return success(data, { store: { uuid: store.uuid, name: store.name } });
      } catch (err: unknown) {
        return failure(err);
      }
    },
  });

  pi.registerTool({
    name: "coffee_timesheet_rates",
    label: "Get 6.7 Coffee timesheet rates",
    description: "Получить ставки точки 6.7 Coffee: GET /timesheet/rates.",
    parameters: Type.Object({
      ...storeParamsSchema(),
    }),
    async execute(
      _toolCallId: string,
      params: { storeUuid?: string; storeName?: string },
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<{ result: string }>> {
      try {
        const client = createClient(ctx);
        const store = await resolveStore(client, params);
        const data = await client.rates(store.uuid);
        return success(data, { store: { uuid: store.uuid, name: store.name } });
      } catch (err: unknown) {
        return failure(err);
      }
    },
  });

  pi.registerTool({
    name: "coffee_sales_sellers",
    label: "Get 6.7 Coffee seller sales rating",
    description:
      "Рейтинг продавцов 6.7 Coffee за месяц: общая продажа, количество продаж, средний чек, продажа десертов, продажа с картой лояльности и оплата банковской картой. " +
      "Используй для запросов «рейтинг продавцов», «продажи по продавцам», «продажа десертов», «продажа с картой». " +
      "Данные берутся из /sales/sellers, никогда не выдумывай цифры.",
    parameters: Type.Object({
      ...storeParamsSchema(),
      month: Type.Optional(Type.String({ description: "YYYY-MM; если не указан — текущий месяц." })),
    }),
    async execute(
      _toolCallId: string,
      params: { storeUuid?: string; storeName?: string; month?: string },
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<{ result: string }>> {
      try {
        const client = createClient(ctx);
        const store = await resolveStore(client, params);
        const data = await client.sellerSales({
          storeUuid: store.uuid,
          ...(validateMonth(params.month) ? { month: validateMonth(params.month) } : {}),
        });
        return success(data, { store: { uuid: store.uuid, name: store.name } });
      } catch (err: unknown) {
        return failure(err);
      }
    },
  });

  pi.registerTool({
    name: "coffee_timesheet_pdf",
    label: "Generate 6.7 Coffee timesheet PDF",
    description:
      "Сформировать красивый PDF-табель 6.7 Coffee за месяц (A4 landscape: сводка, сотрудники, смены) и прикрепить его к ответу в Telegram. " +
      "Используй этот инструмент, когда пользователь просит табель/табель PDF. Никогда не выдумывай данные — они берутся из /timesheet.",
    parameters: Type.Object({
      ...storeParamsSchema(),
      month: Type.Optional(Type.String({ description: "YYYY-MM; по умолчанию текущий месяц по Москве." })),
    }),
    async execute(
      _toolCallId: string,
      params: { storeUuid?: string; storeName?: string; month?: string },
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<{ result: string; path?: string }>> {
      try {
        const guard = checkFileDelivery(ctx.sessionManager.getSessionId(), "pdf");
        if (!guard.allowed) {
          const text = formatGuardMessage(guard.reason, "PDF");
          return { content: [{ type: "text", text }], details: { result: JSON.stringify({ ok: false, code: "FORMAT_GUARD", message: text }) } };
        }
        const client = createClient(ctx);
        const store = await resolveStore(client, params);
        const month = validateMonth(params.month) ?? client.defaultMonth;
        const raw = await client.timesheet({ storeUuid: store.uuid, month });
        const data = normalizeCoffeeTimesheetToReport(raw);
        const title = data.title ?? `Табель за ${month}`;
        const request: RenderRequest = {
          format: "pdf",
          template: "timesheet-report",
          title,
          locale: "ru",
          blocks: [{ kind: "markdown", text: title }],
          data: data as unknown as Record<string, unknown>,
        };
        const { filePath } = await renderViaCliOrLegacy(request, () =>
          renderPdfReport("timesheet-report", data as unknown as Record<string, unknown>),
        );
        const caption = `${title}${data.month ? ` · ${data.month}` : ""}`;
        setSessionFile(ctx.sessionManager.getSessionId(), filePath, caption, {
          dedupeKey: `timesheet-pdf:${store.uuid}:${month}`,
        });
        const payload = {
          ok: true,
          data: { path: filePath, month, store: { uuid: store.uuid, name: store.name }, summary: data.summary },
        };
        const text = JSON.stringify(payload);
        return { content: [{ type: "text", text }], details: { result: text, path: filePath } };
      } catch (err: unknown) {
        return failure(err);
      }
    },
  });

  pi.registerTool({
    name: "coffee_timesheet_export",
    label: "Export 6.7 Coffee timesheet",
    description:
      "Экспортировать табель 6.7 Coffee за месяц: GET /timesheet/export (json или csv). " +
      "Для CSV вернёт текст; для JSON — структурированные данные.",
    parameters: Type.Object({
      ...storeParamsSchema(),
      month: Type.Optional(Type.String({ description: "YYYY-MM; по умолчанию текущий месяц." })),
      format: Type.Optional(Type.Union([Type.Literal("json"), Type.Literal("csv")])),
    }),
    async execute(
      _toolCallId: string,
      params: { storeUuid?: string; storeName?: string; month?: string; format?: "json" | "csv" },
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<{ result: string }>> {
      try {
        const client = createClient(ctx);
        const store = await resolveStore(client, params);
        const month = validateMonth(params.month) ?? client.defaultMonth;
        const data = await client.exportTimesheet({
          storeUuid: store.uuid,
          month,
          format: params.format ?? "json",
        });
        return success(data, {
          store: { uuid: store.uuid, name: store.name },
          month,
          format: params.format ?? "json",
        });
      } catch (err: unknown) {
        return failure(err);
      }
    },
  });

  pi.registerTool({
    name: "coffee_timesheet_proposals_list",
    label: "List 6.7 Coffee timesheet proposals",
    description:
      "Список предложений изменений табеля 6.7 Coffee: GET /timesheet/proposals. " +
      "Статусы: pending, approved, rejected, withdrawn, stale, expired.",
    parameters: Type.Object({
      storeUuid: Type.Optional(Type.String({ description: "UUID точки (если нужен фильтр)." })),
      month: Type.Optional(Type.String({ description: "YYYY-MM." })),
      status: Type.Optional(
        Type.Union([
          Type.Literal("pending"),
          Type.Literal("approved"),
          Type.Literal("rejected"),
          Type.Literal("withdrawn"),
          Type.Literal("stale"),
          Type.Literal("expired"),
        ]),
      ),
    }),
    async execute(
      _toolCallId: string,
      params: { storeUuid?: string; month?: string; status?: string },
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<{ result: string }>> {
      try {
        const client = createClient(ctx);
        const data = await client.listProposals({
          status: params.status,
          storeUuid: params.storeUuid?.trim() || undefined,
          month: validateMonth(params.month),
        });
        return success(data);
      } catch (err: unknown) {
        return failure(err);
      }
    },
  });

  pi.registerTool({
    name: "coffee_timesheet_proposal_get",
    label: "Get 6.7 Coffee timesheet proposal",
    description: "Прочитать одно предложение изменений табеля 6.7 Coffee: GET /timesheet/proposals/:id.",
    parameters: Type.Object({
      proposalId: Type.Number({ description: "ID предложения." }),
    }),
    async execute(
      _toolCallId: string,
      params: { proposalId: number },
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<{ result: string }>> {
      try {
        const client = createClient(ctx);
        const data = await client.getProposal(params.proposalId);
        return success(data);
      } catch (err: unknown) {
        return failure(err);
      }
    },
  });

  pi.registerTool({
    name: "coffee_timesheet_propose_change",
    label: "Propose 6.7 Coffee timesheet change",
    description:
      "Создать предложение изменения табеля 6.7 Coffee: POST /timesheet/proposals. " +
      "Напрямую табель не меняется — владелец/менеджер подтверждает предложение в админке. " +
      "Требует approval_required(action='coffee_timesheet_propose', arguments={storeUuid,month,title,summary,reason,changes}, target=storeUuid) " +
      "и передачи approvalId. Доступно только owner/admin бота.",
    parameters: Type.Object({
      ...storeParamsSchema(),
      month: Type.String({ description: "YYYY-MM." }),
      title: Type.String({ minLength: 1, description: "Короткий заголовок предложения." }),
      summary: Type.String({ minLength: 1, description: "Что именно меняем." }),
      reason: Type.String({ minLength: 1, description: "Причина изменения." }),
      changes: Type.Array(Type.Record(Type.String(), Type.Unknown()), {
        minItems: 1,
        maxItems: 200,
        description:
          "Список изменений: plan.cell.set, plan.cell.delete, actual.override, actual.replace, actual.manual_fact, actual.delete.",
      }),
      approvalId: Type.Optional(Type.String({ description: "ID одобренного approval_required запроса." })),
    }),
    async execute(
      _toolCallId: string,
      params: {
        storeUuid?: string;
        storeName?: string;
        month: string;
        title: string;
        summary: string;
        reason: string;
        changes: Array<Record<string, unknown>>;
        approvalId?: string;
      },
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<{ result: string }>> {
      try {
        await ensureManager(ctx);
        const client = createClient(ctx);
        const store = await resolveStore(client, params);
        const month = requireMonth(params.month);
        const approvalArgs = {
          storeUuid: store.uuid,
          month,
          title: params.title,
          summary: params.summary,
          reason: params.reason,
          changes: params.changes,
        };
        const blocked = consumeApproval(
          params.approvalId,
          "coffee_timesheet_propose",
          approvalArgs,
          store.uuid,
        );
        if (blocked) return blocked;
        const data = await client.createProposal(approvalArgs);
        return success(data, { store: { uuid: store.uuid, name: store.name } });
      } catch (err: unknown) {
        return failure(err);
      }
    },
  });

  pi.registerTool({
    name: "coffee_timesheet_withdraw_proposal",
    label: "Withdraw 6.7 Coffee timesheet proposal",
    description:
      "Отозвать предложение изменений табеля 6.7 Coffee: POST /timesheet/proposals/:id/withdraw. " +
      "Требует approval_required(action='coffee_timesheet_withdraw', arguments={proposalId}, target=String(proposalId)) " +
      "и передачи approvalId. Доступно только owner/admin бота.",
    parameters: Type.Object({
      proposalId: Type.Number({ description: "ID предложения." }),
      approvalId: Type.Optional(Type.String({ description: "ID одобренного approval_required запроса." })),
    }),
    async execute(
      _toolCallId: string,
      params: { proposalId: number; approvalId?: string },
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<{ result: string }>> {
      try {
        await ensureManager(ctx);
        const blocked = consumeApproval(
          params.approvalId,
          "coffee_timesheet_withdraw",
          { proposalId: params.proposalId },
          String(params.proposalId),
        );
        if (blocked) return blocked;
        const client = createClient(ctx);
        const data = await client.withdrawProposal(params.proposalId);
        return success(data);
      } catch (err: unknown) {
        return failure(err);
      }
    },
  });
}
