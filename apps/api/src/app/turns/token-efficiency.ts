/** Token-efficiency feature flags and prompt-layout metrics. */
import { createHash } from "node:crypto";

export const TOKEN_EFFICIENCY_FLAGS = {
  promptCacheLayout: "GRIHA_PROMPT_CACHE_LAYOUT",
  stableToolPacks: "GRIHA_STABLE_TOOL_PACKS",
  contextCompactionV2: "GRIHA_CONTEXT_COMPACTION_V2",
  auxModelRouting: "GRIHA_AUX_MODEL_ROUTING",
} as const;

const FALSE_VALUES: Record<string, true> = { "0": true, false: true, off: true, no: true };

export function tokenEfficiencyFlag(name: string, fallback = true): boolean {
  const raw = process.env[name]?.trim().toLowerCase();
  if (raw === undefined || raw === "") return fallback;
  return FALSE_VALUES[raw] !== true;
}

export const FAST_MODEL_FOR_DEEPSEEK = "deepseek-flash";

export function resolveProviderRoleForTurn(input: {
  mode: "chat" | "agent";
  hasImages: boolean;
  visionModel?: string;
  kind?: string;
  auxiliaryRouting?: boolean;
}): "main" | "fast" | "vision" {
  if (input.auxiliaryRouting === false) {
    if (input.hasImages) return "vision";
    return input.mode === "chat" ? "fast" : "main";
  }
  if (input.hasImages && input.visionModel) return "vision";
  if (input.hasImages && input.kind === "deepseek") return "vision";
  if (input.mode === "chat") return "fast";
  return "main";
}

export function stableHash(value: unknown): string {
  const text = typeof value === "string" ? value : JSON.stringify(value ?? null);
  return createHash("sha256").update(text).digest("hex").slice(0, 16);
}

export interface PromptMetricsInput {
  role: string;
  content?: string;
  tool_calls?: readonly unknown[];
  attachments?: Array<{ id: string }>;
}

export interface PromptMetrics {
  systemHash: string;
  volatileHash: string;
  historyHash: string;
  toolsHash: string;
  toolCalls: number;
  toolResultBytes: number;
}

/**
 * Classify the prompt into cache-relevant buckets:
 * - systemHash: stable system prefix (first system message);
 * - volatileHash: all later system/context messages;
 * - historyHash: user/assistant/tool messages in order;
 * - toolsHash: tool schemas in order.
 */
export function computePromptMetrics(messages: readonly PromptMetricsInput[], tools?: readonly unknown[]): PromptMetrics {
  const first = messages[0];
  const systemHash = stableHash(first?.role === "system" ? first.content ?? "" : "");
  const volatileParts: string[] = [];
  const historyParts: string[] = [];
  let toolCalls = 0;
  let toolResultBytes = 0;
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i]!;
    if (message.role === "system") {
      if (i > 0) volatileParts.push(message.content ?? "");
      continue;
    }
    historyParts.push(
      `${message.role}:${message.content ?? ""}:${(message.attachments ?? []).map((a) => a.id).join(",")}:${message.tool_calls ? JSON.stringify(message.tool_calls) : ""}`,
    );
    if (message.role === "tool") toolResultBytes += Buffer.byteLength(message.content ?? "", "utf8");
    if (message.tool_calls?.length) toolCalls += message.tool_calls.length;
  }
  return {
    systemHash,
    volatileHash: stableHash(volatileParts.join("\n\u0000")),
    historyHash: stableHash(historyParts.join("\n\u0000")),
    toolsHash: stableHash(tools ?? []),
    toolCalls,
    toolResultBytes,
  };
}
