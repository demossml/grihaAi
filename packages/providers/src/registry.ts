import type { ProviderConfig } from "@griha/secretary-core";
import { MockProviderAdapter } from "./mock.js";
import { OpenAICompatibleAdapter } from "./openai-compatible.js";
import { ProviderError, type ProviderAdapter } from "./types.js";

export function createProviderAdapter(config: ProviderConfig): ProviderAdapter {
  if (config.kind === "mock") return new MockProviderAdapter();
  if (config.kind === "deepseek" || config.kind === "openai" || config.kind === "openai_compatible" || config.kind === "ollama") {
    return new OpenAICompatibleAdapter();
  }
  throw new ProviderError(`provider_not_supported:${config.kind}`, "auth");
}

export * from "./crypto.js";
export * from "./model-roles.js";
export * from "./types.js";
export { OpenAICompatibleAdapter, DEFAULT_DEEPSEEK_BASE_URL, normalizeBaseUrl } from "./openai-compatible.js";
export { MockProviderAdapter } from "./mock.js";
