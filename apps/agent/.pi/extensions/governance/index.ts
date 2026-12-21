import { Type } from "typebox";
import type { AgentToolResult, ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { getSessionContext } from "../user-rules/context.js";
import { getUsersService } from "../../../src/services/UsersService.js";
import { getCostGuard } from "../../../src/services/governance/GovernanceService.js";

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


}
