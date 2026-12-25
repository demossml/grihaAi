export interface BuiltinAiCapabilities {
  prompt: boolean;
  summarizer: boolean;
  translator: boolean;
  languageDetector: boolean;
}

export function detectBuiltinAi(): BuiltinAiCapabilities {
  const scope = globalThis as typeof globalThis & {
    ai?: {
      languageModel?: unknown;
      summarizer?: unknown;
      translator?: unknown;
      languageDetector?: unknown;
    };
  };
  const ai = scope.ai;
  return {
    prompt: Boolean(ai?.languageModel),
    summarizer: Boolean(ai?.summarizer),
    translator: Boolean(ai?.translator),
    languageDetector: Boolean(ai?.languageDetector),
  };
}

export async function localSummarize(text: string, maxChars = 600): Promise<string | null> {
  const scope = globalThis as typeof globalThis & { ai?: { summarizer?: { create?: (options?: Record<string, unknown>) => Promise<{ summarize: (input: string) => Promise<string>; destroy?: () => void }> } } };
  const factory = scope.ai?.summarizer;
  if (!factory?.create || !text.trim()) return null;
  try {
    const session = await factory.create({ type: "key-points", format: "plain-text", length: "short" });
    const result = await session.summarize(text.slice(0, 24_000));
    session.destroy?.();
    return typeof result === "string" && result.trim().length > 0 ? result.slice(0, maxChars) : null;
  } catch {
    return null;
  }
}
