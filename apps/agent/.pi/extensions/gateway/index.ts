import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { evaluateToolCall } from "../../../src/utils/security/gateway-policy.js";
import { getSessionTrust } from "../../../src/sandbox/gateway-context.js";
import {
  evaluateToolCapability,
  getSessionScopes,
} from "../../../src/runtime/security/capabilities.js";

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
    const scopes = getSessionScopes(sessionId);
    if (scopes) {
      const capDecision = evaluateToolCapability(event.toolName, scopes);
      if (!capDecision.allow) {
        return { block: true, reason: capDecision.reason };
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
