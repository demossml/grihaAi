/**
 * Honest provider capability descriptors.
 * Shape inspired by T3 Code ProviderAdapter/contracts (MIT, Copyright (c) 2026 T3 Tools Inc.);
 * implemented for Griha's plain provider gateway.
 */
import type { ProviderKind } from "@griha/secretary-core";

export interface ProviderCapabilities {
  implemented: boolean;
  streaming: boolean;
  tools: boolean;
  vision: boolean;
  jsonMode: boolean;
  reasoning: boolean;
  usage: boolean;
  embeddings: boolean;
  audioIn: boolean;
  audioOut: boolean;
  realtime: boolean;
}

export interface ProviderDescriptor {
  kind: ProviderKind;
  title: string;
  requiresApiKey: boolean;
  defaultBaseUrl?: string;
  capabilities: ProviderCapabilities;
  limitations: string[];
}

const CAPS = (partial: Partial<ProviderCapabilities> = {}): ProviderCapabilities => ({
  implemented: false,
  streaming: false,
  tools: false,
  vision: false,
  jsonMode: false,
  reasoning: false,
  usage: false,
  embeddings: false,
  audioIn: false,
  audioOut: false,
  realtime: false,
  ...partial,
});

export const PROVIDER_DESCRIPTORS: Record<ProviderKind, ProviderDescriptor> = {
  deepseek: {
    kind: "deepseek",
    title: "DeepSeek",
    requiresApiKey: true,
    defaultBaseUrl: "https://api.deepseek.com",
    capabilities: CAPS({ implemented: true, streaming: true, tools: true, vision: true, jsonMode: true, reasoning: true, usage: true }),
    limitations: ["Vision requires the deepseek-flash model", "No audio/STT/TTS/embeddings/realtime API", "Use browser/local voice fallback"],
  },
  openai: {
    kind: "openai",
    title: "OpenAI-compatible",
    requiresApiKey: true,
    defaultBaseUrl: "https://api.openai.com/v1",
    capabilities: CAPS({ implemented: true, streaming: true, tools: true, vision: true, jsonMode: true, reasoning: true, usage: true }),
    limitations: ["Adapter uses Chat Completions-compatible API"],
  },
  openai_compatible: {
    kind: "openai_compatible",
    title: "OpenAI-compatible endpoint",
    requiresApiKey: false,
    capabilities: CAPS({ implemented: true, streaming: true, tools: true, jsonMode: true, usage: true }),
    limitations: ["Capabilities depend on the upstream endpoint"],
  },
  ollama: {
    kind: "ollama",
    title: "Ollama (OpenAI-compatible)",
    requiresApiKey: false,
    defaultBaseUrl: "http://127.0.0.1:11434/v1",
    capabilities: CAPS({ implemented: true, streaming: true, tools: true }),
    limitations: ["Local endpoint; capabilities depend on the model"],
  },
  anthropic: {
    kind: "anthropic",
    title: "Anthropic",
    requiresApiKey: true,
    capabilities: CAPS(),
    limitations: ["Native Anthropic adapter is not implemented yet"],
  },
  gemini: {
    kind: "gemini",
    title: "Google Gemini",
    requiresApiKey: true,
    capabilities: CAPS(),
    limitations: ["Native Gemini adapter is not implemented yet"],
  },
  mock: {
    kind: "mock",
    title: "Mock (dev/tests)",
    requiresApiKey: false,
    capabilities: CAPS({ implemented: true, streaming: true, usage: true }),
    limitations: ["Deterministic local response; never calls the network"],
  },
};

export function providerDescriptor(kind: ProviderKind): ProviderDescriptor {
  return PROVIDER_DESCRIPTORS[kind];
}

export function providerCapabilities(kind: ProviderKind): ProviderCapabilities {
  return PROVIDER_DESCRIPTORS[kind].capabilities;
}
