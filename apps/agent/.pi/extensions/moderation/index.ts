import { Type } from "typebox";
import type { AgentToolResult, ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { getSessionContext } from "../user-rules/context.js";
import { getUsersService } from "../../../src/services/UsersService.js";
import { getModerationService } from "../../../src/services/moderation/ModerationService.js";
import type { ModerationDecisionStatus } from "../../../src/services/moderation/types.js";
import { isTelegramModerationEnabled } from "../../../src/services/telegram/flags.js";

function identity(ctx: ExtensionContext): { userId: string; chatId?: string } {
  const tctx = getSessionContext(ctx.sessionManager.getSessionId());
  if (tctx) {
    if (!tctx.userId || tctx.userId === "owner") throw new Error("identity_required: Telegram/PWA tool path requires a real user id");
    return { userId: tctx.userId, ...(tctx.chatId ? { chatId: tctx.chatId } : {}) };
  }
  return { userId: "owner" };
}

export default function moderation(pi: ExtensionAPI): void {
  if (!isTelegramModerationEnabled()) return;
  pi.registerTool({
    name: "moderation_rules_add",
    label: "Add moderation rule",
    description: "Добавить детерминированное правило модерации (links | keyword | flood). Только owner/admin.",
    parameters: Type.Object({
      workspaceId: Type.Optional(Type.String()),
      chatId: Type.Optional(Type.String()),
      kind: Type.Union([Type.Literal("links"), Type.Literal("keyword"), Type.Literal("flood")]),
      pattern: Type.Optional(Type.String()),
      threshold: Type.Optional(Type.Number()),
      windowSeconds: Type.Optional(Type.Number()),
      action: Type.Union([Type.Literal("delete"), Type.Literal("restrict"), Type.Literal("notify_owner")]),
    }),
    async execute(
      _id: string,
      params: {
        workspaceId?: string;
        chatId?: string;
        kind: "links" | "keyword" | "flood";
        pattern?: string;
        threshold?: number;
        windowSeconds?: number;
        action: "delete" | "restrict" | "notify_owner";
      },
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<{ ruleId?: string }>> {
      const { userId, chatId: ctxChat } = identity(ctx);
      if (!(await getUsersService().canManage(userId))) {
        return { content: [{ type: "text", text: "Недостаточно прав. Нужна роль owner или admin." }], details: {} };
      }
      const chatId = params.chatId ?? ctxChat;
      if (!chatId) {
        return { content: [{ type: "text", text: "Не определён chatId." }], details: {} };
      }
      const rule = getModerationService().addRule({
        workspaceId: params.workspaceId ?? chatId,
        chatId,
        kind: params.kind,
        pattern: params.pattern,
        threshold: params.threshold,
        windowSeconds: params.windowSeconds,
        action: params.action,
      });
      const text = JSON.stringify(rule);
      return { content: [{ type: "text", text }], details: { ruleId: rule.id } };
    },
  });

  pi.registerTool({
    name: "moderation_rules_list",
    label: "List moderation rules",
    description: "Список правил модерации чата. Read-only.",
    parameters: Type.Object({ chatId: Type.Optional(Type.String()) }),
    async execute(
      _id: string,
      params: { chatId?: string },
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<{ result: string }>> {
      const { chatId: ctxChat } = identity(ctx);
      const text = JSON.stringify(getModerationService().listRules(params.chatId ?? ctxChat), null, 2);
      return { content: [{ type: "text", text }], details: { result: text } };
    },
  });

  pi.registerTool({
    name: "moderation_rules_remove",
    label: "Remove moderation rule",
    description: "Удалить правило модерации по id. Только owner/admin.",
    parameters: Type.Object({ id: Type.String() }),
    async execute(
      _id: string,
      params: { id: string },
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<{ removed: boolean }>> {
      const { userId } = identity(ctx);
      if (!(await getUsersService().canManage(userId))) {
        return { content: [{ type: "text", text: "Недостаточно прав." }], details: { removed: false } };
      }
      const removed = getModerationService().removeRule(params.id);
      return { content: [{ type: "text", text: removed ? "Правило удалено." : "Правило не найдено." }], details: { removed } };
    },
  });

  pi.registerTool({
    name: "moderation_review",
    label: "Moderation review queue",
    description: "Очередь кандидатов на модерацию (dry-run, без текста сообщений).",
    parameters: Type.Object({ chatId: Type.Optional(Type.String()), status: Type.Optional(Type.String()) }),
    async execute(
      _id: string,
      params: { chatId?: string; status?: string },
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<{ result: string }>> {
      const { chatId: ctxChat } = identity(ctx);
      const chatId = params.chatId ?? ctxChat;
      if (!chatId) {
        return { content: [{ type: "text", text: "Не определён chatId." }], details: { result: "" } };
      }
      const svc = getModerationService();
      const items = params.status
        ? svc.listDecisions(chatId, params.status as ModerationDecisionStatus)
        : svc.reviewQueue(chatId);
      const text = JSON.stringify(items, null, 2);
      return { content: [{ type: "text", text }], details: { result: text } };
    },
  });

  pi.registerTool({
    name: "moderation_decide",
    label: "Approve or reject moderation decision",
    description: "Одобрить или отклонить кандидата модерации. Только owner/admin; действие всё ещё dry-run до moderation_execute.",
    parameters: Type.Object({ id: Type.String(), approve: Type.Boolean() }),
    async execute(
      _id: string,
      params: { id: string; approve: boolean },
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<{ ok: boolean }>> {
      const { userId } = identity(ctx);
      if (!(await getUsersService().canManage(userId))) {
        return { content: [{ type: "text", text: "Недостаточно прав." }], details: { ok: false } };
      }
      const ok = getModerationService().decide(params.id, params.approve, userId);
      return { content: [{ type: "text", text: ok ? "Решение сохранено." : "Решение не найдено или уже принято." }], details: { ok } };
    },
  });

  pi.registerTool({
    name: "moderation_execute",
    label: "Execute approved moderation decision",
    description: "Выполнить одобренное решение. По умолчанию dry-run; dryRun=false запускает delete/restrict через Telegram executor.",
    parameters: Type.Object({ id: Type.String(), dryRun: Type.Optional(Type.Boolean()) }),
    async execute(
      _id: string,
      params: { id: string; dryRun?: boolean },
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<{ result: string }>> {
      const { userId } = identity(ctx);
      if (!(await getUsersService().canManage(userId))) {
        return { content: [{ type: "text", text: "Недостаточно прав." }], details: { result: "" } };
      }
      const result = await getModerationService().executeDecision(params.id, userId, params.dryRun);
      const text = JSON.stringify(result);
      return { content: [{ type: "text", text }], details: { result: text } };
    },
  });

  pi.registerTool({
    name: "moderation_stats",
    label: "Moderation stats",
    description: "Сводка очереди модерации по чату.",
    parameters: Type.Object({ chatId: Type.Optional(Type.String()) }),
    async execute(
      _id: string,
      params: { chatId?: string },
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<{ result: string }>> {
      const { chatId: ctxChat } = identity(ctx);
      const chatId = params.chatId ?? ctxChat;
      const text = JSON.stringify(chatId ? getModerationService().stats(chatId) : {});
      return { content: [{ type: "text", text }], details: { result: text } };
    },
  });
}
