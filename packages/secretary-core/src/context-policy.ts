/**
 * Shared token-efficiency / context compaction policy.
 * Pure functions: used by the API worker and available to the Telegram runtime.
 */
import { Buffer } from "node:buffer";

export interface ToolOutputPolicy {
  maxBytes: number;
  maxLines: number;
  keepRecentToolResults: number;
  oldResultMaxChars: number;
}

export interface CapToolResultResult {
  content: string;
  truncated: boolean;
  originalBytes: number;
  keptBytes: number;
}

export function resolveToolOutputPolicy(env: NodeJS.ProcessEnv = process.env): ToolOutputPolicy {
  const numberValue = (name: string, fallback: number, min: number): number => {
    const raw = env[name]?.trim();
    if (!raw) return fallback;
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed >= min ? Math.floor(parsed) : fallback;
  };
  return {
    maxBytes: numberValue("GRIHA_TOOL_RESULT_MAX_BYTES", 24_000, 256),
    maxLines: numberValue("GRIHA_TOOL_RESULT_MAX_LINES", 200, 1),
    keepRecentToolResults: numberValue("GRIHA_TOOL_RESULTS_KEEP_RECENT", 2, 0),
    oldResultMaxChars: numberValue("GRIHA_TOOL_RESULT_OLD_PREVIEW_CHARS", 360, 64),
  };
}

/** Cap a single tool result before it enters the model context. */
export function capToolResultContent(content: string, policy: ToolOutputPolicy = resolveToolOutputPolicy()): CapToolResultResult {
  const originalBytes = Buffer.byteLength(content, "utf8");
  let next = content;
  let truncated = false;
  const lines = next.split("\n");
  if (lines.length > policy.maxLines) {
    next = lines.slice(0, policy.maxLines).join("\n");
    truncated = true;
    next += `\n...[truncated: ${lines.length - policy.maxLines} more lines]`;
  }
  if (Buffer.byteLength(next, "utf8") > policy.maxBytes) {
    const suffix = `\n...[truncated to ${policy.maxBytes} bytes]`;
    let cut = next;
    const suffixBytes = Buffer.byteLength(suffix, "utf8");
    const budget = Math.max(64, policy.maxBytes - suffixBytes);
    while (Buffer.byteLength(cut, "utf8") > budget) {
      cut = cut.slice(0, Math.max(1, Math.floor(cut.length * 0.9)));
    }
    next = cut + suffix;
    truncated = true;
  }
  return {
    content: next,
    truncated,
    originalBytes,
    keptBytes: Buffer.byteLength(next, "utf8"),
  };
}

export interface ToolMessageLike {
  role: string;
  content?: string;
  name?: string;
  tool_call_id?: string;
}

export interface PruneToolMessagesResult<T extends ToolMessageLike> {
  messages: T[];
  prunedCount: number;
  savedBytes: number;
}

/**
 * Keep the latest `keepRecentToolResults` tool outputs intact; replace older
 * tool outputs with a compact preview while preserving tool_call_id/name so the
 * assistant tool-call protocol stays valid.
 */
export function pruneToolMessages<T extends ToolMessageLike>(
  messages: readonly T[],
  policy: ToolOutputPolicy = resolveToolOutputPolicy(),
): PruneToolMessagesResult<T> {
  const toolIndexes: number[] = [];
  for (let i = 0; i < messages.length; i++) if (messages[i]?.role === "tool") toolIndexes.push(i);
  if (toolIndexes.length <= policy.keepRecentToolResults) return { messages: [...messages], prunedCount: 0, savedBytes: 0 };
  const pruneUntil = toolIndexes.length - policy.keepRecentToolResults;
  const pruneSet = new Set<number>(toolIndexes.slice(0, pruneUntil));
  let prunedCount = 0;
  let savedBytes = 0;
  const out = messages.map((message, index) => {
    if (!pruneSet.has(index)) return message;
    const content = message.content ?? "";
    if (content.startsWith("[pruned tool output:")) return message;
    const originalBytes = Buffer.byteLength(content, "utf8");
    const preview = content.replace(/\s+/g, " ").slice(0, policy.oldResultMaxChars);
    const compact = `[pruned tool output: ${originalBytes} bytes; preview: ${preview}${content.length > policy.oldResultMaxChars ? "…" : ""}]`;
    const saved = Math.max(0, originalBytes - Buffer.byteLength(compact, "utf8"));
    prunedCount++;
    savedBytes += saved;
    return { ...message, content: compact };
  });
  return { messages: out, prunedCount, savedBytes };
}

/**
 * Prepare tool messages for one provider call.
 * With cacheFriendly=true the already-capped messages stay byte-identical inside
 * the active append-only turn; pruning older results here would rewrite earlier
 * prefix tokens and invalidate provider prefix caching mid-turn. Pruning happens
 * at the explicit compaction boundary instead.
 */
export function prepareToolMessagesForCall<T extends ToolMessageLike>(
  messages: readonly T[],
  policy: ToolOutputPolicy = resolveToolOutputPolicy(),
  options: { cacheFriendly?: boolean } = {},
): PruneToolMessagesResult<T> {
  if (options.cacheFriendly) return { messages: [...messages], prunedCount: 0, savedBytes: 0 };
  return pruneToolMessages(messages, policy);
}

export interface CompactionPolicy {
  agentRatioThreshold: number;
  gatewayRatioThreshold: number;
  cooldownMs: number;
  minTurns: number;
}

export const DEFAULT_COMPACTION_POLICY: CompactionPolicy = {
  agentRatioThreshold: 0.5,
  gatewayRatioThreshold: 0.85,
  cooldownMs: 60_000,
  minTurns: 4,
};

export type CompactionLevel = "none" | "agent" | "gateway";

export interface CompactionDecision {
  level: CompactionLevel;
  reason: string;
  ratio: number;
}

export function shouldCompactContext(
  state: { usedTokens: number; budgetTokens: number; turnCount: number },
  nowMs: number,
  lastCompactionAtMs: number | undefined,
  policy: CompactionPolicy = DEFAULT_COMPACTION_POLICY,
): CompactionDecision {
  const ratio = state.budgetTokens > 0 ? state.usedTokens / state.budgetTokens : 0;
  if (typeof lastCompactionAtMs === "number" && nowMs - lastCompactionAtMs < policy.cooldownMs) {
    return { level: "none", reason: "cooldown", ratio };
  }
  if (state.turnCount < policy.minTurns) return { level: "none", reason: "minTurns", ratio };
  if (ratio >= policy.gatewayRatioThreshold) return { level: "gateway", reason: "gateway threshold", ratio };
  if (ratio >= policy.agentRatioThreshold) return { level: "agent", reason: "agent threshold", ratio };
  return { level: "none", reason: "below threshold", ratio };
}
