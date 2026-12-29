import fs from "node:fs";
import path from "node:path";
import type { SecretaryStore } from "@griha/secretary-data";
import { invokePluginHook } from "../plugins/service.js";

export type HookEvent =
  | "PreToolUse"
  | "PostToolUse"
  | "PreModelRequest"
  | "PostModelRequest"
  | "PreCompact"
  | "PostCompact"
  | "SessionStart"
  | "SessionEnd"
  | "UserPromptSubmit"
  | "SubagentStart"
  | "SubagentStop"
  | "Stop"
  | "Interrupt"
  | "PermissionRequest";

export type HookDecision = "allow" | "prompt" | "deny";

export interface HookEvaluation {
  decision: HookDecision;
  matched: Array<{ hookId: string; name: string; decision: HookDecision; reason?: string }>;
  reasons: string[];
}

const SEVERITY: Record<HookDecision, number> = { allow: 0, prompt: 1, deny: 2 };

function strictest(decisions: HookDecision[]): HookDecision {
  let result: HookDecision = "allow";
  for (const decision of decisions) {
    if (SEVERITY[decision] > SEVERITY[result]) result = decision;
  }
  return result;
}

function parseJsonRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== "string" || !value) return {};
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function matchesHook(matcher: string | null | undefined, payload: Record<string, unknown>): boolean {
  if (!matcher) return true;
  try {
    const regex = new RegExp(matcher, "i");
    return Object.values(payload).some((value) => typeof value === "string" && regex.test(value));
  } catch {
    return false;
  }
}

export function evaluateHooks(store: SecretaryStore, input: { tenantId: string; event: HookEvent; payload: Record<string, unknown>; userId?: string; roomId?: string }): HookEvaluation {
  const hooks = store.listHooks(input.tenantId, input.event);
  const matched: HookEvaluation["matched"] = [];
  const decisions: HookDecision[] = [input.event === "PreToolUse" ? "allow" : "allow"];
  const reasons: string[] = [];
  for (const row of hooks) {
    const hookId = String(row.id);
    const name = String(row.name ?? "");
    const scopeType = String(row.scope_type ?? "tenant");
    const scopeId = typeof row.scope_id === "string" ? row.scope_id : "";
    if (scopeType === "user" && (!input.userId || scopeId !== input.userId)) continue;
    if (scopeType === "workspace" && (!input.roomId || scopeId !== input.roomId)) continue;
    const matcher = typeof row.matcher === "string" ? row.matcher : null;
    if (!matchesHook(matcher, input.payload)) continue;
    const handlerType = String(row.handler_type ?? "builtin");
    if (handlerType !== "builtin") continue;
    const started = Date.now();
    const handler = parseJsonRecord(row.handler_json);
    const action = String(handler.action ?? "allow");
    const decision: HookDecision = action === "deny" ? "deny" : action === "require_approval" ? "prompt" : "allow";
    const reason = typeof handler.reason === "string" ? handler.reason : undefined;
    decisions.push(decision);
    if (reason) reasons.push(reason);
    matched.push({ hookId, name, decision, ...(reason ? { reason } : {}) });
    store.recordHookInvocation({ hookId, tenantId: input.tenantId, event: input.event, decision, durationMs: Date.now() - started });
  }
  const decision = strictest(decisions);
  if (matched.some((item) => item.decision === "deny")) {
    store.appendAudit({ tenantId: input.tenantId, userId: "system", action: "hook.denied", targetType: "hook", targetId: input.event, meta: { event: input.event, matched: matched.length, reasons } });
  }
  return { decision, matched, reasons };
}

function pluginDecision(value: unknown): HookDecision | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = (value as Record<string, unknown>).decision;
  if (raw === "allow" || raw === "deny") return raw;
  if (raw === "prompt" || raw === "require_approval") return "prompt";
  return null;
}

export async function evaluateHooksWithPlugins(store: SecretaryStore, input: { tenantId: string; event: HookEvent; payload: Record<string, unknown>; userId?: string; roomId?: string }): Promise<HookEvaluation> {
  const base = evaluateHooks(store, input);
  if (!input.event.startsWith("Pre") && input.event !== "PermissionRequest") return base;
  const decisions: HookDecision[] = [base.decision];
  const matched = [...base.matched];
  const reasons = [...base.reasons];
  for (const plugin of store.listPlugins(input.tenantId)) {
    if (String(plugin.status ?? "enabled") !== "enabled") continue;
    let manifest: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(String(plugin.manifest_json ?? "{}"));
      manifest = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
    } catch {
      continue;
    }
    const hooks = Array.isArray(manifest.hooks) ? manifest.hooks.map(String) : [];
    if (!hooks.includes(input.event)) continue;
    const result = await invokePluginHook({
      store,
      tenantId: input.tenantId,
      name: String(plugin.name),
      hook: input.event,
      payload: input.payload,
      timeoutMs: 3000,
    });
    if (!result.ok) {
      store.appendAudit({ tenantId: input.tenantId, userId: "system", action: "plugin.hook_failed", targetType: "plugin", targetId: String(plugin.name), meta: { event: input.event, error: result.error ?? "plugin_error" } });
      // fail-closed для плагинов, объявивших onFailure:"block" (в manifest.json плагина).
      let rawOnFailure = typeof manifest.onFailure === "string" ? manifest.onFailure : "";
      if (!rawOnFailure && typeof plugin.source_ref === "string" && plugin.source_ref.trim()) {
        try {
          const diskManifest = JSON.parse(fs.readFileSync(path.join(plugin.source_ref, "manifest.json"), "utf8")) as Record<string, unknown>;
          if (typeof diskManifest.onFailure === "string") rawOnFailure = diskManifest.onFailure;
        } catch {
          /* manifest.json may be unavailable; treat as default allow */
        }
      }
      const onFailure = rawOnFailure.trim().toLowerCase();
      if (onFailure === "block" || onFailure === "deny") {
        decisions.push("deny");
        matched.push({ hookId: String(plugin.id ?? plugin.name), name: `plugin:${String(plugin.name)}`, decision: "deny", reason: "plugin_hook_failed" });
        reasons.push("plugin_hook_failed");
      }
      continue;
    }
    const decision = pluginDecision(result.result);
    if (!decision) continue;
    const reason = result.result && typeof result.result === "object" && !Array.isArray(result.result) && typeof (result.result as Record<string, unknown>).reason === "string"
      ? String((result.result as Record<string, unknown>).reason)
      : undefined;
    decisions.push(decision);
    matched.push({ hookId: String(plugin.id ?? plugin.name), name: `plugin:${String(plugin.name)}`, decision, ...(reason ? { reason } : {}) });
    if (reason) reasons.push(reason);
  }
  const decision = strictest(decisions);
  if (decision === "deny" && base.decision !== "deny") {
    store.appendAudit({ tenantId: input.tenantId, userId: "system", action: "plugin.hook_denied", targetType: "hook", targetId: input.event, meta: { event: input.event, reasons } });
  }
  return { decision, matched, reasons };
}
