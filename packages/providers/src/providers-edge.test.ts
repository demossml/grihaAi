import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import type { ProviderConfig } from "@griha/secretary-core";
import {
  DEFAULT_DEEPSEEK_BASE_URL,
  MockProviderAdapter,
  OpenAICompatibleAdapter,
  ProviderError,
  createProviderAdapter,
  decryptSecret,
  encryptSecret,
  generateMasterKey,
  normalizeBaseUrl,
  parseMasterKey,
  providerKeyAad,
  resolveModel,
} from "./index.js";
import {
  assertPublicHostResolution,
  defaultProviderUrlPolicy,
  providerUrlPolicyForKind,
  ProviderUrlError,
  validateProviderBaseUrl,
  type ProviderUrlPolicy,
} from "./url-policy.js";
import { providerCapabilities, providerDescriptor, PROVIDER_DESCRIPTORS } from "./capabilities.js";

const config: ProviderConfig = {
  id: "p1",
  tenantId: "t1",
  userId: "u1",
  kind: "deepseek",
  baseUrl: "https://api.deepseek.com",
  models: { main: "deepseek-v4-pro", fast: "deepseek-flash" },
  enabled: true,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

const originalDnsFlag = process.env.GRIHA_SSRF_DNS;
afterEach(() => {
  if (originalDnsFlag === undefined) delete process.env.GRIHA_SSRF_DNS;
  else process.env.GRIHA_SSRF_DNS = originalDnsFlag;
});

async function consume(adapter: OpenAICompatibleAdapter, req: Parameters<OpenAICompatibleAdapter["chat"]>[0]) {
  const chunks = [];
  for await (const chunk of adapter.chat(req)) chunks.push(chunk);
  return chunks;
}

describe("provider URL policy", () => {
  it("parses env policy and validates allowed hosts", () => {
    assert.deepEqual(defaultProviderUrlPolicy({}), { allowHttp: false, allowPrivate: false });
    assert.deepEqual(
      defaultProviderUrlPolicy({
        GRIHA_PROVIDER_ALLOW_HTTP: "1",
        GRIHA_PROVIDER_ALLOW_PRIVATE: "1",
        GRIHA_PROVIDER_ALLOWED_HOSTS: " api.deepseek.com , .example.com ",
      }),
      {
        allowHttp: true,
        allowPrivate: true,
        allowedHosts: ["api.deepseek.com", ".example.com"],
      },
    );
    const allowAll: ProviderUrlPolicy = { allowHttp: true, allowPrivate: true };
    assert.equal(validateProviderBaseUrl("https://api.example.com/v1/", allowAll), "https://api.example.com/v1");
    assert.equal(providerUrlPolicyForKind("ollama", {}).allowPrivate, false);
    assert.deepEqual(providerUrlPolicyForKind("ollama", { GRIHA_OLLAMA_ALLOW_LOCAL: "1" }), {
      allowHttp: true,
      allowPrivate: true,
    });
    assert.equal(providerUrlPolicyForKind("deepseek", { GRIHA_OLLAMA_ALLOW_LOCAL: "1" }).allowHttp, false);
  });

  it("rejects malformed, credentialed and private URLs", () => {
    const policy = defaultProviderUrlPolicy({});
    const check = (url: string, code: string) =>
      assert.throws(
        () => validateProviderBaseUrl(url, policy),
        (err: unknown) => err instanceof ProviderUrlError && err.code === code,
      );
    check("", "base_url_required");
    check("not a url", "base_url_invalid");
    check("https://user:pass@example.com", "base_url_credentials_forbidden");
    check("http://example.com", "base_url_scheme_forbidden");
    check("https://example.com/#hash", "base_url_invalid");
    assert.throws(
      () => validateProviderBaseUrl("https://example.com", { allowHttp: false, allowPrivate: false, allowedHosts: ["api.example.com"] }),
      (err: unknown) => err instanceof ProviderUrlError && err.code === "base_url_host_forbidden",
    );
    for (const host of [
      "localhost",
      "foo.localhost",
      "foo.local",
      "metadata.google.internal",
      "metadata",
      "0.0.0.0",
      "10.1.2.3",
      "127.0.0.1",
      "100.64.0.1",
      "169.254.169.254",
      "172.16.0.1",
      "192.168.1.1",
      "198.18.0.1",
      "224.0.0.1",
      "::1",
      "::",
      "fc00::1",
      "fd12::1",
      "fe80::1",
      "ff02::1",
      "::ffff:127.0.0.1",
    ]) {
      assert.throws(() => validateProviderBaseUrl(`https://${host}/v1`, policy), ProviderUrlError, host);
    }
    assert.equal(validateProviderBaseUrl("https://8.8.8.8/v1", { ...policy, allowPrivate: true }), "https://8.8.8.8/v1");
    assert.equal(
      validateProviderBaseUrl("https://api.sub.example.com/v1", { ...policy, allowedHosts: [".example.com"] }),
      "https://api.sub.example.com/v1",
    );
  });

  it("checks DNS resolution for public hosts", async () => {
    process.env.GRIHA_SSRF_DNS = "0";
    await assertPublicHostResolution("example.com", async () => [{ address: "10.0.0.1" }]);
    delete process.env.GRIHA_SSRF_DNS;
    await assertPublicHostResolution("", async () => [{ address: "10.0.0.1" }]);
    await assertPublicHostResolution("127.0.0.1", async () => [{ address: "10.0.0.1" }]);
    await assertPublicHostResolution("::1", async () => [{ address: "10.0.0.1" }]);
    await assertPublicHostResolution("example.com", async () => [{ address: "8.8.8.8" }]);
    await assertPublicHostResolution("missing.test", async () => {
      throw new Error("dns failure");
    });
    await assert.rejects(
      () => assertPublicHostResolution("evil.test", async () => [{ address: "127.0.0.1" }]),
      (err: unknown) => err instanceof ProviderUrlError && err.code === "base_url_private_forbidden",
    );
  });
});

describe("provider adapters, registry and descriptors", () => {
  it("normalizes URLs, resolves models and creates adapters", async () => {
    assert.equal(normalizeBaseUrl({ ...config, baseUrl: " https://x.test/v1/// " }), "https://x.test/v1");
    assert.equal(normalizeBaseUrl({ ...config, baseUrl: undefined, kind: "deepseek" }), DEFAULT_DEEPSEEK_BASE_URL);
    assert.equal(normalizeBaseUrl({ ...config, baseUrl: undefined, kind: "openai" }), "https://api.openai.com/v1");
    assert.equal(normalizeBaseUrl({ ...config, baseUrl: undefined, kind: "ollama" }), "http://127.0.0.1:11434/v1");
    assert.equal(normalizeBaseUrl({ ...config, baseUrl: undefined, kind: "anthropic" }), DEFAULT_DEEPSEEK_BASE_URL);
    assert.equal(resolveModel(config, "main", " override "), "override");
    assert.equal(resolveModel(config, "fast"), "deepseek-flash");
    assert.throws(
      () => resolveModel({ ...config, models: {} as ProviderConfig["models"] }, "main"),
      (err: unknown) => err instanceof ProviderError && err.message === "model_not_configured:main",
    );
    assert.equal(createProviderAdapter({ ...config, kind: "mock" }).kind, "mock");
    assert.equal(createProviderAdapter({ ...config, kind: "deepseek" }).kind, "openai-compatible");
    assert.equal(createProviderAdapter({ ...config, kind: "openai" }).kind, "openai-compatible");
    assert.equal(createProviderAdapter({ ...config, kind: "openai_compatible" }).kind, "openai-compatible");
    assert.equal(createProviderAdapter({ ...config, kind: "ollama" }).kind, "openai-compatible");
    assert.throws(
      () => createProviderAdapter({ ...config, kind: "anthropic" as ProviderConfig["kind"] }),
      (err: unknown) => err instanceof ProviderError && err.message === "provider_not_supported:anthropic",
    );
    assert.equal((await new MockProviderAdapter().healthCheck()).ok, true);
  });

  it("exposes honest capability descriptors", () => {
    assert.equal(providerDescriptor("deepseek").requiresApiKey, true);
    assert.equal(providerCapabilities("deepseek").vision, true);
    assert.equal(providerCapabilities("mock").realtime, false);
    assert.equal(PROVIDER_DESCRIPTORS.openai_compatible.requiresApiKey, false);
    assert.deepEqual(providerDescriptor("ollama").capabilities.tools, true);
  });

  it("encrypts with AAD and validates key/token lengths", () => {
    const key = parseMasterKey(generateMasterKey());
    assert.equal(key.length, 32);
    assert.throws(() => encryptSecret("x", Buffer.alloc(31), "aad"), /32 bytes/);
    assert.throws(() => decryptSecret("x", Buffer.alloc(31), "aad"), /32 bytes/);
    assert.throws(() => decryptSecret("short", key, "aad"), /too short/);
    const enc = encryptSecret("secret", key, providerKeyAad("t", "u", "p"));
    assert.equal(decryptSecret(enc, key, providerKeyAad("t", "u", "p")), "secret");
    assert.throws(() => parseMasterKey("abc"));
  });
});

describe("OpenAI-compatible edge cases", () => {
  it("sends images/tools/thinking settings and parses non-stream JSON", async () => {
    process.env.GRIHA_SSRF_DNS = "0";
    const bodies: Record<string, unknown>[] = [];
    const headers: Record<string, string>[] = [];
    const fetchImpl = (async (_url: string, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      headers.push((init?.headers ?? {}) as Record<string, string>);
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: "json-answer",
                tool_calls: [{ id: "tc1", function: { name: "fn", arguments: "{}" } }, { id: "tc2" }],
              },
            },
          ],
          usage: { prompt_tokens: 4, completion_tokens: 3, prompt_tokens_details: { cached_tokens: 2 } },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const chunks = await consume(new OpenAICompatibleAdapter(), {
      config: { ...config, baseUrl: "https://api.example.com/v1" },
      apiKey: "key",
      role: "main",
      maxTokens: 50,
      temperature: 0.4,
      tools: [{ type: "function", function: { name: "fn", description: "d", parameters: {} } }],
      messages: [
        { role: "user", content: "describe", images: [{ dataUrl: "data:image/png;base64,abc", detail: "high" }, { dataUrl: "data:image/jpeg;base64,def" }] },
        { role: "assistant", content: "ok", name: "bot", tool_calls: [{ id: "c1", type: "function", function: { name: "fn", arguments: "{}" } }] },
        { role: "tool", content: "out", tool_call_id: "c1" },
      ],
      fetchImpl,
      timeoutMs: 2000,
      idleTimeoutMs: 1000,
    });
    assert.equal(headers[0]?.Authorization, "Bearer key");
    assert.deepEqual(bodies[0]?.thinking, { type: "disabled" });
    assert.equal(bodies[0]?.temperature, 0.4);
    assert.equal(bodies[0]?.max_tokens, 50);
    assert.deepEqual(bodies[0]?.stream_options, { include_usage: true });
    const firstMessage = (bodies[0]?.messages as Array<Record<string, unknown>>)[0];
    assert.equal(Array.isArray(firstMessage.content), true);
    assert.deepEqual(chunks.filter((c) => c.type === "text"), [{ type: "text", text: "json-answer" }]);
    const tools = chunks.filter((c) => c.type === "tool_call");
    assert.equal(tools[0]?.toolCall?.name, "fn");
    assert.equal(tools[1]?.toolCall?.name, "");
    const usage = chunks.find((c) => c.type === "usage");
    assert.deepEqual(usage?.usage, { inputTokens: 4, outputTokens: 3, cacheHitTokens: 2 });
    assert.equal(chunks.at(-1)?.type, "done");

    // Non-deepseek provider and reasoning role omit thinking; empty API key omits Authorization.
    await consume(new OpenAICompatibleAdapter(), {
      config: { ...config, kind: "openai", baseUrl: "https://api.example.com/v1" },
      apiKey: "",
      messages: [{ role: "user", content: "hi" }],
      fetchImpl,
    });
    assert.equal(bodies[1]?.thinking, undefined);
    assert.equal(headers[1]?.Authorization, undefined);

    await consume(new OpenAICompatibleAdapter(), {
      config,
      apiKey: "key",
      role: "reasoning",
      messages: [{ role: "user", content: "hi" }],
      fetchImpl,
    });
    assert.equal(bodies[2]?.thinking, undefined);

    process.env.GRIHA_THINKING_DISABLE = "0";
    await consume(new OpenAICompatibleAdapter(), {
      config,
      apiKey: "key",
      messages: [{ role: "user", content: "hi" }],
      fetchImpl,
    });
    delete process.env.GRIHA_THINKING_DISABLE;
    assert.equal(bodies[3]?.thinking, undefined);
  });

  it("handles SSE chunks, malformed lines, tool call variants, cache usage and done", async () => {
    process.env.GRIHA_SSRF_DNS = "0";
    const encoder = new TextEncoder();
    const lines = [
      "event: message",
      "data: not-json",
      `data: ${JSON.stringify({ choices: [{ delta: { content: "A" } }] })}`,
      `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 1, function: { name: "g", arguments: "{\"a\":1}" } }] } }] })}`,
      `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "id0", function: { name: "f", arguments: "{" } }] } }] })}`,
      `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: "}" } }, null, { index: 2, function: { name: "n" } }] } }] })}`,
      `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 2, completion_tokens: 1, prompt_cache_hit_tokens: 1 } })}`,
      "data: [DONE]",
    ];
    const sse = lines.join("\n") + "\n";
    const fetchImpl = (async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(encoder.encode(sse.slice(0, 40)));
            controller.enqueue(encoder.encode(sse.slice(40)));
            controller.close();
          },
        }),
        { status: 200, headers: { "content-type": "text/event-stream" } },
      )) as unknown as typeof fetch;
    const chunks = await consume(new OpenAICompatibleAdapter(), {
      config,
      apiKey: "key",
      messages: [{ role: "user", content: "hi" }],
      fetchImpl,
      timeoutMs: 2000,
      idleTimeoutMs: 1000,
    });
    const tools = chunks.filter((c) => c.type === "tool_call").map((c) => c.toolCall);
    assert.equal(tools[0]?.name, "f");
    assert.equal(tools[0]?.arguments, "{}");
    assert.equal(tools[1]?.name, "g");
    assert.equal(tools[2]?.name, "n");
    assert.equal(tools[2]?.arguments, "{}");
    assert.deepEqual(chunks.find((c) => c.type === "usage")?.usage, {
      inputTokens: 2,
      outputTokens: 1,
      cacheHitTokens: 1,
    });
  });

  it("classifies HTTP errors and supports health checks", async () => {
    process.env.GRIHA_SSRF_DNS = "0";
    const cases: Array<[number, string, string, number | undefined]> = [
      [401, "no", "auth", undefined],
      [403, "no", "auth", undefined],
      [429, "slow", "usage_limit", 30],
      [500, "oops", "transient", undefined],
      [400, "bad request", "unknown", undefined],
      [400, "context length exceeded", "context_overflow", undefined],
    ];
    for (const [status, body, errorClass, retryAfter] of cases) {
      const fetchImpl = (async () =>
        new Response(body, {
          status,
          headers: retryAfter ? { "retry-after": String(retryAfter) } : undefined,
        })) as unknown as typeof fetch;
      await assert.rejects(
        () =>
          consume(new OpenAICompatibleAdapter(), {
            config,
            apiKey: "k",
            messages: [{ role: "user", content: "hi" }],
            fetchImpl,
          }),
        (err: unknown) =>
          err instanceof ProviderError &&
          err.errorClass === errorClass &&
          err.retryAfterSec === retryAfter,
      );
    }

    const dateRetry = new Response("rate", { status: 429, headers: { "retry-after": new Date(Date.now() + 5000).toUTCString() } });
    await assert.rejects(
      () =>
        consume(new OpenAICompatibleAdapter(), {
          config,
          apiKey: "k",
          messages: [{ role: "user", content: "hi" }],
          fetchImpl: (async () => dateRetry) as unknown as typeof fetch,
        }),
      (err: unknown) => err instanceof ProviderError && err.retryAfterSec !== undefined && err.retryAfterSec >= 0,
    );

    const adapter = new OpenAICompatibleAdapter();
    assert.deepEqual(await adapter.healthCheck({ ...config, baseUrl: "http://127.0.0.1:1" }, "k"), {
      ok: false,
      message: "base_url_scheme_forbidden",
    });
    assert.equal(
      (await adapter.healthCheck(config, "k", (async () => new Response("{}", { status: 200 })) as unknown as typeof fetch)).ok,
      true,
    );
    assert.equal(
      (await adapter.healthCheck(config, "k", (async () => new Response("bad", { status: 401 })) as unknown as typeof fetch)).message,
      "provider_auth_failed",
    );
    assert.equal(
      (await adapter.healthCheck(config, "k", (async () => { throw new Error("net"); }) as unknown as typeof fetch)).message,
      "net",
    );
    assert.equal(
      (await adapter.healthCheck(config, "k", (async () => { throw "str"; }) as unknown as typeof fetch)).message,
      "network_error",
    );
  });

  it("maps cancellation, stream errors and idle timeout", async () => {
    process.env.GRIHA_SSRF_DNS = "0";
    const adapter = new OpenAICompatibleAdapter();
    const aborted = new AbortController();
    aborted.abort();
    const abortFetch = ((_url: string, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        if (init?.signal?.aborted) reject(new Error("aborted"));
        else init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      })) as unknown as typeof fetch;
    await assert.rejects(
      () =>
        consume(adapter, {
          config,
          apiKey: "k",
          messages: [{ role: "user", content: "hi" }],
          signal: aborted.signal,
          fetchImpl: abortFetch,
        }),
      (err: unknown) => err instanceof ProviderError && err.message === "provider_cancelled",
    );

    const fetchError = (async () => {
      throw new Error("boom");
    }) as unknown as typeof fetch;
    await assert.rejects(
      () => consume(adapter, { config, apiKey: "k", messages: [{ role: "user", content: "hi" }], fetchImpl: fetchError }),
      (err: unknown) => err instanceof ProviderError && err.message === "provider_network_error",
    );

    // Broken JSON body in a JSON response.
    const badJson = (async () =>
      new Response("not-json", { status: 200, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;
    await assert.rejects(
      () => consume(adapter, { config, apiKey: "k", messages: [{ role: "user", content: "hi" }], fetchImpl: badJson }),
      (err: unknown) => err instanceof ProviderError && err.message === "provider_network_error",
    );

    // Stream read error.
    const brokenStream = (async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.error(new Error("stream fail"));
          },
        }),
        { status: 200, headers: { "content-type": "text/event-stream" } },
      )) as unknown as typeof fetch;
    await assert.rejects(
      () => consume(adapter, { config, apiKey: "k", messages: [{ role: "user", content: "hi" }], fetchImpl: brokenStream }),
      (err: unknown) => err instanceof ProviderError && err.message === "provider_stream_error",
    );

    // Idle timeout while reading stream.
    const hangingStream = ((_url: string, init?: RequestInit) => {
      let streamController: ReadableStreamDefaultController<Uint8Array> | undefined;
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          streamController = controller;
        },
      });
      init?.signal?.addEventListener("abort", () => streamController?.error(new Error("aborted")));
      return Promise.resolve(new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } }));
    }) as unknown as typeof fetch;
    await assert.rejects(
      () =>
        consume(adapter, {
          config,
          apiKey: "k",
          messages: [{ role: "user", content: "hi" }],
          fetchImpl: hangingStream,
          timeoutMs: 1000,
          idleTimeoutMs: 10,
        }),
      (err: unknown) => err instanceof ProviderError && err.message === "provider_timeout_idle",
    );
  });
});
