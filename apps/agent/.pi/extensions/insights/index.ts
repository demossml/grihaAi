import { Type } from "typebox";
import type { AgentToolResult, ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { getSessionContext } from "../user-rules/context.js";
import { getDocumentsRepository } from "../../../src/services/documents/index.js";
import { getGroupMemoryService } from "../../../src/services/memory/GroupMemoryService.js";
import { getModerationService } from "../../../src/services/moderation/ModerationService.js";
import { getHandoffService } from "../../../src/services/handoff/HandoffService.js";
import { GroupAnalyticsService } from "../../../src/services/analytics/GroupAnalyticsService.js";
import { isTelegramInsightsEnabled } from "../../../src/services/telegram/flags.js";

export default function insights(pi: ExtensionAPI): void {
  if (!isTelegramInsightsEnabled()) return;
  pi.registerTool({
    name: "group_insights",
    label: "Group insights",
    description:
      "Агрегаты группы за период: сообщения, медиа, расходы, решения, вопросы, модерация, handoff. Без сырых текстов и ПДн.",
    parameters: Type.Object({
      chatId: Type.Optional(Type.String({ description: "Default: current chat" })),
      sinceHours: Type.Optional(Type.Number({ description: "1..168, default 24" })),
    }),
    async execute(
      _id: string,
      params: { chatId?: string; sinceHours?: number },
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<{ result: string }>> {
      const tctx = getSessionContext(ctx.sessionManager.getSessionId());
      const chatId = params.chatId?.trim() || tctx?.chatId;
      if (!chatId) {
        return { content: [{ type: "text", text: "Не определён chatId." }], details: { result: "" } };
      }
      const service = new GroupAnalyticsService({
        documents: getDocumentsRepository(),
        memory: getGroupMemoryService(),
        moderation: getModerationService(),
        handoffs: getHandoffService(),
      });
      const insights = await service.buildInsights(chatId, params.sinceHours ?? 24);
      const text = JSON.stringify(insights, null, 2);
      return { content: [{ type: "text", text }], details: { result: text } };
    },
  });
}
