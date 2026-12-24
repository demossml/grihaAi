import { Type } from "typebox";
import type { AgentToolResult, ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { AppSecretVault, openSecretaryStore, type SecretaryStore } from "@griha/secretary-data";
import type { User } from "@griha/secretary-core";
import { CliToolService } from "@griha/cli-tools";
import { getConfigDir } from "@griha/config";
import path from "node:path";
import { ApprovalService } from "../approval-gate/ApprovalService.js";
import { getSessionContext } from "../user-rules/context.js";
import { sanitizeForAgent } from "../../../src/utils/security/external-content.js";

const APPROVALS_DB = path.join(getConfigDir(), "approvals.sqlite");

function toolResult(result: unknown): AgentToolResult<{ result: string }> {
  const text = JSON.stringify(result);
  return { content: [{ type: "text", text }], details: { result: text } };
}

function toolFailure(error: unknown): AgentToolResult<{ result: string }> {
  return toolResult({ ok: false, error: "cli_tool_error", message: error instanceof Error ? error.message : String(error) });
}

function privateContext(ctx: ExtensionContext): { userId: string; chatId: string } | null {
  const tctx = getSessionContext(ctx.sessionManager.getSessionId());
  if (!tctx?.userId || !tctx?.chatId || Number(tctx.chatId) <= 0) return null;
  return { userId: tctx.userId, chatId: tctx.chatId };
}

async function withOwner(
  ctx: ExtensionContext,
  fn: (store: SecretaryStore, user: User, service: CliToolService, owner: { tenantId: string; userId: string }) => Promise<unknown> | unknown,
): Promise<unknown> {
  const tctx = privateContext(ctx);
  if (!tctx) return { ok: false, error: "private_chat_only", message: "Инструмент доступен только владельцу в личном чате." };
  const store = openSecretaryStore();
  try {
    const user = store.getUserByTelegramId(tctx.userId);
    if (!user) return { ok: false, error: "user_not_found" };
    if (user.role !== "owner") return { ok: false, error: "owner_only" };
    const vault = new AppSecretVault(store);
    const service = new CliToolService({
      store,
      resolveSecret: ({ tenantId, userId, ref }) => vault.resolveRef({ tenantId, userId, ref }),
    });
    return await fn(store, user, service, { tenantId: user.tenantId, userId: user.id });
  } finally {
    store.close();
  }
}

function consumeApproval(
  approvalId: string | undefined,
  action: string,
  args: Record<string, unknown>,
  target: string,
): AgentToolResult<{ result: string }> | null {
  if (!approvalId) {
    return toolResult({
      ok: false,
      code: "APPROVAL_REQUIRED",
      message:
        `Сначала вызови approval_required(action='${action}', arguments=${JSON.stringify(args)}, target='${target}'), ` +
        "дождись одобрения пользователя и повтори с approvalId.",
    });
  }
  const approvals = new ApprovalService(APPROVALS_DB);
  approvals.init();
  try {
    const check = approvals.consumeAction(approvalId, { action, args, target });
    if (!check.ok) {
      return toolResult({ ok: false, error: "cli_approval_invalid", message: `Approval не подтверждён: ${check.code ?? "UNKNOWN"}` });
    }
  } finally {
    approvals.close();
  }
  return null;
}

export default function cliToolsExtension(pi: ExtensionAPI): void {
  pi.registerTool({
    name: "cli_install_prepare",
    label: "Prepare CLI install",
    description: "Подготовить установку CLI из GitHub-репозитория или npm:package: вернуть planId/planHash для cli_install_apply.",
    parameters: Type.Object({ url: Type.String(), ref: Type.Optional(Type.String()) }),
    async execute(_id, params, _signal, _update, ctx): Promise<AgentToolResult<{ result: string }>> {
      try {
        return toolResult(await withOwner(ctx, async (_store, _user, service, owner) => service.prepareInstall(owner, { url: params.url, ...(params.ref ? { ref: params.ref } : {}) })));
      } catch (error) {
        return toolFailure(error);
      }
    },
  });

  pi.registerTool({
    name: "cli_install_apply",
    label: "Apply CLI install",
    description: "Установить CLI по плану. Требует approval_required(action='cli_install_apply', arguments={planId,planHash,allowUnverified?}, target=planId) и approvalId.",
    parameters: Type.Object({
      planId: Type.String(),
      planHash: Type.String(),
      allowUnverified: Type.Optional(Type.Boolean()),
      approvalId: Type.Optional(Type.String()),
    }),
    async execute(_id, params, _signal, _update, ctx): Promise<AgentToolResult<{ result: string }>> {
      try {
        const args = { planId: params.planId, planHash: params.planHash, ...(params.allowUnverified === true ? { allowUnverified: true } : {}) };
        const denied = consumeApproval(params.approvalId, "cli_install_apply", args, params.planId);
        if (denied) return denied;
        return toolResult(await withOwner(ctx, async (_store, _user, service, owner) => service.applyInstall(owner, args)));
      } catch (error) {
        return toolFailure(error);
      }
    },
  });

  pi.registerTool({
    name: "cli_tools_list",
    label: "List CLI tools",
    description: "Показать установленные CLI и их действия.",
    parameters: Type.Object({}),
    async execute(_id, _params, _signal, _update, ctx): Promise<AgentToolResult<{ result: string }>> {
      try {
        return toolResult(await withOwner(ctx, (_store, _user, service, owner) => service.list(owner)));
      } catch (error) {
        return toolFailure(error);
      }
    },
  });

  pi.registerTool({
    name: "cli_tool_describe",
    label: "Describe CLI tool",
    description: "Показать действия, параметры и конфигурацию установленного CLI.",
    parameters: Type.Object({ app: Type.String() }),
    async execute(_id, params, _signal, _update, ctx): Promise<AgentToolResult<{ result: string }>> {
      try {
        return toolResult(await withOwner(ctx, (_store, _user, service, owner) => service.describe(owner, { app: params.app })));
      } catch (error) {
        return toolFailure(error);
      }
    },
  });

  pi.registerTool({
    name: "cli_tool_inspect",
    label: "Inspect CLI binary",
    description: "Запустить --version/--help установленного CLI для составления манифеста. Требует approval_required(action='cli_tool_inspect', arguments={app}, target=app).",
    parameters: Type.Object({ app: Type.String(), approvalId: Type.Optional(Type.String()) }),
    async execute(_id, params, signal, _update, ctx): Promise<AgentToolResult<{ result: string }>> {
      try {
        const denied = consumeApproval(params.approvalId, "cli_tool_inspect", { app: params.app }, params.app);
        if (denied) return denied;
        const result = await withOwner(ctx, async (_store, _user, service, owner) => service.inspect(owner, { app: params.app }, signal ? { signal } : {})) as Record<string, unknown>;
        if (typeof result.versionOutput === "string") result.versionOutput = sanitizeForAgent(result.versionOutput, "document").text;
        if (typeof result.help === "string") result.help = sanitizeForAgent(result.help, "document").text;
        return toolResult(result);
      } catch (error) {
        return toolFailure(error);
      }
    },
  });

  pi.registerTool({
    name: "cli_tool_register",
    label: "Register CLI manifest",
    description: "Зарегистрировать утверждённый манифест действий CLI. Требует approval_required(action='cli_tool_register', arguments={app,manifest,manifestHash?}, target=app).",
    parameters: Type.Object({
      app: Type.String(),
      manifest: Type.Record(Type.String(), Type.Unknown()),
      manifestHash: Type.Optional(Type.String()),
      approvalId: Type.Optional(Type.String()),
    }),
    async execute(_id, params, _signal, _update, ctx): Promise<AgentToolResult<{ result: string }>> {
      try {
        const args = { app: params.app, manifest: params.manifest, ...(params.manifestHash ? { manifestHash: params.manifestHash } : {}) };
        const denied = consumeApproval(params.approvalId, "cli_tool_register", args, params.app);
        if (denied) return denied;
        return toolResult(await withOwner(ctx, async (_store, _user, service, owner) => service.registerManifest(owner, args)));
      } catch (error) {
        return toolFailure(error);
      }
    },
  });

  pi.registerTool({
    name: "cli_tool_config",
    label: "Configure CLI",
    description: "Сохранить secretRef (secret:NAME) или несекретные значения для ключей конфигурации CLI.",
    parameters: Type.Object({
      app: Type.String(),
      config: Type.Record(Type.String(), Type.String()),
    }),
    async execute(_id, params, _signal, _update, ctx): Promise<AgentToolResult<{ result: string }>> {
      try {
        return toolResult(await withOwner(ctx, (_store, _user, service, owner) => service.configure(owner, { app: params.app, config: params.config })));
      } catch (error) {
        return failure(error);
      }
    },
  });

  pi.registerTool({
    name: "cli_tool_update",
    label: "Prepare CLI update",
    description: "Проверить новую версию CLI и подготовить план обновления (применяется через cli_install_apply).",
    parameters: Type.Object({ app: Type.String() }),
    async execute(_id, params, _signal, _update, ctx): Promise<AgentToolResult<{ result: string }>> {
      try {
        return toolResult(await withOwner(ctx, async (_store, _user, service, owner) => service.update(owner, { app: params.app })));
      } catch (error) {
        return toolFailure(error);
      }
    },
  });

  pi.registerTool({
    name: "cli_tool_rollback",
    label: "Rollback CLI",
    description: "Переключить CLI на предыдущую версию. Требует approval_required(action='cli_tool_rollback', arguments={app}, target=app).",
    parameters: Type.Object({ app: Type.String(), approvalId: Type.Optional(Type.String()) }),
    async execute(_id, params, _signal, _update, ctx): Promise<AgentToolResult<{ result: string }>> {
      try {
        const denied = consumeApproval(params.approvalId, "cli_tool_rollback", { app: params.app }, params.app);
        if (denied) return denied;
        return toolResult(await withOwner(ctx, (_store, _user, service, owner) => service.rollback(owner, { app: params.app })));
      } catch (error) {
        return toolFailure(error);
      }
    },
  });

  pi.registerTool({
    name: "cli_tool_remove",
    label: "Remove CLI",
    description: "Удалить CLI и отключить его инструменты. Требует approval_required(action='cli_tool_remove', arguments={app}, target=app).",
    parameters: Type.Object({ app: Type.String(), approvalId: Type.Optional(Type.String()) }),
    async execute(_id, params, _signal, _update, ctx): Promise<AgentToolResult<{ result: string }>> {
      try {
        const denied = consumeApproval(params.approvalId, "cli_tool_remove", { app: params.app }, params.app);
        if (denied) return denied;
        return toolResult(await withOwner(ctx, (_store, _user, service, owner) => service.remove(owner, { app: params.app })));
      } catch (error) {
        return toolFailure(error);
      }
    },
  });

  pi.registerTool({
    name: "cli_tool_enable",
    label: "Enable CLI",
    description: "Включить CLI. Требует approval_required(action='cli_tool_enable', arguments={app}, target=app).",
    parameters: Type.Object({ app: Type.String(), approvalId: Type.Optional(Type.String()) }),
    async execute(_id, params, _signal, _update, ctx): Promise<AgentToolResult<{ result: string }>> {
      try {
        const denied = consumeApproval(params.approvalId, "cli_tool_enable", { app: params.app }, params.app);
        if (denied) return denied;
        return toolResult(await withOwner(ctx, (_store, _user, service, owner) => service.setEnabled(owner, { app: params.app }, true)));
      } catch (error) {
        return toolFailure(error);
      }
    },
  });

  pi.registerTool({
    name: "cli_tool_disable",
    label: "Disable CLI",
    description: "Отключить CLI и убрать его инструменты из доступа модели.",
    parameters: Type.Object({ app: Type.String() }),
    async execute(_id, params, _signal, _update, ctx): Promise<AgentToolResult<{ result: string }>> {
      try {
        return toolResult(await withOwner(ctx, (_store, _user, service, owner) => service.setEnabled(owner, { app: params.app }, false)));
      } catch (error) {
        return toolFailure(error);
      }
    },
  });

  pi.registerTool({
    name: "cli_tool_call",
    label: "Call CLI action",
    description: "Вызвать зарегистрированное действие установленного CLI. Требует approval_required(action='cli_tool_call', arguments={app,action,args}, target='app:action') и approvalId.",
    parameters: Type.Object({
      app: Type.String(),
      action: Type.String(),
      args: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
      approvalId: Type.Optional(Type.String()),
    }),
    async execute(_id, params, signal, _update, ctx): Promise<AgentToolResult<{ result: string }>> {
      try {
        const callArgs = params.args ?? {};
        const approvalArgs = { app: params.app, action: params.action, args: callArgs };
        const denied = consumeApproval(params.approvalId, "cli_tool_call", approvalArgs, `${params.app}:${params.action}`);
        if (denied) return denied;
        return toolResult(await withOwner(ctx, async (_store, _user, service, owner) => service.invoke(owner, approvalArgs, signal ? { signal } : {})));
      } catch (error) {
        return toolFailure(error);
      }
    },
  });
}

function failure(error: unknown): AgentToolResult<{ result: string }> {
  return toolFailure(error);
}
