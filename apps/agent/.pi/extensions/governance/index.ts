import { Type } from "typebox";
import type { AgentToolResult, ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { getSessionContext } from "../user-rules/context.js";
import { getUsersService } from "../../../src/services/UsersService.js";
import { getCostGuard, getToolRegistryService } from "../../../src/services/governance/GovernanceService.js";

function resolveIdentity(ctx: ExtensionContext): { userId?: string; workspaceId?: string } {
  const tctx = getSessionContext(ctx.sessionManager.getSessionId());
  return { userId: tctx?.userId, workspaceId: tctx?.chatId };
}

export default function governance(pi: ExtensionAPI): void {
  pi.registerTool({
    name: "cost_status",
    label: "Cost guard status",
    description:
      "Месячный расход и статус бюджета workspace (без секретов). workspaceId по умолчанию — текущий чат.",
    parameters: Type.Object({
      workspaceId: Type.Optional(Type.String({ description: "Workspace/chat id; default current chat" })),
    }),
    async execute(
      _toolCallId: string,
      params: { workspaceId?: string },
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<{ result: string }>> {
      const { workspaceId: ctxWorkspace } = resolveIdentity(ctx);
      const workspaceId = params.workspaceId?.trim() || ctxWorkspace;
      if (!workspaceId) {
        return { content: [{ type: "text", text: "Не определён workspace." }], details: { result: "" } };
      }
      const status = getCostGuard().checkBudget(workspaceId);
      const text = JSON.stringify(status);
      return { content: [{ type: "text", text }], details: { result: text } };
    },
  });

  pi.registerTool({
    name: "budget_set",
    label: "Set workspace budget",
    description: "Установить месячный лимит расходов workspace в центах. Только owner/admin.",
    parameters: Type.Object({
      workspaceId: Type.Optional(Type.String()),
      monthlyLimitCents: Type.Number({ minimum: 0 }),
    }),
    async execute(
      _toolCallId: string,
      params: { workspaceId?: string; monthlyLimitCents: number },
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<{ ok: boolean }>> {
      const { userId, workspaceId: ctxWorkspace } = resolveIdentity(ctx);
      if (!userId || !(await getUsersService().canManage(userId))) {
        return { content: [{ type: "text", text: "Недостаточно прав. Нужна роль owner или admin." }], details: { ok: false } };
      }
      const workspaceId = params.workspaceId?.trim() || ctxWorkspace;
      if (!workspaceId) {
        return { content: [{ type: "text", text: "Не определён workspace." }], details: { ok: false } };
      }
      getCostGuard().setBudget(workspaceId, params.monthlyLimitCents);
      const status = getCostGuard().checkBudget(workspaceId);
      return { content: [{ type: "text", text: JSON.stringify(status) }], details: { ok: true } };
    },
  });

  pi.registerTool({
    name: "tool_registry_list",
    label: "List governed tools",
    description: "Список зарегистрированных tools с risk/scopes/requiresApproval.",
    parameters: Type.Object({
      workspaceId: Type.Optional(Type.String()),
    }),
    async execute(
      _toolCallId: string,
      params: { workspaceId?: string },
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<{ result: string }>> {
      const { workspaceId: ctxWorkspace } = resolveIdentity(ctx);
      const tools = getToolRegistryService().list(params.workspaceId?.trim() || ctxWorkspace);
      const text = JSON.stringify(tools, null, 2);
      return { content: [{ type: "text", text }], details: { result: text } };
    },
  });

  pi.registerTool({
    name: "tool_authorize",
    label: "Authorize governed tool",
    description:
      "Проверить, разрешён ли tool в workspace и требуется ли approval; пишет audit-запись.",
    parameters: Type.Object({
      toolName: Type.String(),
      workspaceId: Type.Optional(Type.String()),
      hasApproval: Type.Optional(Type.Boolean()),
    }),
    async execute(
      _toolCallId: string,
      params: { toolName: string; workspaceId?: string; hasApproval?: boolean },
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<{ result: string }>> {
      const { userId, workspaceId: ctxWorkspace } = resolveIdentity(ctx);
      const result = getToolRegistryService().authorize({
        toolName: params.toolName,
        userId,
        workspaceId: params.workspaceId?.trim() || ctxWorkspace,
        hasApproval: params.hasApproval === true,
      });
      const text = JSON.stringify(result);
      return { content: [{ type: "text", text }], details: { result: text } };
    },
  });
}
