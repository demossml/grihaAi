/**
 * Runtime ProviderAdapter: capabilities, deterministic error classification,
 * passive health checks and capability-based selection.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  HttpProviderAdapter,
  PiProviderAdapter,
  ProviderError,
  ProviderRegistry,
  classifyProviderError,
  shouldFallback,
} from "../../src/runtime/providers/index.js";

function fakeFetch(status: number, body: unknown): typeof fetch {
  return (async () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json", "x-ratelimit-reset-requests": "30s" },
    })) as unknown as typeof fetch;
}

describe("runtime providers", () => {
  it("classifies HTTP/network errors honestly", () => {
    assert.equal(classifyProviderError({ status: 401 }), "auth");
    assert.equal(classifyProviderError({ status: 403 }), "auth");
    assert.equal(classifyProviderError({ status: 429 }), "usage_limit");
    assert.equal(classifyProviderError({ status: 503 }), "transient");
    assert.equal(classifyProviderError(new Error("maximum context length exceeded")), "context_overflow");
    assert.equal(classifyProviderError(new Error("fetch failed ECONNREFUSED")), "transient");
    assert.equal(classifyProviderError(new Error("mystery")), "unknown");
    assert.equal(shouldFallback("usage_limit"), true);
    assert.equal(shouldFallback("transient"), true);
    assert.equal(shouldFallback("auth"), false);
    assert.equal(shouldFallback("context_overflow"), false);
  });

  it("HttpProviderAdapter returns text and usage on success", async () => {
    const adapter = new HttpProviderAdapter({
      id: "http:test",
      apiKey: "k",
      fetchFn: fakeFetch(200, {
        choices: [{ message: { content: "hello" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 3, completion_tokens: 2 },
      }),
    });
    const res = await adapter.prompt({ model: "m", messages: [{ role: "user", content: "hi" }] });
    assert.equal(res.text, "hello");
    assert.equal(res.usage?.inputTokens, 3);
  });

  it("HttpProviderAdapter maps 429 to ProviderError usage_limit with resetAt", async () => {
    const adapter = new HttpProviderAdapter({
      id: "http:test",
      apiKey: "k",
      fetchFn: fakeFetch(429, { error: "quota" }),
    });
    await assert.rejects(
      () => adapter.prompt({ model: "m", messages: [] }),
      (err: unknown) => {
        assert.ok(err instanceof ProviderError);
        assert.equal(err.errorClass, "usage_limit");
        assert.equal(err.resetAt, "30s");
        return true;
      },
    );
  });

  it("HttpProviderAdapter without api key fails auth before network", async () => {
    let called = false;
    const adapter = new HttpProviderAdapter({
      id: "http:nokey",
      fetchFn: (async () => {
        called = true;
        return new Response("{}");
      }) as unknown as typeof fetch,
    });
    await assert.rejects(
      () => adapter.prompt({ model: "m", messages: [] }),
      (err: unknown) => err instanceof ProviderError && err.errorClass === "auth",
    );
    assert.equal(called, false);
  });

  it("healthCheck is passive and never prompts/opens a session", async () => {
    let prompted = false;
    const pi = new PiProviderAdapter({
      model: "m",
      configured: true,
      call: async () => {
        prompted = true;
        return { text: "x" };
      },
    });
    const health = await pi.healthCheck();
    assert.deepEqual(health, { ok: true, status: "configured", passive: true });
    assert.equal(prompted, false);
  });

  it("registry selects by declared capabilities, not provider names", () => {
    const registry = new ProviderRegistry();
    registry.register(
      new PiProviderAdapter({
        id: "pi:a",
        model: "a",
        configured: true,
        capabilities: { vision: false, tools: true },
      }),
    );
    registry.register(
      new PiProviderAdapter({
        id: "pi:b",
        model: "b",
        configured: true,
        capabilities: { vision: true, tools: true },
      }),
    );
    assert.equal(registry.select({ vision: true })?.id, "pi:b");
    assert.equal(registry.select({ tools: true })?.id, "pi:a");
    assert.equal(registry.select({ rollback: true }), undefined);
  });
});
