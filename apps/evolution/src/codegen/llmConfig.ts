/**
 * W8-1: provider defaults so any OpenAI-compatible LLM can be used
 * (deepseek / openai / anthropic-compatible proxy / local ollama).
 */
export interface LlmConfigInput {
  provider?: string;
  base_url?: string;
  model?: string;
  api_key?: string;
}

export interface ResolvedLlmConfig {
  provider: string;
  baseUrl: string;
  model: string;
  apiKey?: string;
}

export const PROVIDER_DEFAULTS: Record<string, { baseUrl: string; model: string }> = {
  deepseek: { baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat" },
  openai: { baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini" },
  anthropic: { baseUrl: "https://api.anthropic.com/v1", model: "claude-3-5-haiku" },
  ollama: { baseUrl: "http://127.0.0.1:11434/v1", model: "qwen2.5-coder" },
};

export function resolveLlmConfig(cfg: LlmConfigInput): ResolvedLlmConfig {
  const provider = (cfg.provider ?? "deepseek").toLowerCase();
  const defaults = PROVIDER_DEFAULTS[provider];
  if (!defaults && !cfg.base_url) throw new Error(`unknown_llm_provider:${provider}`);
  return {
    provider,
    baseUrl: (cfg.base_url || defaults.baseUrl).replace(/\/$/, ""),
    model: cfg.model || defaults?.model || "",
    ...(cfg.api_key ? { apiKey: cfg.api_key } : {}),
  };
}
