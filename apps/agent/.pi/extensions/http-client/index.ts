import { Type, type Static } from "typebox";
import type { AgentToolResult, ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { HttpToolError, createHttpToolClientFromEnv, type HttpRequestInput, type HttpSecretResolver } from "@griha/http-client";
import { resolveMasterKey } from "@griha/config";
import { AppSecretError, AppSecretVault, openSecretaryStore } from "@griha/secretary-data";
import { getSessionContext } from "../user-rules/context.js";
import { getEnabledSkillsForChat } from "../../../src/services/workspace/skills.js";

const HttpRequestSchema = Type.Object({
  url: Type.String({ description: "Абсолютный http/https URL" }),
  method: Type.Optional(
    Type.Union([Type.Literal("GET"), Type.Literal("POST"), Type.Literal("PUT"), Type.Literal("PATCH"), Type.Literal("DELETE"), Type.Literal("HEAD")]),
  ),
  headers: Type.Optional(Type.Record(Type.String(), Type.String())),
  query: Type.Optional(Type.Record(Type.String(), Type.Union([Type.String(), Type.Number(), Type.Boolean()]))),
  json: Type.Optional(Type.Unknown()),
  body: Type.Optional(Type.String()),
  bodyEncoding: Type.Optional(Type.Union([Type.Literal("text"), Type.Literal("base64")])),
  auth: Type.Optional(
    Type.Object({
      type: Type.Union([Type.Literal("bearer"), Type.Literal("header")]),
      secretRef: Type.String({ description: "secret:NAME (сохранённый пользователем токен); чувствительные серверные env-переменные из модели запрещены" }),
      header: Type.Optional(Type.String()),
    }),
  ),
  timeoutMs: Type.Optional(Type.Number()),
  maxBytes: Type.Optional(Type.Number()),
  followRedirects: Type.Optional(Type.Boolean()),
  responseFormat: Type.Optional(Type.Union([Type.Literal("auto"), Type.Literal("text"), Type.Literal("json"), Type.Literal("base64")])),
});
type HttpRequestParams = Static<typeof HttpRequestSchema>;

const SKILL_NAME = "http-client";
const MAX_TOOL_BODY_CHARS = 12_000;

export default function httpClientExtension(pi: ExtensionAPI): void {
  const client = createHttpToolClientFromEnv();

  pi.registerTool({
    name: "http_request",
    label: "External HTTP request",
    description:
      "Выполнить внешний HTTP-запрос (GET/POST/PUT/PATCH/DELETE/HEAD) с политикой доступа, таймаутом, лимитом ответа и secretRef (secret:NAME из сохранённых секретов). Серверные env-переменные (GRIHA_*, *_TOKEN, *_KEY, *_SECRET) из модели запрещены (secret_not_allowed). Используй для health-check/API/внешних IP; не для внутренних адресов без allowlist.",
    parameters: HttpRequestSchema,
    async execute(
      _toolCallId: string,
      params: HttpRequestParams,
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<{ ok?: boolean; error?: string; code?: string; status?: number }>> {
      const tctx = getSessionContext(ctx.sessionManager.getSessionId());
      const enabledSkills = getEnabledSkillsForChat(tctx?.chatId);
      if (enabledSkills && !enabledSkills.includes(SKILL_NAME)) {
        const message = "Skill http-client выключен для этого workspace. Включите его через workspace_skill_enable.";
        return { content: [{ type: "text", text: message }], details: { ok: false, error: "skill_disabled", code: "skill_disabled" } };
      }
      try {
        const input: HttpRequestInput = {
          url: params.url,
          ...(params.method ? { method: params.method } : {}),
          ...(params.headers ? { headers: params.headers } : {}),
          ...(params.query ? { query: params.query } : {}),
          ...(params.json !== undefined ? { json: params.json } : {}),
          ...(params.body !== undefined ? { body: params.body } : {}),
          ...(params.bodyEncoding ? { bodyEncoding: params.bodyEncoding } : {}),
          ...(params.auth ? { auth: params.auth } : {}),
          ...(params.timeoutMs !== undefined ? { timeoutMs: params.timeoutMs } : {}),
          ...(params.maxBytes !== undefined ? { maxBytes: params.maxBytes } : {}),
          ...(params.followRedirects !== undefined ? { followRedirects: params.followRedirects } : {}),
          ...(params.responseFormat ? { responseFormat: params.responseFormat } : {}),
        };
        const privateChat = Boolean(tctx?.chatId && Number(tctx.chatId) > 0);
        const secretResolver: HttpSecretResolver | undefined = tctx?.userId && privateChat
          ? (ref, { targetHost }) => {
              if (!ref.startsWith("secret:")) return undefined;
              const store = openSecretaryStore();
              try {
                const user = store.getUserByTelegramId(tctx.userId);
                if (!user) return undefined;
                const vault = new AppSecretVault(store, resolveMasterKey());
                return vault.claimForRequest({ tenantId: user.tenantId, userId: user.id, ref, targetHost }).value;
              } catch (error) {
                if (error instanceof AppSecretError) throw new HttpToolError(error.code, error.message);
                throw error;
              } finally {
                store.close();
              }
            }
          : undefined;
        const result = await client.request(input, secretResolver ? { secretResolver } : {});
        const prettyBody = result.body.length > MAX_TOOL_BODY_CHARS ? `${result.body.slice(0, MAX_TOOL_BODY_CHARS)}\n...[truncated]` : result.body;
        const text = [
          `HTTP ${result.status} ${result.statusText}`,
          `URL: ${result.url}`,
          `Duration: ${result.durationMs}ms · ${result.bytes} bytes${result.bodyEncoding === "base64" ? " · base64" : ""}`,
          ...(result.redirects.length ? [`Redirects: ${result.redirects.join(" -> ")}`] : []),
          "",
          prettyBody,
        ].join("\n");
        return {
          content: [{ type: "text", text }],
          details: { ok: true, status: result.status },
        };
      } catch (error) {
        if (error instanceof HttpToolError) {
          return {
            content: [{ type: "text", text: `HTTP error [${error.code}]: ${error.message}` }],
            details: { ok: false, error: error.message, code: error.code },
          };
        }
        const message = error instanceof Error ? error.message : String(error);
        return {
          content: [{ type: "text", text: `HTTP request failed: ${message}` }],
          details: { ok: false, error: message },
        };
      }
    },
  });
}
