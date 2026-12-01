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

const SkillTargetSchema = Type.Object({
  skill: Type.String({ description: "Имя skill (например cleaning-check)" }),
  workspaceId: Type.Optional(
    Type.String({ description: "Workspace id; пусто — workspace текущего чата" }),
  ),
});

const SkillListSchema = Type.Object({
  workspaceId: Type.Optional(
    Type.String({ description: "Workspace id; пусто — workspace текущего чата" }),
  ),
});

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

  // ── U09: skill allow-list per workspace (owner/admin) ─────────────────────
  async function requireManager(
    ctx: ExtensionContext,
  ): Promise<{ ok: true; userId: string; chatId?: string } | { ok: false; text: string }> {
    const tctx = getSessionContext(ctx.sessionManager.getSessionId());
    if (!tctx?.userId) return { ok: false, text: "Нет контекста пользователя." };
    if (!(await getUsersService().canManage(tctx.userId))) {
      return { ok: false, text: "Менять настройки workspace может только владелец или админ." };
    }
    return { ok: true, userId: tctx.userId, chatId: tctx.chatId };
  }

  function resolveWorkspaceId(chatId: string | undefined, explicit?: string): string | undefined {
    if (explicit) return explicit;
    if (!chatId) return undefined;
    return getWorkspaceService().getByChat(chatId)?.id;
  }

  pi.registerTool({
    name: "workspace_skill_list",
    label: "Workspace skills",
    description:
      "Показать включённые skills workspace. Пусто = все skills (legacy). Только owner/admin.",
    parameters: SkillListSchema,
    async execute(
      _toolCallId: string,
      params: { workspaceId?: string },
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<{ ok: boolean; count?: number }>> {
      const guard = await requireManager(ctx);
      if (!guard.ok) return { content: [{ type: "text", text: guard.text }], details: { ok: false } };
      const svc = getWorkspaceService();
      const workspaceId = resolveWorkspaceId(guard.chatId, params.workspaceId);
      if (!workspaceId) {
        return {
          content: [
            { type: "text", text: "Чат не привязан к workspace — сначала workspace_bind_chat." },
          ],
          details: { ok: false },
        };
      }
      const ws = svc.get(workspaceId);
      if (!ws) {
        return { content: [{ type: "text", text: `Workspace ${workspaceId} не найден.` }], details: { ok: false } };
      }
      const enabled = svc.listSkills(workspaceId);
      const text =
        enabled.length === 0
          ? `Workspace ${ws.name} (${ws.id}): ограничений нет — доступны все skills.`
          : [
              `Workspace ${ws.name} (${ws.id}) — включено ${enabled.length}:`,
              ...enabled.map((s) => `- ${s.skillId}${s.enabled ? "" : " (выключен)"}`),
            ].join("\n");
      return { content: [{ type: "text", text }], details: { ok: true, count: enabled.length } };
    },
  });

  async function toggleSkill(
    ctx: ExtensionContext,
    params: { skill: string; workspaceId?: string },
    enabled: boolean,
  ): Promise<AgentToolResult<{ ok: boolean; workspaceId?: string; skill?: string }>> {
    const guard = await requireManager(ctx);
    if (!guard.ok) return { content: [{ type: "text", text: guard.text }], details: { ok: false } };
    const svc = getWorkspaceService();
    const workspaceId = resolveWorkspaceId(guard.chatId, params.workspaceId);
    if (!workspaceId) {
      return {
        content: [{ type: "text", text: "Чат не привязан к workspace — сначала workspace_bind_chat." }],
        details: { ok: false },
      };
    }
    const skill = String(params.skill ?? "").trim();
    if (!skill) {
      return { content: [{ type: "text", text: "Нужно имя skill." }], details: { ok: false } };
    }
    svc.setSkill(workspaceId, skill, enabled);
    return {
      content: [
        {
          type: "text",
          text: `${enabled ? "Включён" : "Выключен"} skill ${skill} для workspace ${workspaceId}.`,
        },
      ],
      details: { ok: true, workspaceId, skill },
    };
  }

  pi.registerTool({
    name: "workspace_skill_enable",
    label: "Enable skill",
    description: "Включить skill для workspace (owner/admin). core включён всегда.",
    parameters: SkillTargetSchema,
    async execute(_id, params, _s, _u, ctx) {
      return toggleSkill(ctx, params, true);
    },
  });

  pi.registerTool({
    name: "workspace_skill_disable",
    label: "Disable skill",
    description: "Выключить skill для workspace (owner/admin). core выключить нельзя.",
    parameters: SkillTargetSchema,
    async execute(_id, params, _s, _u, ctx) {
      if (String(params.skill).trim() === "core") {
        return {
          content: [{ type: "text", text: "Skill core отключить нельзя." }],
          details: { ok: false },
        };
      }
      return toggleSkill(ctx, params, false);
    },
  });
}
