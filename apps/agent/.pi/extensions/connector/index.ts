import { Type } from "typebox";
import type { AgentToolResult, ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { capabilitiesReport, type CapabilityReport } from "../../../src/utils/capabilities.js";
import { getOAuthService, getConnectorStore } from "../../../src/services/connectors/index.js";
import { getSessionContext } from "../user-rules/context.js";

function connectorIdentity(ctx: ExtensionContext): { userId: string; workspaceId?: string } {
  const tctx = getSessionContext(ctx.sessionManager.getSessionId());
  return {
    userId: tctx?.userId ?? "owner",
    ...(tctx?.chatId ? { workspaceId: tctx.chatId } : {}),
  };
}

/**
 * Connector boundary — exposes a machine-readable capability report so skills
 * and callers can check which external capabilities are available, which
 * skills are degraded, and which actions require approval.
 */
export default function connector(pi: ExtensionAPI): void {
  pi.registerTool({
    name: "capabilities_list",
    label: "List connector capabilities",
    description:
      "Machine-readable отчёт: доступные external capabilities, degraded skills, действия, требующие approval.",
    parameters: Type.Object({}),
    async execute(): Promise<AgentToolResult<CapabilityReport>> {
      const report = capabilitiesReport();
      const text = JSON.stringify(report, null, 2);
      return { content: [{ type: "text", text }], details: report };
    },
  });

  pi.registerTool({
    name: "connector_status",
    label: "Connector status",
    description:
      "Показать доступные OAuth-провайдеры и подключения текущего пользователя (без секретов/token).",
    parameters: Type.Object({}),
    async execute(
      _toolCallId: string,
      _params: Record<string, unknown>,
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<{ result: string }>> {
      const { userId } = connectorIdentity(ctx);
      const providers = getOAuthService().listProviders().map((p) => p.id);
      const connectors = getConnectorStore()
        .listUserConnectors(userId)
        .map((c) => ({
          provider: c.provider,
          status: c.status,
          scopes: c.scopes,
          expiresAt: c.expiresAt,
        }));
      const text = JSON.stringify({ providers, connectors }, null, 2);
      return { content: [{ type: "text", text }], details: { result: text } };
    },
  });

  pi.registerTool({
    name: "connector_connect",
    label: "Connector connect",
    description:
      "Сгенерировать персональную OAuth2 PKCE ссылку для подключения провайдера. " +
      "Токен сохраняется только после callback; в группе ссылка приватная.",
    parameters: Type.Object({
      provider: Type.String({ description: "Провайдер: google | notion | jira …" }),
      redirectUri: Type.Optional(Type.String({ description: "OAuth callback URL; по умолчанию GRIHA_OAUTH_REDIRECT_URI" })),
    }),
    async execute(
      _toolCallId: string,
      params: { provider: string; redirectUri?: string },
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<{ result: string }>> {
      const tctx = getSessionContext(ctx.sessionManager.getSessionId());
      if (tctx?.chatId && tctx.chatId.startsWith("-")) {
        return {
          content: [
            {
              type: "text",
              text: "OAuth-подключение доступно только в личке с ботом: ссылка содержит state и не должна публиковаться в группе.",
            },
          ],
          details: { result: "" },
        };
      }
}
