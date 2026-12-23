export type WebExtractMode = "markdown" | "text";
export type WebFreshness = "day" | "week" | "month" | "year" | "any";

export interface WebToolError {
  ok: false;
  error: string;
  message: string;
  status?: number;
  retryable?: boolean;
  hint?: string;
}

export interface WebFetchInput {
  url: string;
  extractMode?: WebExtractMode;
  maxChars?: number;
  offset?: number;
}

export interface WebFetchResult {
  ok: true;
  url: string;
  finalUrl: string;
  status: number;
  contentType: string;
  title?: string;
  extractMode: WebExtractMode;
  extractor: "readability" | "raw" | "json";
  text: string;
  truncated: boolean;
  totalChars: number;
  nextOffset?: number;
  bytes: number;
  redirects: string[];
  fetchedAt: string;
  tookMs: number;
  cached: boolean;
  untrusted: true;
}

export interface WebSearchInput {
  query: string;
  count?: number;
  freshness?: WebFreshness;
}

export interface WebSearchHit {
  title: string;
  url: string;
  snippet?: string;
  published?: string;
  siteName?: string;
}

export interface WebSearchResult {
  ok: true;
  provider: string;
  query: string;
  count: number;
  results: WebSearchHit[];
  cached: boolean;
  tookMs: number;
  untrusted: true;
}

export function webToolError(
  error: string,
  message: string,
  extra: { status?: number; retryable?: boolean; hint?: string } = {},
): WebToolError {
  return { ok: false, error, message, ...extra };
}
