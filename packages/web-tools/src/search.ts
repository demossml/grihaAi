import { parseHTML } from "linkedom";
import type { WebToolsConfig } from "./config.js";
import {
  webToolError,
  type WebFreshness,
  type WebSearchHit,
  type WebSearchInput,
  type WebSearchResult,
  type WebToolError,
} from "./types.js";

export interface WebSearchProvider {
  id: string;
  search(input: { query: string; count: number; freshness?: WebFreshness }): Promise<WebSearchHit[]>;
}

interface SearchCacheEntry {
  result: WebSearchResult;
  expiresAt: number;
}

const MAX_CACHE_ENTRIES = 100;

function clampCount(value: number | undefined): number {
  if (!value || !Number.isFinite(value)) return 5;
  return Math.min(10, Math.max(1, Math.floor(value)));
}

function normalizeFreshness(value: string | undefined): WebFreshness {
  return value === "day" || value === "week" || value === "month" || value === "year" ? value : "any";
}

function decodeEntities(text: string): string {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

async function fetchWithTimeout(fetchImpl: typeof fetch, url: string, init: RequestInit, timeoutMs = 15_000): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export interface WebSearchService {
  search(input: WebSearchInput): Promise<WebSearchResult | WebToolError>;
  clearCache(): void;
}

export function createWebSearchService(
  config: WebToolsConfig,
  deps: { fetchImpl?: typeof fetch; now?: () => number } = {},
): WebSearchService {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const now = deps.now ?? (() => Date.now());
  const cache = new Map<string, SearchCacheEntry>();

  const brave: WebSearchProvider = {
    id: "brave",
    async search({ query, count, freshness }) {
      if (!config.braveApiKey) throw new Error("brave_api_key_missing");
      const params = new URLSearchParams({ q: query, count: String(count) });
      if (freshness && freshness !== "any") {
        const map: Record<string, string> = { day: "pd", week: "pw", month: "pm", year: "py" };
        params.set("freshness", map[freshness] ?? "");
      }
      const res = await fetchWithTimeout(
        fetchImpl,
        `https://api.search.brave.com/res/v1/web/search?${params.toString()}`,
        { headers: { Accept: "application/json", "X-Subscription-Token": config.braveApiKey } },
      );
      if (!res.ok) throw new Error(`brave_http_${res.status}`);
      const data = (await res.json()) as { web?: { results?: Array<Record<string, unknown>> } };
      return (data.web?.results ?? []).map((item) => {
        const profile = item.profile && typeof item.profile === "object" ? item.profile : null;
        const siteName = profile && "name" in profile && typeof profile.name === "string" ? profile.name : undefined;
        return {
          title: typeof item.title === "string" ? item.title : "",
          url: typeof item.url === "string" ? item.url : "",
          ...(typeof item.description === "string" ? { snippet: decodeEntities(item.description.replace(/<[^>]+>/g, "")) } : {}),
          ...(typeof item.age === "string" ? { published: item.age } : {}),
          ...(siteName ? { siteName } : {}),
        };
      });
    },
  };

  const tavily: WebSearchProvider = {
    id: "tavily",
    async search({ query, count }) {
      if (!config.tavilyApiKey) throw new Error("tavily_api_key_missing");
      const res = await fetchWithTimeout(fetchImpl, "https://api.tavily.com/search", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ api_key: config.tavilyApiKey, query, max_results: count, search_depth: "basic" }),
      });
      if (!res.ok) throw new Error(`tavily_http_${res.status}`);
      const data = (await res.json()) as { results?: Array<Record<string, unknown>> };
      return (data.results ?? []).map((item) => ({
        title: typeof item.title === "string" ? item.title : "",
        url: typeof item.url === "string" ? item.url : "",
        ...(typeof item.content === "string" ? { snippet: item.content.slice(0, 500) } : {}),
        ...(typeof item.published_date === "string" ? { published: item.published_date } : {}),
      }));
    },
  };

  const searxng: WebSearchProvider = {
    id: "searxng",
    async search({ query, count }) {
      if (!config.searxngUrl) throw new Error("searxng_url_missing");
      const params = new URLSearchParams({ q: query, format: "json", language: "ru" });
      const res = await fetchWithTimeout(fetchImpl, `${config.searxngUrl}/search?${params.toString()}`, {
        headers: { Accept: "application/json" },
      });
      if (!res.ok) throw new Error(`searxng_http_${res.status}`);
      const data = (await res.json()) as { results?: Array<Record<string, unknown>> };
      return (data.results ?? []).slice(0, count).map((item) => ({
        title: typeof item.title === "string" ? item.title : "",
        url: typeof item.url === "string" ? item.url : "",
        ...(typeof item.content === "string" ? { snippet: item.content.slice(0, 500) } : {}),
        ...(typeof item.publishedDate === "string" ? { published: item.publishedDate } : {}),
      }));
    },
  };

  const duckDuckGoHeaders = {
    Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "ru-RU,ru;q=0.9,en;q=0.8",
    "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36",
    Referer: "https://duckduckgo.com/",
  };

  const parseDuckDuckGoResults = (html: string, count: number): WebSearchHit[] => {
    const { document } = parseHTML(html);
    // linkedom's querySelectorAll returns unknown nodes in its published types.
    type ResultNode = {
      getAttribute(name: string): string | null;
      textContent?: string | null;
      closest(selector: string): { querySelector(selector: string): { textContent?: string | null } | null } | null;
    };
    const selectors = [
      ".result__a",
      "a.result-link",
      'a[href*="uddg="]',
    ];
    const links: ResultNode[] = [];
    const seenNodes = new Set<unknown>();
    for (const selector of selectors) {
      for (const node of Array.from(document.querySelectorAll(selector))) {
        if (seenNodes.has(node)) continue;
        seenNodes.add(node);
        links.push(node as unknown as ResultNode);
      }
    }
    const hits: WebSearchHit[] = [];
    const seenUrls = new Set<string>();
    for (const link of links) {
      if (hits.length >= count) break;
      const href = link.getAttribute("href") ?? "";
      const title = link.textContent?.trim() ?? "";
      if (!title || !href) continue;
      let url = href;
      try {
        const parsed = new URL(href, "https://duckduckgo.com");
        const uddg = parsed.searchParams.get("uddg");
        url = uddg ?? parsed.toString();
        if (!/^https?:\/\//i.test(url)) continue;
      } catch {
        continue;
      }
      if (seenUrls.has(url)) continue;
      seenUrls.add(url);
      const row = link.closest(".result") ?? link.closest("tr");
      const snippet =
        row?.querySelector(".result__snippet")?.textContent?.trim() ??
        row?.querySelector(".result-snippet")?.textContent?.trim();
      hits.push({
        title: decodeEntities(title),
        url,
        ...(snippet ? { snippet: decodeEntities(snippet) } : {}),
      });
    }
    return hits;
  };

  const duckduckgo: WebSearchProvider = {
    id: "duckduckgo",
    async search({ query, count }) {
      const params = new URLSearchParams({ q: query, kl: "ru-ru" });
      const endpoints = [
        `https://html.duckduckgo.com/html/?${params.toString()}`,
        `https://lite.duckduckgo.com/lite/?${params.toString()}`,
      ];
      let lastError = "duckduckgo_empty";
      for (const url of endpoints) {
        try {
          const res = await fetchWithTimeout(fetchImpl, url, { headers: duckDuckGoHeaders });
          if (!res.ok) {
            lastError = `duckduckgo_http_${res.status}`;
            continue;
          }
          const html = await res.text();
          const hits = parseDuckDuckGoResults(html, count);
          if (hits.length > 0) return hits;
          lastError = "duckduckgo_empty";
        } catch (error) {
          lastError = error instanceof Error ? error.message : "duckduckgo_failed";
        }
      }
      throw new Error(lastError);
    },
  };

  const providers: Record<string, WebSearchProvider> = { brave, tavily, searxng, duckduckgo };

  const providerChain = (): WebSearchProvider[] => {
    if (config.searchProvider !== "auto") {
      const chosen = providers[config.searchProvider];
      return chosen ? [chosen] : [];
    }
    const chain: WebSearchProvider[] = [];
    if (config.braveApiKey) chain.push(brave);
    if (config.tavilyApiKey) chain.push(tavily);
    if (config.searxngUrl) chain.push(searxng);
    chain.push(duckduckgo);
    return chain;
  };

  return {
    clearCache() {
      cache.clear();
    },
    async search(input: WebSearchInput): Promise<WebSearchResult | WebToolError> {
      if (!config.enabled || !config.searchEnabled) {
        return webToolError("web_tools_disabled", "web_search отключён в конфигурации");
      }
      const query = input.query.trim();
      if (!query) return webToolError("query_required", "Пустой поисковый запрос");
      const count = clampCount(input.count);
      const freshness = normalizeFreshness(input.freshness);
      const key = `${config.searchProvider}|${query.toLowerCase()}|${count}|${freshness}`;
      const cached = cache.get(key);
      if (cached && cached.expiresAt > now()) {
        return { ...cached.result, cached: true };
      }
      const chain = providerChain();
      if (chain.length === 0) return webToolError("web_search_not_configured", "Не настроен провайдер поиска");
      let lastError = "web_search_failed";
      for (const provider of chain) {
        const started = now();
        try {
          const hits = await provider.search({ query, count, freshness });
          const result: WebSearchResult = {
            ok: true,
            provider: provider.id,
            query,
            count: hits.length,
            results: hits.slice(0, count),
            cached: false,
            tookMs: Math.max(0, now() - started),
            untrusted: true,
          };
          if (cache.size >= MAX_CACHE_ENTRIES) {
            const oldest = cache.keys().next().value;
            if (oldest) cache.delete(oldest);
          }
          if (config.cacheTtlSeconds > 0) {
            cache.set(key, { result, expiresAt: now() + config.cacheTtlSeconds * 1000 });
          }
          return result;
        } catch (error) {
          lastError = error instanceof Error ? error.message : "web_search_failed";
        }
      }
      return webToolError("web_search_failed", "Все провайдеры поиска недоступны", {
        retryable: true,
        hint:
          chain.length === 1 && chain[0]?.id === "duckduckgo"
            ? `${lastError}. DuckDuckGo не вернул результаты; настройте GRIHA_WEB_SEARCH_BRAVE_KEY, GRIHA_WEB_SEARCH_TAVILY_KEY или GRIHA_WEB_SEARCH_SEARXNG_URL.`
            : lastError,
      });
    },
  };
}
