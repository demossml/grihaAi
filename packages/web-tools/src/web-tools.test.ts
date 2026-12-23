import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { extractReadableContent } from "./extract.js";
import { createWebFetchService, type WebFetchHttpClient } from "./fetch.js";
import { createWebSearchService } from "./search.js";
import { defaultWebToolsConfig } from "./config.js";
import type { WebFetchResult, WebToolError } from "./types.js";

describe("web extraction", () => {
  it("extracts readable markdown from an HTML article", () => {
    const html = `<!doctype html><html><head><title>Test article</title></head><body>
      <article><h1>Hello</h1><p>${"This is a long paragraph about coffee and analytics. ".repeat(12)}</p></article>
    </body></html>`;
    const page = extractReadableContent({ body: html, contentType: "text/html; charset=utf-8", url: "https://example.com/a", mode: "markdown" });
    assert.equal(page.extractor, "readability");
    assert.equal(page.title, "Test article");
    assert.match(page.text, /Hello/);
    assert.match(page.text, /coffee and analytics/);
  });

  it("returns JSON pretty text and plain text", () => {
    const json = extractReadableContent({ body: '{"ok":true}', contentType: "application/json", url: "https://example.com/a", mode: "markdown" });
    assert.equal(json.extractor, "json");
    assert.match(json.text, /"ok": true/);
    const raw = extractReadableContent({ body: "plain text", contentType: "text/plain", url: "https://example.com/a", mode: "text" });
    assert.equal(raw.extractor, "raw");
    assert.equal(raw.text, "plain text");
  });
});

describe("web fetch service", () => {
  function fakeClient(handler: (input: { url?: string }) => Partial<{ status: number; statusText: string; headers: Record<string, string>; body: string; bodyEncoding: "text" | "base64"; bytes: number }>): WebFetchHttpClient {
    return {
      async request(input) {
        const partial = handler(input);
        return {
          ok: true,
          url: input.url ?? "",
          status: 200,
          statusText: "OK",
          headers: { "content-type": "text/html" },
          body: "",
          bodyEncoding: "text",
          truncated: false,
          bytes: 0,
          durationMs: 1,
          redirects: [],
          ...partial,
        };
      },
    };
  }

  it("fetches, caches, and pages extracted text", async () => {
    const config = defaultWebToolsConfig({ fetchMaxChars: 500, cacheTtlSeconds: 900 });
    let calls = 0;
    let clock = 1_000;
    const service = createWebFetchService({
      config,
      now: () => clock,
      httpClient: fakeClient((input) => {
        calls += 1;
        assert.equal(input.url, "https://example.com/article");
        return {
          body: `<html><head><title>Article</title></head><body><article>${"<p>Long text content here. </p>".repeat(150)}</article></body></html>`,
          bytes: 4000,
          headers: { "content-type": "text/html" },
        };
      }),
    });
    const first = await service.fetch({ url: "https://example.com/article", maxChars: 500 });
    assert.equal(first.ok, true);
    if (!first.ok) return;
    assert.equal(first.extractor, "readability");
    assert.equal(first.cached, false);
    assert.equal(first.truncated, true);
    assert.equal(first.text.length, 500);
    assert.ok(first.nextOffset && first.nextOffset > 0);

    const second = await service.fetch({ url: "https://example.com/article", maxChars: 500, offset: first.nextOffset });
    assert.equal(second.ok, true);
    if (!second.ok) return;
    assert.equal(second.cached, true);
    assert.equal(calls, 1);
    assert.equal(second.text.length > 0, true);
  });

  it("maps auth/status errors to structured hints", async () => {
    const config = defaultWebToolsConfig();
    const service = createWebFetchService({
      config,
      httpClient: fakeClient(() => ({ status: 401, headers: { "content-type": "application/json" }, body: "{}" })),
    });
    const result = await service.fetch({ url: "https://example.com/private" });
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.error, "web_auth_required");
    assert.match(result.hint ?? "", /http_request/);
  });
});

describe("web search service", () => {
  it("falls back to the next provider and caches the result", async () => {
    let braveCalls = 0;
    let ddgCalls = 0;
    const fetchImpl = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("api.search.brave.com")) {
        braveCalls += 1;
        return new Response("server error", { status: 500 });
      }
      if (url.includes("html.duckduckgo.com")) {
        ddgCalls += 1;
        return new Response(
          `<html><body><div class="result"><a class="result__a" href="https://example.com/one">Result One</a><div class="result__snippet">Snippet one</div></div></body></html>`,
          { status: 200, headers: { "content-type": "text/html" } },
        );
      }
      return new Response("", { status: 404 });
    }) as typeof fetch;
    let clock = 10_000;
    const service = createWebSearchService(
      defaultWebToolsConfig({ braveApiKey: "brave-key", searchProvider: "auto", cacheTtlSeconds: 900 }),
      { fetchImpl, now: () => clock },
    );
    const first = await service.search({ query: "coffee", count: 3 });
    assert.equal(first.ok, true);
    if (!first.ok) return;
    assert.equal(first.provider, "duckduckgo");
    assert.equal(first.results[0]?.title, "Result One");
    assert.equal(braveCalls, 1);
    const second = await service.search({ query: "coffee", count: 3 });
    assert.equal(second.ok, true);
    if (!second.ok) return;
    assert.equal(second.cached, true);
    assert.equal(braveCalls, 1);
    assert.equal(ddgCalls, 1);
    clock += 1;
    assert.equal(second.provider, "duckduckgo");
  });

  it("falls back to DuckDuckGo lite when the html endpoint returns no results", async () => {
    const calls: string[] = [];
    const fetchImpl = (async (input: string | URL | Request) => {
      const url = String(input);
      calls.push(url);
      if (url.includes("html.duckduckgo.com")) {
        return new Response("<html><body>anomaly challenge</body></html>", { status: 200 });
      }
      if (url.includes("lite.duckduckgo.com")) {
        return new Response(
          `<html><body><table><tr><td><a class="result-link" href="//duckduckgo.com/l/?uddg=${encodeURIComponent("https://example.com/lite")}">Lite Result</a></td></tr><tr><td class="result-snippet">Lite snippet</td></tr></table></body></html>`,
          { status: 200, headers: { "content-type": "text/html" } },
        );
      }
      return new Response("", { status: 404 });
    }) as typeof fetch;
    const service = createWebSearchService(
      defaultWebToolsConfig({ searchProvider: "duckduckgo" }),
      { fetchImpl },
    );
    const result = await service.search({ query: "test", count: 3 });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.provider, "duckduckgo");
    assert.equal(result.results[0]?.title, "Lite Result");
    assert.equal(result.results[0]?.url, "https://example.com/lite");
    assert.equal(calls.some((url) => url.includes("html.duckduckgo.com")), true);
    assert.equal(calls.some((url) => url.includes("lite.duckduckgo.com")), true);
  });

  it("returns a structured error when DuckDuckGo returns no parseable results", async () => {
    const fetchImpl = (async () =>
      new Response("<html><body>no results / block page</body></html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      })) as typeof fetch;
    const service = createWebSearchService(
      defaultWebToolsConfig({ searchProvider: "duckduckgo" }),
      { fetchImpl },
    );
    const result = await service.search({ query: "test" });
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.error, "web_search_failed");
    assert.match(result.hint ?? "", /DuckDuckGo не вернул результаты/);
  });
});
