import type { ChatChunk, ChatRequest, ProviderAdapter } from "./types.js";

/** Deterministic adapter for local dev/tests (no external calls). */
export class MockProviderAdapter implements ProviderAdapter {
  readonly kind = "mock";

  async *chat(req: ChatRequest): AsyncIterable<ChatChunk> {
    const lastUser = [...req.messages].reverse().find((m) => m.role === "user")?.content ?? "";
    const text = `Mock-ответ: ${lastUser.slice(0, 200)}`;
    for (const word of text.split(/(\s+)/)) {
      if (req.signal?.aborted) break;
      if (word) yield { type: "text", text: word };
    }
    yield { type: "usage", usage: { inputTokens: 10, outputTokens: text.length } };
    yield { type: "done" };
  }

  async healthCheck(): Promise<{ ok: boolean; message?: string }> {
    return { ok: true };
  }
}
