export interface PromptCachePolicy {
  version: 1;
  providerKind: string;
  mode: "none" | "breakpoints" | "auto";
  breakpoints: Array<"system" | "tools" | "history">;
  keepaliveMs: number;
  cacheControl: boolean;
}

export interface StoredCachePolicy {
  id: string;
  providerKind: string;
  modelPattern: string;
  policy: Record<string, unknown>;
  version: number;
  enabled: boolean;
}

const CACHE_CONTROL_PROVIDERS: Record<string, true> = { anthropic: true, bedrock: true, vertex: true };

export function defaultPromptCachePolicy(providerKind: string, model?: string): PromptCachePolicy {
  const kind = String(providerKind || "openai").toLowerCase();
  if (kind === "mock" || kind === "ollama" || kind === "vllm" || kind === "local") {
    return { version: 1, providerKind: kind, mode: "none", breakpoints: [], keepaliveMs: 0, cacheControl: false };
  }
  if (kind === "deepseek" || /deepseek/i.test(model ?? "")) {
    return { version: 1, providerKind: kind, mode: "auto", breakpoints: ["system", "tools", "history"], keepaliveMs: 0, cacheControl: false };
  }
  if (CACHE_CONTROL_PROVIDERS[kind]) {
    return { version: 1, providerKind: kind, mode: "breakpoints", breakpoints: ["system", "tools", "history"], keepaliveMs: 0, cacheControl: true };
  }
  return { version: 1, providerKind: kind, mode: "auto", breakpoints: ["system", "tools", "history"], keepaliveMs: 0, cacheControl: false };
}

function matchesPattern(pattern: string, model: string): boolean {
  if (!pattern || pattern === "*") return true;
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
  return new RegExp(`^${escaped}$`, "i").test(model);
}

export function resolvePromptCachePolicy(input: {
  providerKind: string;
  model?: string;
  stored?: StoredCachePolicy[];
  env?: NodeJS.ProcessEnv;
}): PromptCachePolicy {
  const base = defaultPromptCachePolicy(input.providerKind, input.model);
  const model = input.model ?? "";
  const override = (input.stored ?? []).find((entry) => entry.enabled && entry.providerKind.toLowerCase() === input.providerKind.toLowerCase() && matchesPattern(entry.modelPattern, model));
  if (!override) {
    const keepalive = Number(input.env?.GRIHA_CACHE_KEEPALIVE_MS ?? "");
    if (Number.isFinite(keepalive) && keepalive > 0) return { ...base, keepaliveMs: Math.min(60_000, Math.floor(keepalive)) };
    return base;
  }
  const raw = override.policy;
  const mode = raw.mode === "none" || raw.mode === "breakpoints" || raw.mode === "auto" ? raw.mode : base.mode;
  const breakpoints = Array.isArray(raw.breakpoints)
    ? raw.breakpoints.filter((item): item is PromptCachePolicy["breakpoints"][number] => item === "system" || item === "tools" || item === "history")
    : base.breakpoints;
  const keepaliveMs = Number.isFinite(Number(raw.keepaliveMs)) ? Math.min(60_000, Math.max(0, Math.floor(Number(raw.keepaliveMs)))) : base.keepaliveMs;
  return {
    version: 1,
    providerKind: base.providerKind,
    mode,
    breakpoints: breakpoints.length ? breakpoints : base.breakpoints,
    keepaliveMs,
    cacheControl: typeof raw.cacheControl === "boolean" ? raw.cacheControl : base.cacheControl,
  };
}

export function promptCachePolicyVersion(policy: PromptCachePolicy): string {
  return `v${policy.version}:${policy.providerKind}:${policy.mode}:${policy.cacheControl ? "cc" : "noc"}:${policy.breakpoints.join("+") || "none"}`;
}
