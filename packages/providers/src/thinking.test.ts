import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { ProviderConfig } from "@griha/secretary-core";
import { OpenAICompatibleAdapter } from "./openai-compatible.js";

const config: ProviderConfig = {
  id: "p1",
  tenantId: "t1",
  userId: "u1",
  kind: "deepseek",
  baseUrl: "https://api.deepseek.com",
  models: { main: "deepseek-v4-pro", fast: "deepseek-flash", reasoning: "deepseek-v4-pro", vision: "deepseek-flash" },
  enabled: true,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

function sseResponse(payloads: unknown[]): Response {
  const encoder = new TextEncoder();
  const body = payloads.map((p) => `data: ${JSON.stringify(p)}\n\n`).join("") + "data: [DONE]\n\n";
  return new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(body));
        controller.close();
      },
    }),
    { status: 200, headers: { "Content-Type": "text/event-stream" } },
  );
}

describe("thinking mode, stream usage and cache-hit parsing (R-19)", () => {
  it("disables thinking for operational roles, keeps it only for reasoning, and asks for stream usage", async () => {
    const requests: Array<Record<string, unknown>> = [];
    const fetchImpl: typeof fetch = async (_input, init) => {
      requests.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
      return sseResponse([{ choices: [{ delta: { content: "ok" } }] }, { choices: [], usage: { prompt_tokens: 10, completion_tokens: 2 } }]);
    };
    const adapter = new OpenAICompatibleAdapter();
    for await (const _chunk of adapter.chat({ config, apiKey: "sk-test", role: "fast", messages: [{ role: "user", content: "hi" }], fetchImpl })) void _chunk;
    for await (const _chunk of adapter.chat({ config, apiKey: "sk-test", role: "vision", messages: [{ role: "user", content: "hi" }], fetchImpl })) void _chunk;
    for await (const _chunk of adapter.chat({ config, apiKey: "sk-test", role: "main", messages: [{ role: "user", content: "hi" }], fetchImpl })) void _chunk;
    for await (const _chunk of adapter.chat({ config, apiKey: "sk-test", role: "reasoning", messages: [{ role: "user", content: "hi" }], fetchImpl })) void _chunk;

    assert.deepEqual(requests[0]?.thinking, { type: "disabled" });
    assert.deepEqual(requests[1]?.thinking, { type: "disabled" });
    assert.deepEqual(requests[2]?.thinking, { type: "disabled" }, "main must not burn max_tokens on hidden reasoning");
    assert.equal(requests[3]?.thinking, undefined, "explicit reasoning role keeps the provider default");
    for (const request of requests) {
      assert.deepEqual(request.stream_options, { include_usage: true });
    }
    assert.equal(requests[0]?.model, "deepseek-flash");
    assert.equal(requests[2]?.model, "deepseek-v4-pro");
    assert.equal(requests[3]?.model, "deepseek-v4-pro");

    // Opt-out flag keeps thinking untouched.
    process.env.GRIHA_THINKING_DISABLE = "0";
    try {
      const before = requests.length;
      for await (const _chunk of adapter.chat({ config, apiKey: "sk-test", role: "fast", messages: [{ role: "user", content: "hi" }], fetchImpl })) void _chunk;
      assert.equal(requests[before]?.thinking, undefined);
    } finally {
      delete process.env.GRIHA_THINKING_DISABLE;
    }
  });

  it("does not send thinking to non-deepseek providers", async () => {
    const requests: Array<Record<string, unknown>> = [];
    const fetchImpl: typeof fetch = async (_input, init) => {
      requests.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
      return sseResponse([{ choices: [{ delta: { content: "ok" } }] }]);
    };
    for await (const _chunk of new OpenAICompatibleAdapter().chat({
      config: { ...config, kind: "openai", baseUrl: "https://api.openai.com/v1", models: { main: "gpt-4o-mini" } },
      apiKey: "sk-test",
      role: "fast",
      messages: [{ role: "user", content: "hi" }],
      fetchImpl,
    })) void _chunk;
    assert.equal(requests[0]?.thinking, undefined);
  });

  it("parses DeepSeek prompt_cache_hit_tokens and OpenAI cached_tokens", async () => {
    const deepseekFetch: typeof fetch = async () =>
      sseResponse([{ choices: [{ delta: { content: "ok" } }] }, { choices: [], usage: { prompt_tokens: 200, completion_tokens: 10, prompt_cache_hit_tokens: 120 } }]);
    const deepseekChunks: Array<{ inputTokens?: number; outputTokens?: number; cacheHitTokens?: number }> = [];
    for await (const chunk of new OpenAICompatibleAdapter().chat({ config, apiKey: "sk-test", role: "fast", messages: [{ role: "user", content: "hi" }], fetchImpl: deepseekFetch })) {
      if (chunk.type === "usage" && chunk.usage) deepseekChunks.push(chunk.usage);
    }
    assert.equal(deepseekChunks.at(-1)?.inputTokens, 200);
    assert.equal(deepseekChunks.at(-1)?.cacheHitTokens, 120);

    const openaiFetch: typeof fetch = async () =>
      sseResponse([{ choices: [{ delta: { content: "ok" } }] }, { choices: [], usage: { prompt_tokens: 300, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 100 } } }]);
    const openaiChunks: Array<{ cacheHitTokens?: number }> = [];
    for await (const chunk of new OpenAICompatibleAdapter().chat({
      config: { ...config, kind: "openai", baseUrl: "https://api.openai.com/v1", models: { main: "gpt-4o-mini" } },
      apiKey: "sk-test",
      role: "fast",
      messages: [{ role: "user", content: "hi" }],
      fetchImpl: openaiFetch,
    })) {
      if (chunk.type === "usage" && chunk.usage) openaiChunks.push(chunk.usage);
    }
    assert.equal(openaiChunks.at(-1)?.cacheHitTokens, 100);
  });
});
