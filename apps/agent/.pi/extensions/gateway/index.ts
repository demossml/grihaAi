import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { evaluateToolCall } from "../../../src/utils/security/gateway-policy.js";
import { getSessionTrust } from "../../../src/sandbox/gateway-context.js";
import {
  evaluateToolCapability,
  getSessionScopes,
} from "../../../src/runtime/security/capabilities.js";
import { getSessionDecisionPlan } from "../../../src/runtime/decision/plan-registry.js";
import { enforceDecisionRouter, isForbiddenModelTool, toolManifestFor } from "@griha/decision-core";
import { evaluateToolPolicy } from "@griha/core";
import { getSessionContext } from "../user-rules/context.js";
import { dynamicManifestForTelegramUser } from "../cli-tools/loader.js";
import { PolicyEngine, type ActorContext, type ToolSpec } from "@griha/agent-kernel";
import { getToolCatalogEntry, toToolDescriptor } from "@griha/tool-catalog";
import { loadConfig } from "@griha/config";
import { resolveOwnerId } from "../../../src/services/UsersService.js";

/**
 * Gateway layer — the single chokepoint for side-effect tool calls.
 *
 * Listens to `tool_call` (before execution) and applies the allowlist policy
 * from `src/utils/gateway-policy.ts`. Trusted sessions pass through; untrusted
 * sessions (sub-agents, cron) cannot run shell or mutate the filesystem.
 * Individual extensions never re-implement these checks.
 */
export default function gateway(pi: ExtensionAPI): void {
  pi.on("tool_call", (event, ctx) => {
    const sessionId = ctx.sessionManager.getSessionId();
    if (isForbiddenModelTool(event.toolName)) {
      return { block: true, reason: `tool ${event.toolName} is not available to the model; approval/policy changes require an explicit user action` };
    }
    const plan = getSessionDecisionPlan(sessionId);
    if (plan && enforceDecisionRouter()) {
      const telegramUserId = getSessionContext(sessionId)?.userId;
      const lookupManifest = (name: string) => toolManifestFor(name) ?? dynamicManifestForTelegramUser(telegramUserId, name);
      const policy = evaluateToolPolicy({
        toolName: event.toolName,
        allowedTools: plan.allowedTools,
        lookupManifest,
        enforce: true,
      });
      if (!policy.allowed) {
        const reason =
          policy.reason === "tool_not_in_manifest"
            ? `tool ${event.toolName} is not registered in decision manifest`
            : `tool ${event.toolName} is not allowed by decision plan (${plan.intent.domain}/${plan.intent.action})`;
        return { block: true, reason };
      }
    }
    const scopes = getSessionScopes(sessionId);
    if (scopes) {
      const capDecision = evaluateToolCapability(event.toolName, scopes);
      if (!capDecision.allow) {
        return { block: true, reason: capDecision.reason };
      }
      if ((process.env.GRIHA_KERNEL_MODE ?? "shadow").trim().toLowerCase() === "enforce") {
        const entry = getToolCatalogEntry(event.toolName);
        if (entry) {
          const descriptor = toToolDescriptor(entry);
          const spec: ToolSpec = {
            ...descriptor,
            channels: [...descriptor.channels, "mini_app", "api", "system"],
            aliases: entry.aliases ?? [],
            execute: async () => ({ ok: true, value: {} }),
          };
        const telegramUserId = getSessionContext(sessionId)?.userId;
        const ownerId = resolveOwnerId(loadConfig());
        const isOwner = Boolean(telegramUserId && (telegramUserId === ownerId || telegramUserId === "owner"));
        const actor: ActorContext = {
          tenantId: "telegram",
          userId: telegramUserId ?? "telegram",
          channel: "telegram",
          role: isOwner ? "owner" : "employee",
          scopes: isOwner ? ["*"] : scopes.map(String),
          timezone: "UTC",
          traceId: sessionId,
        };
          const decision = new PolicyEngine().evaluate(spec, actor, { channel: "telegram" });
          if (!decision.allowed) {
            return { block: true, reason: `kernel policy: ${decision.message}` };
          }
        }
      }
    }
    const trust = getSessionTrust(sessionId);
    const decision = evaluateToolCall(event.toolName, trust);
    if (!decision.allow) {
      return { block: true, reason: decision.reason };
    }
    return {};
  });
}
