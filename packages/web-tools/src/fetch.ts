import { HttpToolError, type HttpRequestInput, type HttpRequestResult, type HttpToolRequestOptions } from "@griha/http-client";
import type { WebToolsConfig } from "./config.js";
import { extractReadableContent, type ExtractedPage } from "./extract.js";
import {
  webToolError,
  type WebFetchInput,
  type WebFetchResult,
  type WebExtractMode,
  type WebToolError,
} from "./types.js";

interface CacheEntry {
  page: ExtractedPage;
  finalUrl: string;
  status: number;
  bytes: number;
  redirects: string[];
  tookMs: number;
  fetchedAt: string;
  expiresAt: number;
}

const MAX_CACHE_ENTRIES = 100;
const MAX_STORED_CHARS = 2_000_000;

export interface WebFetchHttpClient {
  request(input: HttpRequestInput, options?: HttpToolRequestOptions): Promise<HttpRequestResult>;
}

export interface WebFetchDeps {
  httpClient: WebFetchHttpClient;
  config: WebToolsConfig;
  now?: () => number;
}

export interface WebFetchService {
  fetch(input: WebFetchInput): Promise<WebFetchResult | WebToolError>;
  clearCache(): void;
}

export function createWebFetchService(deps: WebFetchDeps): WebFetchService {
  const now = deps.now ?? (() => Date.now());
  const cache = new Map<string, CacheEntry>();

  const cacheGet = (key: string): CacheEntry | undefined => {
    const entry = cache.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= now()) {
      cache.delete(key);
      return undefined;
    }
    return entry;
  };
  const cacheSet = (key: string, entry: CacheEntry): void => {
    if (deps.config.cacheTtlSeconds <= 0) return;
    if (cache.size >= MAX_CACHE_ENTRIES) {
      const oldest = cache.keys().next().value;
      if (oldest) cache.delete(oldest);
    }
    cache.set(key, entry);
  };

  return {
    clearCache() {
      cache.clear();
    },
    async fetch(input: WebFetchInput): Promise<WebFetchResult | WebToolError> {
      if (!deps.config.enabled || !deps.config.fetchEnabled) {
        return webToolError("web_tools_disabled", "web_fetch отключён в конфигурации");
      }
      let url: URL;
      try {
        url = new URL(input.url);
      } catch {
        return webToolError("invalid_url", "Некорректный URL");
      }
      if (url.protocol !== "http:" && url.protocol !== "https:") {
        return webToolError("invalid_url", "Поддерживаются только http/https URL");
      }
      if (url.username || url.password) {
        return webToolError("invalid_url", "Учётные данные в URL запрещены");
      }

      const extractMode: WebExtractMode = input.extractMode === "text" ? "text" : "markdown";
      const maxChars = Math.min(
        deps.config.fetchMaxChars,
        Math.max(500, Math.floor(input.maxChars ?? deps.config.fetchMaxChars)),
      );
      const offset = Math.max(0, Math.floor(input.offset ?? 0));
      const key = `${url.toString()}|${extractMode}`;
      const started = now();

      const buildResult = (entry: CacheEntry, cached: boolean): WebFetchResult => {
        const total = entry.page.text.length;
        const text = entry.page.text.slice(offset, offset + maxChars);
        const nextOffset = offset + text.length < total ? offset + text.length : undefined;
        return {
          ok: true,
          url: input.url,
          finalUrl: entry.finalUrl,
          status: entry.status,
          contentType: entry.page.contentType,
          ...(entry.page.title ? { title: entry.page.title } : {}),
          extractMode,
          extractor: entry.page.extractor,
          text,
          truncated: nextOffset !== undefined,
          totalChars: total,
          ...(nextOffset !== undefined ? { nextOffset } : {}),
          bytes: entry.bytes,
          redirects: entry.redirects,
          fetchedAt: entry.fetchedAt,
          tookMs: entry.tookMs,
          cached,
          untrusted: true,
        };
      };

      const cached = cacheGet(key);
      if (cached) return buildResult(cached, true);

      let result;
      try {
        result = await deps.httpClient.request({
          url: url.toString(),
          method: "GET",
          headers: {
            Accept: "text/html,application/xhtml+xml,application/json;q=0.9,text/plain;q=0.8,*/*;q=0.5",
            "User-Agent": "Mozilla/5.0 (compatible; GrihaBot/1.0; +https://mini.67coffee.ru)",
          },
          responseFormat: "text",
          timeoutMs: deps.config.fetchTimeoutMs,
          maxBytes: deps.config.fetchMaxBytes,
          followRedirects: true,
        });
      } catch (error) {
        if (error instanceof HttpToolError) {
          return webToolError(error.code, error.message, {
            ...(error.status !== undefined ? { status: error.status } : {}),
            retryable: error.retryable,
          });
        }
        return webToolError("web_fetch_failed", error instanceof Error ? error.message : "HTTP fetch failed");
      }

      if (result.status >= 400) {
        const status = result.status;
        if (status === 401 || status === 403) {
          return webToolError("web_auth_required", `Страница требует авторизации (HTTP ${status})`, {
            status,
            hint: "Для авторизованных API используй http_request с auth.secretRef",
          });
        }
        if (status === 404) return webToolError("web_not_found", "Страница не найдена (HTTP 404)", { status });
        return webToolError("web_http_error", `HTTP ${status}`, {
          status,
          retryable: status === 429 || status >= 500,
        });
      }

      const contentType = Object.entries(result.headers)
        .find(([keyName]) => keyName.toLowerCase() === "content-type")?.[1]
        ?.toLowerCase() ?? "";
      if (
        /\b(image|audio|video)\//.test(contentType) ||
        contentType.includes("application/octet-stream") ||
        contentType.includes("application/pdf") ||
        result.bodyEncoding === "base64"
      ) {
        return webToolError("web_unsupported_content_type", `Неподдерживаемый тип содержимого: ${contentType || "binary"}`, {
          status: result.status,
          hint: "Используй http_request, если нужен сырой ответ",
        });
      }

      const page = extractReadableContent({
        body: result.body,
        contentType,
        url: result.url,
        mode: extractMode,
      });
      if (page.text.length > MAX_STORED_CHARS) page.text = page.text.slice(0, MAX_STORED_CHARS);

      const entry: CacheEntry = {
        page,
        finalUrl: result.url,
        status: result.status,
        bytes: result.bytes,
        redirects: result.redirects,
        tookMs: Math.max(0, now() - started),
        fetchedAt: new Date(now()).toISOString(),
        expiresAt: now() + deps.config.cacheTtlSeconds * 1000,
      };
      cacheSet(key, entry);
      return buildResult(entry, false);
    },
  };
}
