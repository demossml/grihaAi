import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ProviderUrlError } from "@griha/providers";
import {
  EmbeddingProviderError,
  HashingEmbeddingProvider,
  OpenAiCompatibleEmbeddingProvider,
  createEmbeddingProviderFromEnv,
} from "./index.js";

function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += (a[i] ?? 0) * (b[i] ?? 0);
    na += (a[i] ?? 0) ** 2;
    nb += (b[i] ?? 0) ** 2;
  }
  return dot / Math.sqrt(na * nb);
}

describe("embedding providers", () => {
  it("builds deterministic normalized hashing embeddings with semantic overlap", async () => {
    const provider = new HashingEmbeddingProvider(128);
    const coffee = await provider.embed("Пользователь любит кофе по утрам");
    const tea = await provider.embed("Люблю кофе утром");
    const unrelated = await provider.embed("Квантовая механика и интегралы");
    assert.equal(coffee.length, 128);
    assert.ok(Math.abs(cosine(coffee, tea)) > Math.abs(cosine(coffee, unrelated)));
    assert.ok(Math.abs(cosine(coffee, coffee) - 1) < 1e-5);
    const batch = await provider.embedBatch(["кофе", "чай"]);
    assert.equal(batch.length, 2);
  });

  it("calls OpenAI-compatible embeddings and validates response", async () => {
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const fakeFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      calls.push({ url, body: JSON.parse(String(init?.body)) as Record<string, unknown> });
      return new Response(
        JSON.stringify({
          data: [
            { index: 1, embedding: [0, 1, 0] },
            { index: 0, embedding: [1, 0, 0] },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };
    const provider = new OpenAiCompatibleEmbeddingProvider({
      baseUrl: "https://api.example.com/v1",
      apiKey: "key",
      model: "embed-model",
      dimensions: 3,
      fetchImpl: fakeFetch,
    });
    const vectors = await provider.embedBatch(["one", "two"]);
    assert.deepEqual(vectors, [
      [1, 0, 0],
      [0, 1, 0],
    ]);
    assert.equal(calls[0]?.url, "https://api.example.com/v1/embeddings");
    assert.equal(calls[0]?.body.model, "embed-model");
    assert.equal(calls[0]?.body.dimensions, 3);
  });

  it("classifies errors and applies SSRF policy from env", async () => {
    const provider = new OpenAiCompatibleEmbeddingProvider({
      baseUrl: "https://api.example.com/v1",
      apiKey: "k",
      model: "m",
      fetchImpl: async () => new Response("busy", { status: 429 }),
    });
    await assert.rejects(
      () => provider.embed("x"),
      (error: unknown) => error instanceof EmbeddingProviderError && error.retryable && error.status === 429,
    );
    assert.ok(createEmbeddingProviderFromEnv({}) instanceof HashingEmbeddingProvider);
    assert.ok(
      createEmbeddingProviderFromEnv({ GRIHA_EMBEDDINGS_PROVIDER: "openai", GRIHA_EMBEDDINGS_BASE_URL: "https://api.example.com/v1" }) instanceof
        OpenAiCompatibleEmbeddingProvider,
    );
    assert.throws(
      () => createEmbeddingProviderFromEnv({ GRIHA_EMBEDDINGS_BASE_URL: "http://127.0.0.1:8000" }),
      (error: unknown) => error instanceof ProviderUrlError,
    );
  });
});
