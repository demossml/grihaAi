import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { ProviderConfig } from "@griha/secretary-core";
import { decryptSecret, encryptSecret, generateMasterKey, parseMasterKey, providerKeyAad } from "./crypto.js";
import { resolveModel } from "./model-roles.js";
import { MockProviderAdapter } from "./mock.js";
import { OpenAICompatibleAdapter } from "./openai-compatible.js";

const config: ProviderConfig = {
  id: "p1",
  tenantId: "t1",
  userId: "u1",
  kind: "deepseek",
  baseUrl: "https://api.deepseek.com",
  models: { main: "deepseek-chat", fast: "deepseek-chat", reasoning: "deepseek-reasoner" },
  enabled: true,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

describe("providers crypto and roles", () => {
  it("encrypts/decrypts with AAD binding", () => {
    const key = parseMasterKey(generateMasterKey());
    const enc = encryptSecret("sk-secret", key, providerKeyAad("t1", "u1", "provider"));
    assert.notEqual(enc, "sk-secret");
    assert.equal(decryptSecret(enc, key, providerKeyAad("t1", "u1", "provider")), "sk-secret");
    assert.throws(() => decryptSecret(enc, key, providerKeyAad("t1", "u2", "provider")));
  });

  it("resolves model roles with fallback to main", () => {
    assert.equal(resolveModel(config, "fast"), "deepseek-chat");
    assert.equal(resolveModel(config, "reasoning"), "deepseek-reasoner");
    assert.equal(resolveModel({ ...config, models: { main: "m" } }, "vision"), "m");
    assert.throws(() => resolveModel({ ...config, models: { main: "" } }, "main"));
  });

  it("streams mock text and done events", async () => {
    const chunks = [];
    for await (const chunk of new MockProviderAdapter().chat({ config: { ...config, kind: "mock", models: { main: "mock" } }, apiKey: "", messages: [{ role: "user", content: "Привет" }] })) {
      chunks.push(chunk);
    }
    const text = chunks.filter((c) => c.type === "text").map((c) => c.text).join("");
    assert.match(text, /Mock-ответ: Привет/);
    assert.equal(chunks.at(-1)?.type, "done");
  });
});

describe("OpenAI-compatible streaming", () => {
  it("parses SSE deltas, tool calls and usage", async () => {
    const encoder = new TextEncoder();
    const payloads = [
      { choices: [{ delta: { content: "Привет, " } }] },
      { choices: [{ delta: { content: "мир" } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, id: "call_1", function: { name: "task_create", arguments: '{"title":' } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"Позвонить"}' } }] } }] },
      { choices: [], usage: { prompt_tokens: 12, completion_tokens: 7 } },
    ];
    const sse = payloads.map((p) => `data: ${JSON.stringify(p)}\n\n`).join("") + "data: [DONE]\n\n";
    const fetchImpl: typeof fetch = async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(encoder.encode(sse));
            controller.close();
          },
        }),
        { status: 200, headers: { "Content-Type": "text/event-stream" } },
      ) as Response;
    const chunks = [];
    for await (const chunk of new OpenAICompatibleAdapter().chat({
      config,
      apiKey: "sk-test",
      messages: [{ role: "user", content: "hi" }],
      fetchImpl,
    })) {
      chunks.push(chunk);
    }
    const text = chunks.filter((c) => c.type === "text").map((c) => c.text).join("");
    assert.equal(text, "Привет, мир");
    const tool = chunks.find((c) => c.type === "tool_call");
    assert.equal(tool?.toolCall?.name, "task_create");
    assert.equal(tool?.toolCall?.arguments, `{"title":"Позвонить"}`);
    const usage = chunks.find((c) => c.type === "usage");
    assert.equal(usage?.usage?.inputTokens, 12);
    assert.equal(chunks.at(-1)?.type, "done");
  });

  it("maps HTTP errors to provider error classes", async () => {
    const fetchImpl: typeof fetch = async () => new Response("rate limit", { status: 429 });
    await assert.rejects(
      async () => {
        for await (const _chunk of new OpenAICompatibleAdapter().chat({ config, apiKey: "k", messages: [{ role: "user", content: "hi" }], fetchImpl })) {
          // consume
        }
      },
      (err: unknown) => Boolean(err && typeof err === "object" && "errorClass" in err && err.errorClass === "usage_limit"),
    );
  });
});
