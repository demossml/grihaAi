import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { ProviderConfig } from "@griha/secretary-core";
import { decryptSecret, encryptSecret, generateMasterKey, parseMasterKey, providerKeyAad } from "./crypto.js";
import { resolveModel } from "./model-roles.js";
import { MockProviderAdapter } from "./mock.js";
import { OpenAICompatibleAdapter } from "./openai-compatible.js";
import { defaultProviderUrlPolicy, ProviderUrlError, validateProviderBaseUrl } from "./url-policy.js";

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


describe("provider URL policy and timeouts", () => {
  it("blocks private/loopback and http provider URLs by default", () => {
    const policy = defaultProviderUrlPolicy({});
    assert.equal(validateProviderBaseUrl("https://api.deepseek.com", policy), "https://api.deepseek.com");
    assert.throws(() => validateProviderBaseUrl("http://127.0.0.1:11434/v1", policy), (err: unknown) => err instanceof ProviderUrlError && err.code === "base_url_scheme_forbidden");
    assert.throws(() => validateProviderBaseUrl("https://169.254.169.254/latest", policy), (err: unknown) => err instanceof ProviderUrlError && err.code === "base_url_private_forbidden");
    assert.throws(() => validateProviderBaseUrl("https://localhost/v1", policy), (err: unknown) => err instanceof ProviderUrlError);
    const allowLocal = defaultProviderUrlPolicy({ GRIHA_PROVIDER_ALLOW_HTTP: "1", GRIHA_PROVIDER_ALLOW_PRIVATE: "1" });
    assert.equal(validateProviderBaseUrl("http://127.0.0.1:11434/v1", allowLocal), "http://127.0.0.1:11434/v1");
    const allowlist = defaultProviderUrlPolicy({});
    assert.throws(() => validateProviderBaseUrl("https://evil.example/v1", { ...allowlist, allowedHosts: ["api.deepseek.com"] }), (err: unknown) => err instanceof ProviderUrlError);
  });

  it("aborts a hanging provider request by timeout", async () => {
    const fetchImpl: typeof fetch = (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true });
      });
    await assert.rejects(
      async () => {
        for await (const _chunk of new OpenAICompatibleAdapter().chat({ config, apiKey: "k", messages: [{ role: "user", content: "hi" }], fetchImpl, timeoutMs: 30, idleTimeoutMs: 20 })) {
          // consume
        }
      },
      (err: unknown) => Boolean(err && typeof err === "object" && "errorClass" in err && err.errorClass === "transient" && "message" in err && String(err.message).startsWith("provider_timeout")),
    );
  });
});
