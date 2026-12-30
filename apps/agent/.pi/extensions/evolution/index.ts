import { Type } from "typebox";
import type { AgentToolResult, ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { createEvolutionClientFromEnv, parseEvolutionCommand } from "@griha/core";
import { getSessionContext } from "../user-rules/context.js";
import { isOwnerUserId } from "../../../src/services/update/owner.js";

function deny<T>(): AgentToolResult<T> {
  return {
    content: [{ type: "text", text: "Инструменты Evolution доступны только владельцу." }],
    details: { ok: false, error: "permission_denied" } as T,
  };
}

function result<T>(value: unknown): AgentToolResult<T> {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return {
    content: [{ type: "text", text }],
    details: (value && typeof value === "object" ? value : { ok: true, result: value }) as T,
  };
}

function ownerContext(ctx: ExtensionContext) {
  const tctx = getSessionContext(ctx.sessionManager.getSessionId());
  if (!tctx?.userId || !isOwnerUserId(tctx.userId)) return null;
  return {
    tctx,
    conversationId: tctx.chatId ? `tg:${tctx.chatId}` : undefined,
  };
}

export default function evolutionExtension(pi: ExtensionAPI): void {
  const client = createEvolutionClientFromEnv();

  pi.registerTool({
    name: "evolution_start_investigation",
    label: "Start Evolution investigation",
    description:
      "Запустить расследование контура Grisha Evolution (только владелец). Используй для «подними контур исследования», «исследуй последние N сообщений», «проверь ошибки за час», «Гриша, ты ошибся».",
    parameters: Type.Object({
      question: Type.Optional(Type.String()),
      trigger: Type.Optional(Type.String()),
      scope: Type.Optional(Type.Unknown()),
      context: Type.Optional(Type.Unknown()),
      budget: Type.Optional(Type.Unknown()),
    }),
    async execute(
      _toolCallId: string,
      params: {
        question?: string;
        trigger?: string;
        scope?: Record<string, unknown>;
        context?: Record<string, unknown>;
        budget?: Record<string, unknown>;
      },
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<Record<string, unknown>>> {
      const owner = ownerContext(ctx);
      if (!owner) return deny<Record<string, unknown>>();
      if (!client?.configured) {
        return result({ ok: false, error: "evolution_not_configured" });
      }
      const text = params.question?.trim() ?? "";
      const parsed = parseEvolutionCommand({
        text,
        conversationId: owner.conversationId,
        turnId: owner.tctx.correlationId,
        messageIds: owner.tctx.messageId ? [owner.tctx.messageId] : undefined,
        channel: "telegram",
      });
      const scope = parsed?.scope ?? params.scope ?? {
        kind: "last_window",
        from: new Date(Date.now() - 86_400_000).toISOString(),
        to: new Date().toISOString(),
        ...(owner.conversationId ? { conversation_id: owner.conversationId } : {}),
      };
      const context = {
        ...(owner.conversationId ? { conversation_id: owner.conversationId } : {}),
        ...(owner.tctx.correlationId ? { turn_id: owner.tctx.correlationId } : {}),
        ...(owner.tctx.messageId ? { message_ids: [owner.tctx.messageId] } : {}),
        channel: "telegram",
        ...(parsed?.context ?? {}),
        ...(params.context ?? {}),
        ...(parsed?.trigger === "user_feedback" && text ? { correction: text } : {}),
      };
      try {
        const res = await client.startInvestigation({
          trigger: parsed?.trigger ?? params.trigger ?? "manual",
          question: text || parsed?.question || "Исследуй инцидент по логам.",
          scope,
          context,
          budget: params.budget ?? parsed?.budget,
        });
        return result(res);
      } catch (err) {
        return result({ ok: false, error: err instanceof Error ? err.message : "evolution_request_failed" });
      }
    },
  });

  pi.registerTool({
    name: "evolution_get_investigation",
    label: "Get Evolution investigation",
    description: "Получить статус расследования Evolution по investigation_id (только владелец).",
    parameters: Type.Object({ investigation_id: Type.String() }),
    async execute(
      _toolCallId: string,
      params: { investigation_id: string },
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<Record<string, unknown>>> {
      if (!ownerContext(ctx)) return deny<Record<string, unknown>>();
      if (!client?.configured) return result({ ok: false, error: "evolution_not_configured" });
      try {
        return result(await client.getInvestigation(params.investigation_id));
      } catch (err) {
        return result({ ok: false, error: err instanceof Error ? err.message : "evolution_request_failed" });
      }
    },
  });

  pi.registerTool({
    name: "evolution_get_report",
    label: "Get Evolution report",
    description: "Получить отчёт расследования Evolution по report_id (только владелец).",
    parameters: Type.Object({ report_id: Type.String() }),
    async execute(
      _toolCallId: string,
      params: { report_id: string },
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<Record<string, unknown>>> {
      if (!ownerContext(ctx)) return deny<Record<string, unknown>>();
      if (!client?.configured) return result({ ok: false, error: "evolution_not_configured" });
      try {
        return result(await client.getReport(params.report_id));
      } catch (err) {
        return result({ ok: false, error: err instanceof Error ? err.message : "evolution_request_failed" });
      }
    },
  });

  pi.registerTool({
    name: "evolution_list_errors",
    label: "List Evolution errors",
    description: "Показать сгруппированные ошибки Evolution (только владелец).",
    parameters: Type.Object({
      status: Type.Optional(Type.String()),
      limit: Type.Optional(Type.Number()),
    }),
    async execute(
      _toolCallId: string,
      params: { status?: string; limit?: number },
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<Record<string, unknown>>> {
      if (!ownerContext(ctx)) return deny<Record<string, unknown>>();
      if (!client?.configured) return result({ ok: false, error: "evolution_not_configured" });
      try {
        return result(await client.listErrors(params.status, params.limit));
      } catch (err) {
        return result({ ok: false, error: err instanceof Error ? err.message : "evolution_request_failed" });
      }
    },
  });

  pi.registerTool({
    name: "evolution_logs_query",
    label: "Query Evolution logs",
    description: "Запросить логи Evolution по структурированным фильтрам (только владелец).",
    parameters: Type.Object({
      from: Type.Optional(Type.String()),
      to: Type.Optional(Type.String()),
      type: Type.Optional(Type.String()),
      severity: Type.Optional(Type.String()),
      module: Type.Optional(Type.String()),
      task_id: Type.Optional(Type.String()),
      trace_id: Type.Optional(Type.String()),
      conversation_id: Type.Optional(Type.String()),
      turn_id: Type.Optional(Type.String()),
      message_id: Type.Optional(Type.String()),
      q: Type.Optional(Type.String()),
      limit: Type.Optional(Type.Number()),
    }),
    async execute(
      _toolCallId: string,
      params: Record<string, unknown>,
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<Record<string, unknown>>> {
      if (!ownerContext(ctx)) return deny<Record<string, unknown>>();
      if (!client?.configured) return result({ ok: false, error: "evolution_not_configured" });
      try {
        return result(await client.logsQuery(params));
      } catch (err) {
        return result({ ok: false, error: err instanceof Error ? err.message : "evolution_request_failed" });
      }
    },
  });

  pi.registerTool({
    name: "evolution_logs_sql",
    label: "Run Evolution read-only SQL",
    description: "Выполнить безопасный read-only SQL по логам Evolution (только владелец).",
    parameters: Type.Object({ query: Type.String() }),
    async execute(
      _toolCallId: string,
      params: { query: string },
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<Record<string, unknown>>> {
      if (!ownerContext(ctx)) return deny<Record<string, unknown>>();
      if (!client?.configured) return result({ ok: false, error: "evolution_not_configured" });
      try {
        return result(await client.logsSql(params.query));
      } catch (err) {
        return result({ ok: false, error: err instanceof Error ? err.message : "evolution_request_failed" });
      }
    },
  });

  pi.registerTool({
    name: "evolution_propose_patch",
    label: "Propose Evolution patch",
    description:
      "Предложить патч кода через Evolution (только владелец): создаёт ветку evolution/* и PR в рамках лимитов.",
    parameters: Type.Object({
      title: Type.String(),
      spec: Type.String(),
      target_paths: Type.Array(Type.String()),
      acceptance_test: Type.Optional(Type.String()),
      finding_id: Type.Optional(Type.String()),
      context: Type.Optional(Type.String()),
    }),
    async execute(
      _toolCallId: string,
      params: {
        title: string;
        spec: string;
        target_paths: string[];
        acceptance_test?: string;
        finding_id?: string;
        context?: string;
      },
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<Record<string, unknown>>> {
      if (!ownerContext(ctx)) return deny<Record<string, unknown>>();
      if (!client?.configured) return result({ ok: false, error: "evolution_not_configured" });
      try {
        return result(
          await client.proposePatch({
            findingId: params.finding_id ?? "chat",
            title: params.title,
            spec: params.spec,
            targetPaths: params.target_paths,
            acceptanceTest: params.acceptance_test ?? "apps/evolution/tests/",
            context: params.context,
            agent: true,
          }),
        );
      } catch (err) {
        return result({ ok: false, error: err instanceof Error ? err.message : "evolution_request_failed" });
      }
    },
  });

  pi.registerTool({
    name: "evolution_patch_status",
    label: "Evolution patch status",
    description: "Статус патча Evolution по patch_id.",
    parameters: Type.Object({ patch_id: Type.String() }),
    async execute(
      _toolCallId: string,
      params: { patch_id: string },
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<Record<string, unknown>>> {
      if (!ownerContext(ctx)) return deny<Record<string, unknown>>();
      if (!client?.configured) return result({ ok: false, error: "evolution_not_configured" });
      try {
        return result(await client.getPatch(params.patch_id));
      } catch (err) {
        return result({ ok: false, error: err instanceof Error ? err.message : "evolution_request_failed" });
      }
    },
  });

  pi.registerTool({
    name: "evolution_list_patches",
    label: "List Evolution patches",
    description: "Список патчей Evolution.",
    parameters: Type.Object({}),
    async execute(
      _toolCallId: string,
      _params: Record<string, unknown>,
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<Record<string, unknown>>> {
      if (!ownerContext(ctx)) return deny<Record<string, unknown>>();
      if (!client?.configured) return result({ ok: false, error: "evolution_not_configured" });
      try {
        return result(await client.listPatches());
      } catch (err) {
        return result({ ok: false, error: err instanceof Error ? err.message : "evolution_request_failed" });
      }
    },
  });

  pi.registerTool({
    name: "evolution_github_poll",
    label: "Poll Evolution GitHub issues",
    description: "Проверить issues GitHub с меткой evolution и запустить патчи (только владелец).",
    parameters: Type.Object({}),
    async execute(
      _toolCallId: string,
      _params: Record<string, unknown>,
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<Record<string, unknown>>> {
      if (!ownerContext(ctx)) return deny<Record<string, unknown>>();
      if (!client?.configured) return result({ ok: false, error: "evolution_not_configured" });
      try {
        return result(await client.pollGithubIssues());
      } catch (err) {
        return result({ ok: false, error: err instanceof Error ? err.message : "evolution_request_failed" });
      }
    },
  });

  pi.registerTool({
    name: "evolution_github_state",
    label: "Push Evolution state",
    description: "Отправить state Evolution в ветку evolution/state (PR, только владелец).",
    parameters: Type.Object({ label: Type.Optional(Type.String()) }),
    async execute(
      _toolCallId: string,
      params: { label?: string },
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<Record<string, unknown>>> {
      if (!ownerContext(ctx)) return deny<Record<string, unknown>>();
      if (!client?.configured) return result({ ok: false, error: "evolution_not_configured" });
      try {
        return result(await client.archiveState(params.label));
      } catch (err) {
        return result({ ok: false, error: err instanceof Error ? err.message : "evolution_request_failed" });
      }
    },
  });

  pi.registerTool({
    name: "evolution_self_update",
    label: "Self-update Evolution",
    description: "Самообновление Evolution из main (fetch → worktree-тест → ff-merge → restart; только владелец).",
    parameters: Type.Object({}),
    async execute(
      _toolCallId: string,
      _params: Record<string, unknown>,
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<Record<string, unknown>>> {
      if (!ownerContext(ctx)) return deny<Record<string, unknown>>();
      if (!client?.configured) return result({ ok: false, error: "evolution_not_configured" });
      try {
        return result(await client.selfUpdate());
      } catch (err) {
        return result({ ok: false, error: err instanceof Error ? err.message : "evolution_request_failed" });
      }
    },
  });
}
