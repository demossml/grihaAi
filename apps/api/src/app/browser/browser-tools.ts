import { errorToolResult, okToolResult, type ToolSpec } from "@griha/agent-kernel";
import type { BrowserService } from "./browser-service.js";

function browserChannels(): ToolSpec["channels"] {
  return ["pwa", "telegram", "mini_app", "api", "system"];
}

export function createBrowserTools(service: BrowserService): ToolSpec[] {
  const readSpec: ToolSpec = {
    name: "browser_read",
    version: "1.0.0",
    description: "Открыть разрешённый сайт и вернуть очищенный текст страницы (домены по allowlist, без приватных хостов).",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "http/https URL" },
        sessionId: { type: "string" },
      },
      required: ["url"],
    },
    channels: browserChannels(),
    scopes: ["browser:read"],
    risk: "low",
    sideEffect: "none",
    requiresApproval: false,
    idempotency: "optional",
    timeoutMs: 45_000,
    maxOutputBytes: 64 * 1024,
    costClass: "browser",
    domains: ["web"],
    async execute(context) {
      try {
        const input = context.input && typeof context.input === "object" && !Array.isArray(context.input) ? (context.input as Record<string, unknown>) : {};
        const url = typeof input.url === "string" ? input.url : "";
        if (!url) return errorToolResult("validation_failed", "url is required");
        const result = await service.read(context.actor, {
          url,
          ...(typeof input.sessionId === "string" ? { sessionId: input.sessionId } : {}),
        });
        return okToolResult({ text: result.text, artifactId: result.artifactRef.id, pages: result.pages }, { artifactRefs: [result.artifactRef], usage: { bytesOut: Buffer.byteLength(result.text, "utf8") } });
      } catch (error) {
        return errorToolResult(error instanceof Error && error.message.includes("approval") ? "approval_required" : "execution_failed", error instanceof Error ? error.message : String(error));
      }
    },
  };
  const screenshotSpec: ToolSpec = {
    name: "browser_screenshot",
    version: "1.0.0",
    description: "Сделать скриншот разрешённой страницы и сохранить его как артефакт.",
    inputSchema: { type: "object", properties: { url: { type: "string" }, sessionId: { type: "string" } } },
    channels: browserChannels(),
    scopes: ["browser:read"],
    risk: "low",
    sideEffect: "local",
    requiresApproval: false,
    idempotency: "optional",
    timeoutMs: 45_000,
    maxOutputBytes: 8 * 1024,
    costClass: "browser",
    domains: ["web"],
    async execute(context) {
      try {
        const input = context.input && typeof context.input === "object" && !Array.isArray(context.input) ? (context.input as Record<string, unknown>) : {};
        const result = await service.screenshot(context.actor, {
          ...(typeof input.url === "string" ? { url: input.url } : {}),
          ...(typeof input.sessionId === "string" ? { sessionId: input.sessionId } : {}),
        });
        return okToolResult({ artifactId: result.artifactRef.id, redacted: result.redacted }, { artifactRefs: [result.artifactRef] });
      } catch (error) {
        return errorToolResult("execution_failed", error instanceof Error ? error.message : String(error));
      }
    },
  };
  const mutateSpec: ToolSpec = {
    name: "browser_mutate",
    version: "1.0.0",
    description: "Изменить состояние разрешённой страницы (click/fill). Требует capability browser:write и подтверждение.",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string" },
        sessionId: { type: "string" },
        kind: { type: "string", enum: ["click", "fill"] },
        selector: { type: "string" },
        value: { type: "string" },
        approvalId: { type: "string" },
      },
      required: ["kind", "selector"],
    },
    channels: browserChannels(),
    scopes: ["browser:write"],
    risk: "high",
    sideEffect: "external",
    requiresApproval: { sideEffects: ["external"], reason: "browser mutation changes external state" },
    idempotency: "required",
    timeoutMs: 45_000,
    maxOutputBytes: 8 * 1024,
    costClass: "browser",
    domains: ["web"],
    async execute(context) {
      try {
        const input = context.input && typeof context.input === "object" && !Array.isArray(context.input) ? (context.input as Record<string, unknown>) : {};
        const kind = input.kind === "click" || input.kind === "fill" ? input.kind : null;
        const selector = typeof input.selector === "string" ? input.selector : "";
        if (!kind || !selector) return errorToolResult("validation_failed", "kind and selector are required");
        const approvalId = typeof input.approvalId === "string" ? input.approvalId : undefined;
        const result = await service.mutate(context.actor, {
          kind,
          selector,
          ...(typeof input.value === "string" ? { value: input.value } : {}),
          ...(typeof input.url === "string" ? { url: input.url } : {}),
          ...(typeof input.sessionId === "string" ? { sessionId: input.sessionId } : {}),
          ...(approvalId ? { approval: { approved: true, approvalId } } : {}),
        });
        return okToolResult(result);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return errorToolResult(message.includes("approval") ? "approval_required" : "execution_failed", message);
      }
    },
  };
  return [readSpec, screenshotSpec, mutateSpec];
}
