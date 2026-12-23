import path from "node:path";
import { Type } from "typebox";
import type { AgentToolResult, ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { getConfigDir, resolveMasterKey } from "@griha/config";
import { AppSecretVault, openSecretaryStore } from "@griha/secretary-data";
import { createTgCliService, createTgCliVaultStore, type TgCliService } from "@griha/tgcli";
import { ApprovalService } from "../approval-gate/ApprovalService.js";
import { getSessionContext } from "../user-rules/context.js";

const APPROVALS_DB = path.join(getConfigDir(), "approvals.sqlite");

function toolResult(result: unknown): AgentToolResult<{ result: string }> {
  const text = JSON.stringify(result);
  return { content: [{ type: "text", text }], details: { result: text } };
}

function toolFailure(error: unknown): AgentToolResult<{ result: string }> {
  return toolResult({
    ok: false,
    error: "tgcli_error",
    message: error instanceof Error ? error.message : String(error),
  });
}

async function runTgCli(
  ctx: ExtensionContext,
  fn: (service: TgCliService) => Promise<unknown>,
): Promise<unknown> {
  const sessionId = ctx.sessionManager.getSessionId();
  const tctx = getSessionContext(sessionId);
  if (!tctx?.userId || !tctx.chatId || Number(tctx.chatId) <= 0) {
    return {
      ok: false,
      error: "tgcli_private_chat_only",
      message: "Telegram CLI доступен только в личном чате — напиши Грише в личку.",
    };
  }
  const store = openSecretaryStore();
  try {
    const user = store.getUserByTelegramId(tctx.userId);
    if (!user) return { ok: false, error: "user_not_found" };
    const vault = new AppSecretVault(store, resolveMasterKey());
    const tgcliStore = createTgCliVaultStore(vault, user.tenantId, user.id);
    const service = createTgCliService({ store: tgcliStore });
    return await fn(service);
  } finally {
    store.close();
  }
}

function consumeSendApproval(
  approvalId: string | undefined,
  chat: string,
  message: string,
): AgentToolResult<{ result: string }> | null {
  const action = "tgcli.send";
  const args = { chat, message };
  if (!approvalId) {
    return toolResult({
      ok: false,
      code: "APPROVAL_REQUIRED",
      message:
        "Сначала вызови approval_required(action='tgcli.send', arguments={chat,message}, target=chat), " +
        "дождись одобрения пользователя и повтори tgcli_send с approvalId.",
    });
  }
  const approvals = new ApprovalService(APPROVALS_DB);
  approvals.init();
  try {
    const check = approvals.consumeAction(approvalId, { action, args, target: chat });
    if (!check.ok) {
      return toolResult({
        ok: false,
        error: "tgcli_approval_invalid",
        message: `Approval не подтверждён для отправки: ${check.code ?? "UNKNOWN"}`,
      });
    }
  } finally {
    approvals.close();
  }
  return null;
}

export default function tgcli(pi: ExtensionAPI): void {
  pi.registerTool({
    name: "tgcli_status",
    label: "Telegram CLI status",
    description:
      "Проверить состояние Telegram CLI (tgcli): настроены ли api_id/api_hash, есть ли авторизованная сессия, ожидается ли код или пароль 2FA.",
    parameters: Type.Object({}),
    async execute(_toolCallId, _params, _signal, _onUpdate, ctx): Promise<AgentToolResult<{ result: string }>> {
      try {
        return toolResult(await runTgCli(ctx, (service) => service.status()));
      } catch (error) {
        return toolFailure(error);
      }
    },
  });

  pi.registerTool({
    name: "tgcli_auth_start",
    label: "Start Telegram CLI auth",
    description:
      "Начать подключение Telegram CLI по api_id, api_hash и номеру телефона. api_hash можно передать строкой или secret:NAME. Код приходит в Telegram; пользователь присылает его в чат следующим сообщением.",
    parameters: Type.Object({
      apiId: Type.Number({ description: "api_id приложения Telegram (my.telegram.org)." }),
      apiHash: Type.Optional(Type.String({ description: "api_hash или secret:NAME." })),
      apiHashSecretRef: Type.Optional(Type.String({ description: "Альтернатива apiHash: secret:NAME." })),
      phoneNumber: Type.String({ description: "Номер в международном формате, например +79991234567." }),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx): Promise<AgentToolResult<{ result: string }>> {
      try {
        return toolResult(
          await runTgCli(ctx, (service) =>
            service.authStart({
              apiId: params.apiId,
              ...(params.apiHash !== undefined ? { apiHash: params.apiHash } : {}),
              ...(params.apiHashSecretRef !== undefined ? { apiHashSecretRef: params.apiHashSecretRef } : {}),
              phoneNumber: params.phoneNumber,
            }),
          ),
        );
      } catch (error) {
        return toolFailure(error);
      }
    },
  });

  pi.registerTool({
    name: "tgcli_auth_code",
    label: "Submit Telegram CLI code",
    description:
      "Завершить вход Telegram CLI кодом из Telegram. Если у аккаунта включён 2FA, ответ будет state=password_required.",
    parameters: Type.Object({
      code: Type.String({ description: "Код подтверждения из Telegram." }),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx): Promise<AgentToolResult<{ result: string }>> {
      try {
        return toolResult(await runTgCli(ctx, (service) => service.authCode({ code: params.code })));
      } catch (error) {
        return toolFailure(error);
      }
    },
  });

  pi.registerTool({
    name: "tgcli_auth_password",
    label: "Submit Telegram CLI 2FA password",
    description:
      "Ввести пароль 2FA после tgcli_auth_code. Пароль не сохраняется; при необходимости можно передать secret:NAME.",
    parameters: Type.Object({
      password: Type.String({ description: "Пароль 2FA или secret:NAME." }),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx): Promise<AgentToolResult<{ result: string }>> {
      try {
        return toolResult(await runTgCli(ctx, (service) => service.authPassword({ password: params.password })));
      } catch (error) {
        return toolFailure(error);
      }
    },
  });

  pi.registerTool({
    name: "tgcli_logout",
    label: "Logout Telegram CLI",
    description: "Удалить сохранённую сессию Telegram CLI (api_id/api_hash остаются настроенными).",
    parameters: Type.Object({}),
    async execute(_toolCallId, _params, _signal, _onUpdate, ctx): Promise<AgentToolResult<{ result: string }>> {
      try {
        return toolResult(await runTgCli(ctx, (service) => service.logout()));
      } catch (error) {
        return toolFailure(error);
      }
    },
  });

  pi.registerTool({
    name: "tgcli_chats",
    label: "List Telegram CLI chats",
    description: "Показать список диалогов Telegram CLI с количеством непрочитанных.",
    parameters: Type.Object({
      archived: Type.Optional(Type.Boolean({ description: "Включить архивные чаты." })),
      limit: Type.Optional(Type.Number({ minimum: 1, maximum: 200 })),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx): Promise<AgentToolResult<{ result: string }>> {
      try {
        return toolResult(
          await runTgCli(ctx, (service) =>
            service.chats({
              ...(params.archived !== undefined ? { archived: params.archived } : {}),
              ...(params.limit !== undefined ? { limit: params.limit } : {}),
            }),
          ),
        );
      } catch (error) {
        return toolFailure(error);
      }
    },
  });

  pi.registerTool({
    name: "tgcli_messages",
    label: "Read Telegram CLI messages",
    description: "Прочитать последние сообщения из чата Telegram CLI.",
    parameters: Type.Object({
      chat: Type.String({ description: "@username, телефон или числовой ID чата." }),
      limit: Type.Optional(Type.Number({ minimum: 1, maximum: 200 })),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx): Promise<AgentToolResult<{ result: string }>> {
      try {
        return toolResult(
          await runTgCli(ctx, (service) =>
            service.messages({
              chat: params.chat,
              ...(params.limit !== undefined ? { limit: params.limit } : {}),
            }),
          ),
        );
      } catch (error) {
        return toolFailure(error);
      }
    },
  });

  pi.registerTool({
    name: "tgcli_search",
    label: "Search Telegram CLI messages",
    description: "Искать сообщения в Telegram CLI по чату или глобально.",
    parameters: Type.Object({
      query: Type.String(),
      chat: Type.Optional(Type.String({ description: "Ограничить поиск одним чатом." })),
      global: Type.Optional(Type.Boolean({ description: "Искать по всем чатам." })),
      limit: Type.Optional(Type.Number({ minimum: 1, maximum: 200 })),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx): Promise<AgentToolResult<{ result: string }>> {
      try {
        return toolResult(
          await runTgCli(ctx, (service) =>
            service.search({
              query: params.query,
              ...(params.chat !== undefined ? { chat: params.chat } : {}),
              ...(params.global !== undefined ? { global: params.global } : {}),
              ...(params.limit !== undefined ? { limit: params.limit } : {}),
            }),
          ),
        );
      } catch (error) {
        return toolFailure(error);
      }
    },
  });

  pi.registerTool({
    name: "tgcli_send",
    label: "Send Telegram CLI message",
    description:
      "Отправить сообщение от имени пользователя через Telegram CLI. Требует подтверждения: сначала approval_required(action='tgcli.send', arguments={chat,message}, target=chat), затем передай approvalId.",
    parameters: Type.Object({
      chat: Type.String({ description: "@username, телефон или числовой ID чата." }),
      message: Type.String(),
      approvalId: Type.Optional(Type.String({ description: "ID одобренного approval_required запроса." })),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx): Promise<AgentToolResult<{ result: string }>> {
      try {
        const blocked = consumeSendApproval(params.approvalId, params.chat, params.message);
        if (blocked) return blocked;
        return toolResult(
          await runTgCli(ctx, (service) => service.send({ chat: params.chat, message: params.message })),
        );
      } catch (error) {
        return toolFailure(error);
      }
    },
  });
}
