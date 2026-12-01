/**
 * workspace — U05 tool `owner_digest`.
 *
 * Owner/admin only. Cross-chat summary for one or all workspaces: counts,
 * expense sums and cleaning verdicts. No raw message text, no user names.
 */
import { Type } from "typebox";
import type {
  AgentToolResult,
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { getSessionContext } from "../user-rules/context.js";
import { getUsersService } from "../../../src/services/UsersService.js";
import { getWorkspaceService } from "../../../src/services/workspace/WorkspaceService.js";
import { runOwnerDigest } from "../../../src/services/workspace/ownerDigest.js";
import { getDocumentsRepository } from "../../../src/services/documents/index.js";
import { getCleaningService } from "../../../src/services/cleaning/service.js";

const DigestSchema = Type.Object({
  sinceHours: Type.Optional(
    Type.Number({ description: "Период в часах: 1–168, по умолчанию 24" }),
  ),
  workspaceId: Type.Optional(
    Type.String({ description: "Только один workspace (id); пусто — все" }),
  ),
});

export default function workspace(pi: ExtensionAPI): void {
  pi.registerTool({
    name: "owner_digest",
    label: "Owner digest",
    description:
      "Сводка владельцу по workspace: сообщения, медиа, расходы, вердикты уборки за период. " +
      "Только owner/admin, только счётчики — без текстов и имён. В группы не отправлять.",
    parameters: DigestSchema,
    async execute(
      _toolCallId: string,
      params: { sinceHours?: number; workspaceId?: string },
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<{ ok: boolean; workspaces?: number; hours?: number }>> {
      const tctx = getSessionContext(ctx.sessionManager.getSessionId());
      const svc = getWorkspaceService();
      const repo = getDocumentsRepository();
      const cleaning = getCleaningService();

      const result = await runOwnerDigest(
        {
          userId: tctx?.userId,
          chatId: tctx?.chatId,
          sinceHours: params.sinceHours,
          workspaceId: params.workspaceId,
        },
        {
          canManage: (id) => getUsersService().canManage(id),
          listWorkspaces: () => svc.list(),
          listBindings: (workspaceId) => svc.listBindings(workspaceId),
          archiveCounts: (chatIds, sinceIso) => repo.summarizeArchiveSince(chatIds, sinceIso),
          expenses: (q) => repo.listExpenseRowsForReport(q),
          cleaningChecks: (q) => cleaning.list(q),
        },
      );

      return {
        content: [{ type: "text", text: result.text }],
        details: { ok: result.ok, workspaces: result.workspaces, hours: result.hours },
      };
    },
  });
}
