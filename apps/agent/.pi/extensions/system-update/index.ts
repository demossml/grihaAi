/**
 * system_update — tool для агента: самообновление с GitHub (только владелец).
 * Не принимает URL. Данные ~/.grish-ai не трогает.
 */
import path from "node:path";
import { Type } from "typebox";
import type { AgentToolResult, ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { getConfigDir } from "@griha/config";
import { SystemUpdateService } from "../../../src/services/update/SystemUpdateService.js";
import { defaultUpdateSnapshot } from "../../../src/services/update/snapshot.js";
import { isOwnerUserId } from "../../../src/services/update/owner.js";
import { getSessionContext } from "../user-rules/context.js";
import { ApprovalService } from "../approval-gate/ApprovalService.js";

export default function systemUpdate(pi: ExtensionAPI): void {
  pi.registerTool({
    name: "system_update",
    label: "System update",
    description:
      "Обновить код Griha с GitHub demossml/grihaAi (main), только владелец бота. " +
      "Не принимает URL. Данные ~/.grish-ai не трогает.",
    parameters: Type.Object({
      action: Type.Union([Type.Literal("status"), Type.Literal("run")], {
        description: "status | run",
      }),
      approvalId: Type.Optional(
        Type.String({
          description:
            "Required for run: id of an approved approval_required(action='system_update', arguments={action:'run'}) request.",
        }),
      ),
    }),
    async execute(
      _id: string,
      params: { action: "status" | "run"; approvalId?: string },
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<{ result: string }>> {
      const userId = getSessionContext(ctx.sessionManager.getSessionId())?.userId;
      if (!isOwnerUserId(userId)) {
        const text = JSON.stringify({ ok: false, code: "DENY", message: "Только владелец бота." });
        return { content: [{ type: "text", text }], details: { result: text } };
      }
      if (params.action === "run") {
        if (!params.approvalId) {
          const text = JSON.stringify({
            ok: false,
            code: "APPROVAL_REQUIRED",
            message:
              "Сначала запросите approval_required с action='system_update' и arguments={action:'run'}, затем передайте approvalId.",
          });
          return { content: [{ type: "text", text }], details: { result: text } };
        }
        const approvals = new ApprovalService(path.join(getConfigDir(), "approvals.sqlite"));
        approvals.init();
        try {
          const check = approvals.consumeAction(params.approvalId, {
            action: "system_update",
            args: { action: "run" },
          });
          if (!check.ok) {
            const text = JSON.stringify({
              ok: false,
              code: "APPROVAL_INVALID",
              message: `Approval not valid: ${check.code ?? "unknown"}`,
            });
            return { content: [{ type: "text", text }], details: { result: text } };
          }
        } finally {
          approvals.close();
        }
      }
      const svc = new SystemUpdateService({
        repoDir: process.cwd(),
        assertOwner: (u) => isOwnerUserId(u),
        snapshot: defaultUpdateSnapshot,
      });
      const result =
        params.action === "run" ? await svc.run({ userId, fromCli: false }) : await svc.status();
      const text = JSON.stringify(result);
      return { content: [{ type: "text", text }], details: { result: text } };
    },
  });
}
