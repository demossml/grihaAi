/**
 * cleaning — P03 tool `cleaning_check`.
 *
 * Один tool: file_id(s) → vision (cleaning prompt) → validate → 5 строк →
 * запись в `~/.grish-ai/cleaning.sqlite`. Никаких расходов/отчётов.
 */
import { Type } from "typebox";
import type {
  AgentToolResult,
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import path from "node:path";
import { getConfigDir, loadConfig } from "@griha/config";
import { ApprovalService } from "../approval-gate/ApprovalService.js";
import { getSessionContext } from "../user-rules/context.js";
import { getUserRulesService } from "../user-rules/UserRulesService.js";
import { getChatSetupService } from "../chat-setup/ChatSetupService.js";
import { resolveOwnerId } from "../../../src/services/UsersService.js";
import { getCleaningService } from "../../../src/services/cleaning/service.js";
import { runCleaningCheck, startOfMskDay } from "../../../src/services/cleaning/run-check.js";
import { getDocumentsRepository } from "../../../src/services/documents/index.js";
import {
  maybeEscalateCleaningCheck,
  resolveEscalationPolicy,
  telegramMessageLink,
} from "../../../src/services/cleaning/escalation.js";
import { getCleaningNotifier } from "../../../src/services/cleaning/notify.js";
import {
  formatCleaningSummary,
  mskDayLabel,
  mskDayRange,
  parseDayRange,
  summarizeCleaningChecks,
} from "../../../src/services/cleaning/summary.js";
import { getUsersService } from "../../../src/services/UsersService.js";
import {
  DEFAULT_CLEANING_RETENTION_DAYS,
  applyCleaningRetention,
  formatRetentionPlan,
  planCleaningRetention,
} from "../../../src/services/cleaning/retention.js";
import { LocalMediaStorage } from "../../../src/services/documents/media-storage.js";
import { ModelRouter } from "../../../src/utils/routing/model-router.js";
import { createHttpVisionCaller } from "../../../src/utils/vision/http-vision.js";
import { downloadTelegramFileAsBase64 } from "../../../src/utils/telegram/telegram-files.js";

const realVision = createHttpVisionCaller();

const CheckSchema = Type.Object({
  fileId: Type.Optional(Type.String({ description: "Telegram file_id одного фото" })),
  fileIds: Type.Optional(
    Type.Array(Type.String(), { description: "Несколько file_id (альбом)" }),
  ),
  zone: Type.Optional(Type.String({ description: "Зона из подписи (приоритетнее модели)" })),
  caption: Type.Optional(Type.String({ description: "Подпись к фото (без имён в ответе)" })),
  messageId: Type.Optional(Type.String({ description: "Telegram message_id (для аудита)" })),
});

export default function cleaning(pi: ExtensionAPI): void {
  pi.registerTool({
    name: "cleaning_check",
    label: "Cleaning check",
    description:
      "Проверить уборку по фото: вердикт ok|remarks|bad|unknown, ровно 5 строк, без имён. " +
      "Не использовать для чеков/расходов.",
    parameters: CheckSchema,
    async execute(
      _toolCallId: string,
      params: {
        fileId?: string;
        fileIds?: string[];
        zone?: string;
        caption?: string;
        messageId?: string;
      },
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<{ ok: boolean; checkId?: string; verdict?: string }>> {
      const sessionId = ctx.sessionManager.getSessionId();
      const tctx = getSessionContext(sessionId);
      if (!tctx?.chatId) {
        return {
          content: [{ type: "text", text: "Нет контекста чата — проверка недоступна." }],
          details: { ok: false },
        };
      }

      const cfg = loadConfig();
      const botToken = cfg?.telegram?.botToken;
      if (!cfg || !botToken) {
        return {
          content: [{ type: "text", text: "Telegram не настроен — проверка недоступна." }],
          details: { ok: false },
        };
      }

      let visionConfig: ReturnType<ModelRouter["getConfig"]> | null = null;
      try {
        visionConfig = new ModelRouter(cfg).getConfig("vision");
      } catch {
        visionConfig = null;
      }

      const svc = getCleaningService();
      const repo = getDocumentsRepository();
      const chatId = tctx.chatId;
      const fileIds = params.fileIds?.length
        ? params.fileIds
        : params.fileId
          ? [params.fileId]
          : [];

      const outcome = await runCleaningCheck(
        {
          chatId,
          threadId: tctx.threadId,
          messageId: params.messageId,
          caption: params.caption,
          zone: params.zone,
          fileIds,
        },
        {
          getVision: () => (visionConfig ? { config: visionConfig, caller: realVision } : null),
          downloadImage: (id) => downloadTelegramFileAsBase64(botToken, id),
          record: (input) => svc.record(input),
          lookupMedia: (id) => {
            const media = repo.findMediaByFileId(chatId, id);
            return media
              ? {
                  fileUniqueId: media.fileUniqueId,
                  storageKey: media.storageKey,
                  messageId: media.messageId,
                }
              : undefined;
          },
          countToday: (id) => svc.countSince(id, startOfMskDay()),
        },
      );

      // P05: bad/unknown → owner DM (facts only, no names). Never breaks the reply.
      // Только при успешном vision (иначе это сетевой сбой, а не вердикт) и
      // не более 10 эскалаций на чат в сутки — защита от спама.
      const escalatedToday = svc.countEscalatedSince(chatId, startOfMskDay());
      if (outcome.record && outcome.ok && escalatedToday < 10) {
        try {
          const rules = [
            ...getUserRulesService().getHardRules(chatId),
            ...getUserRulesService().getSoftRules(chatId),
          ];
          const setup = await getChatSetupService().get(chatId);
          const notify = getCleaningNotifier();
          if (notify) {
            await maybeEscalateCleaningCheck(outcome.record, {
              policy: resolveEscalationPolicy(rules),
              ownerId: resolveOwnerId(cfg) ?? setup?.addedByUserId,
              chatTitle: setup?.chatTitle,
              messageLink: telegramMessageLink(chatId, outcome.record.messageId),
              send: (to, text, extra) => notify(to, text, extra),
              markEscalated: (id) => void svc.markEscalated(id),
            });
          }
        } catch {
          /* escalation is best-effort */
        }
      }

      return {
        content: [{ type: "text", text: outcome.text }],
        details: {
          ok: outcome.ok,
          checkId: outcome.record?.id,
          verdict: outcome.record?.verdict ?? "unknown",
        },
      };
    },
  });

  const SummarySchema = Type.Object({
    chatId: Type.Optional(Type.String({ description: "Chat id; default — текущий чат" })),
    threadId: Type.Optional(Type.String({ description: "Тема; default — текущая тема" })),
    from: Type.Optional(Type.String({ description: "YYYY-MM-DD или ISO (MSK)" })),
    to: Type.Optional(Type.String({ description: "YYYY-MM-DD или ISO (MSK, включительно)" })),
  });

  pi.registerTool({
    name: "cleaning_summary",
    label: "Cleaning summary",
    description:
      "Сводка проверок уборки за смену/день: количество, вердикты, требуют внимания, зоны. " +
      "Только из cleaning_checks; цифры не выдумываются.",
    parameters: SummarySchema,
    async execute(
      _toolCallId: string,
      params: { chatId?: string; threadId?: string; from?: string; to?: string },
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<{ ok: boolean; counts?: unknown }>> {
      const tctx = getSessionContext(ctx.sessionManager.getSessionId());
      if (!tctx?.chatId) {
        return {
          content: [{ type: "text", text: "Нет контекста чата — сводка недоступна." }],
          details: { ok: false },
        };
      }
      const requestedChat = params.chatId?.trim() || tctx.chatId;
      if (requestedChat !== tctx.chatId) {
        const canManage = await getUsersService().canManage(tctx.userId);
        if (!canManage) {
          return {
            content: [{ type: "text", text: "Нет доступа к чужой группе." }],
            details: { ok: false },
          };
        }
      }

      let range = mskDayRange();
      if (params.from || params.to) {
        const parsed = parseDayRange(params.from, params.to);
        if (!parsed) {
          return {
            content: [{ type: "text", text: "Некорректная дата. Формат: YYYY-MM-DD." }],
            details: { ok: false },
          };
        }
        range = {
          from: parsed.from ?? range.from,
          to: parsed.to ?? new Date().toISOString(),
        };
      }

      const svc = getCleaningService();
      const threadId =
        params.threadId !== undefined
          ? params.threadId || undefined
          : requestedChat === tctx.chatId
            ? tctx.threadId
            : undefined;
      const records = svc.list({
        chatId: requestedChat,
        threadId,
        from: range.from,
        to: range.to,
        limit: 500,
      });
      const counts = summarizeCleaningChecks(records);
      const setup = await getChatSetupService().get(requestedChat);
      const text = formatCleaningSummary(counts, {
        dayLabel: mskDayLabel(),
        chatTitle: setup?.chatTitle,
        threadId,
      });
      return {
        content: [{ type: "text", text }],
        details: { ok: true, counts },
      };
    },
  });

  const RetentionSchema = Type.Object({
    dryRun: Type.Optional(
      Type.Boolean({ description: "Default true — только показать план" }),
    ),
    confirm: Type.Optional(
      Type.Boolean({ description: "true + dryRun=false → удалить (owner/admin)" }),
    ),
    retentionDays: Type.Optional(
      Type.Number({ description: `Срок хранения, default ${DEFAULT_CLEANING_RETENTION_DAYS}` }),
    ),
    approvalId: Type.Optional(
      Type.String({
        description:
          "Required for destructive confirm=true + dryRun=false: approved approval_required(action='cleaning_retention', arguments={confirm:true,dryRun:false}) id.",
      }),
    ),
  });

  pi.registerTool({
    name: "cleaning_retention",
    label: "Cleaning retention",
    description:
      "Retention cleaning-медиа (default 30 дней). По умолчанию dry-run; удаление — " +
      "только confirm=true + dryRun=false. Чеки/expenses не трогает.",
    parameters: RetentionSchema,
    async execute(
      _toolCallId: string,
      params: {
        dryRun?: boolean;
        confirm?: boolean;
        retentionDays?: number;
        approvalId?: string;
      },
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<{ ok: boolean; deleted?: number }>> {
      const tctx = getSessionContext(ctx.sessionManager.getSessionId());
      if (!tctx?.chatId) {
        return {
          content: [{ type: "text", text: "Нет контекста чата." }],
          details: { ok: false },
        };
      }
      if (!(await getUsersService().canManage(tctx.userId))) {
        return {
          content: [{ type: "text", text: "Только owner/admin." }],
          details: { ok: false },
        };
      }

      const days = Math.min(
        Math.max(Number(params.retentionDays ?? DEFAULT_CLEANING_RETENTION_DAYS) || 0, 1),
        3650,
      );
      const now = new Date();
      const cutoff = new Date(now.getTime() - days * 24 * 60 * 60 * 1000).toISOString();
      const svc = getCleaningService();
      const repo = getDocumentsRepository();
      const records = svc.findOlderThan(cutoff);
      const plan = planCleaningRetention({
        records,
        retentionDays: days,
        now,
        isReferenced: (r) => {
          if (!r.fileUniqueId) return true;
          return (
            repo.countExpenseRefsByFileUniqueId(r.chatId, r.fileUniqueId) > 0 ||
            repo.countArchiveRefsByFileUniqueId(r.chatId, r.fileUniqueId) > 0
          );
        },
      });

      const confirm = params.confirm === true && params.dryRun !== true;
      if (confirm) {
        if (!params.approvalId) {
          const text = JSON.stringify({
            ok: false,
            code: "APPROVAL_REQUIRED",
            message:
              "Для удаления сначала запросите approval_required(action='cleaning_retention', arguments={dryRun:false, confirm:true}) и передайте approvalId.",
          });
          return { content: [{ type: "text", text }], details: { ok: false } };
        }
        const approvals = new ApprovalService(path.join(getConfigDir(), "approvals.sqlite"));
        approvals.init();
        try {
          const check = approvals.consumeAction(params.approvalId, {
            action: "cleaning_retention",
            args: {
              dryRun: false,
              confirm: true,
              retentionDays: params.retentionDays,
            },
          });
          if (!check.ok) {
            const text = JSON.stringify({
              ok: false,
              code: "APPROVAL_INVALID",
              message: `Approval not valid: ${check.code ?? "unknown"}`,
            });
            return { content: [{ type: "text", text }], details: { ok: false } };
          }
        } finally {
          approvals.close();
        }
      }
      const storage = new LocalMediaStorage();
      const result = await applyCleaningRetention(plan, {
        confirm,
        deleteFile: (key) => storage.delete(key),
        deleteMediaRow: (chatId, key) => {
          repo.deleteMediaByStorageKey(chatId, key);
        },
        clearStorageKey: (id) => svc.clearStorageKey(id),
      });
      const text = formatRetentionPlan(plan, result, { retentionDays: days });
      return {
        content: [{ type: "text", text }],
        details: { ok: true, deleted: result.deleted },
      };
    },
  });
}
