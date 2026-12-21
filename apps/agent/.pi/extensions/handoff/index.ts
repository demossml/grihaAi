import { Type } from "typebox";
import type { AgentToolResult, ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { getSessionContext } from "../user-rules/context.js";
import { getUsersService } from "../../../src/services/UsersService.js";
import { getHandoffService, type HandoffStatus } from "../../../src/services/handoff/HandoffService.js";
import { isTelegramHandoffEnabled } from "../../../src/services/telegram/flags.js";
import { getChatSetupService } from "../chat-setup/ChatSetupService.js";
import { assertCanReadChat } from "../../../src/services/documents/groupHistoryTools.js";

function identity(ctx: ExtensionContext): { userId: string; chatId?: string; threadId?: string } {
  const tctx = getSessionContext(ctx.sessionManager.getSessionId());
  if (!tctx?.userId) throw new Error("Session identity is required for handoff tools.");
  return {
    userId: tctx.userId,
    ...(tctx.chatId ? { chatId: tctx.chatId } : {}),
    ...(tctx.threadId ? { threadId: tctx.threadId } : {}),
  };
}

async function canAccessHandoffChat(userId: string, chatId: string): Promise<boolean> {
  const setup = getChatSetupService();
  const users = getUsersService();
  return assertCanReadChat(userId, chatId, {
    isConfiguredSync: (id) => setup.isConfiguredSync(id),
    canManage: (id) => users.canManage(id),
    isAllowed: (id, targetChatId) => users.isAllowed(id, targetChatId),
    listConfiguredChatIds: async () => (await setup.list()).filter((c) => c.status === "active").map((c) => c.chatId),
  });
}

export default function handoff(pi: ExtensionAPI): void {
  if (!isTelegramHandoffEnabled()) return;
  pi.registerTool({
    name: "handoff_create",
    label: "Create handoff",
    description: "Создать эскалацию вопроса человеку (assignee/SLA) из группы.",
    parameters: Type.Object({
      chatId: Type.Optional(Type.String()),
      reason: Type.String(),
      assignee: Type.Optional(Type.String()),
      slaMinutes: Type.Optional(Type.Number()),
      note: Type.Optional(Type.String()),
    }),
    async execute(
      _id: string,
      params: {
        chatId?: string;
        reason: string;
        assignee?: string;
        slaMinutes?: number;
        note?: string;
      },
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<{ result: string }>> {
      const { userId, chatId: ctxChat, threadId } = identity(ctx);
      const chatId = params.chatId ?? ctxChat;
      if (!chatId) {
        return { content: [{ type: "text", text: "Не определён chatId." }], details: { result: "" } };
      }
      if (!(await canAccessHandoffChat(userId, chatId))) {
        return { content: [{ type: "text", text: "Нет доступа к этому чату." }], details: { result: "" } };
      }
      const record = getHandoffService().create({
        workspaceId: chatId,
        chatId,
        threadId,
        userId,
        reason: params.reason,
        assignee: params.assignee,
        slaMinutes: params.slaMinutes,
        note: params.note,
      });
      const text = JSON.stringify(record);
      return { content: [{ type: "text", text }], details: { result: text } };
    },
  });

  pi.registerTool({
    name: "handoff_list",
    label: "List handoffs",
    description: "Список эскалаций чата; опционально по статусу.",
    parameters: Type.Object({
      chatId: Type.Optional(Type.String()),
      status: Type.Optional(
        Type.Union([
          Type.Literal("open"),
          Type.Literal("assigned"),
          Type.Literal("resolved"),
          Type.Literal("closed"),
        ]),
      ),
    }),
    async execute(
      _id: string,
      params: { chatId?: string; status?: HandoffStatus },
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<{ result: string }>> {
      const { userId, chatId: ctxChat } = identity(ctx);
      const chatId = params.chatId ?? ctxChat;
      if (!chatId) {
        return { content: [{ type: "text", text: "Не определён chatId." }], details: { result: "" } };
      }
      if (!(await canAccessHandoffChat(userId, chatId))) {
        return { content: [{ type: "text", text: "Нет доступа к этому чату." }], details: { result: "" } };
      }
      const svc = getHandoffService();
      const text = JSON.stringify({ items: svc.list(chatId, params.status), stats: svc.stats(chatId) }, null, 2);
      return { content: [{ type: "text", text }], details: { result: text } };
    },
  });

  pi.registerTool({
    name: "handoff_update",
    label: "Update handoff",
    description: "Обновить статус/assignee/заметку эскалации. Только owner/admin.",
    parameters: Type.Object({
      id: Type.String(),
      status: Type.Optional(
        Type.Union([
          Type.Literal("open"),
          Type.Literal("assigned"),
          Type.Literal("resolved"),
          Type.Literal("closed"),
        ]),
      ),
      assignee: Type.Optional(Type.String()),
      note: Type.Optional(Type.String()),
    }),
    async execute(
      _id: string,
      params: { id: string; status?: HandoffStatus; assignee?: string; note?: string },
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<{ result: string }>> {
      const { userId } = identity(ctx);
      if (!(await getUsersService().canManage(userId))) {
        return { content: [{ type: "text", text: "Недостаточно прав. Нужна роль owner или admin." }], details: { result: "" } };
      }
      const updated = getHandoffService().update(params.id, {
        status: params.status,
        assignee: params.assignee,
        note: params.note,
      });
      const text = JSON.stringify(updated ?? null);
      return { content: [{ type: "text", text }], details: { result: text } };
    },
  });
}
