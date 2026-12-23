export type WebSearchProviderId = "auto" | "brave" | "tavily" | "searxng" | "duckduckgo";

export interface WebToolsConfig {
  enabled: boolean;
  fetchEnabled: boolean;
  searchEnabled: boolean;
  fetchMaxChars: number;
  fetchMaxBytes: number;
  fetchTimeoutMs: number;
  cacheTtlSeconds: number;
  searchProvider: WebSearchProviderId;
  braveApiKey?: string;
  tavilyApiKey?: string;
  searxngUrl?: string;
}

function numberFromEnv(env: NodeJS.ProcessEnv, key: string, fallback: number, min: number, max: number): number {
  const raw = Number(env[key] ?? "");
  if (!Number.isFinite(raw)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(raw)));
}

export function loadWebToolsConfig(env: NodeJS.ProcessEnv = process.env): WebToolsConfig {
  const providerRaw = (env.GRIHA_WEB_SEARCH_PROVIDER ?? "auto").trim().toLowerCase();
  const searchProvider: WebSearchProviderId =
    providerRaw === "brave" || providerRaw === "tavily" || providerRaw === "searxng" || providerRaw === "duckduckgo"
      ? providerRaw
      : "auto";
  return {
    enabled: env.GRIHA_WEB_TOOLS_ENABLED !== "0",
    fetchEnabled: env.GRIHA_WEB_FETCH_ENABLED !== "0",
    searchEnabled: env.GRIHA_WEB_SEARCH_ENABLED !== "0",
    fetchMaxChars: numberFromEnv(env, "GRIHA_WEB_FETCH_MAX_CHARS", 12_000, 500, 30_000),
    fetchMaxBytes: numberFromEnv(env, "GRIHA_WEB_FETCH_MAX_BYTES", 750_000, 32_000, 10_000_000),
    fetchTimeoutMs: numberFromEnv(env, "GRIHA_WEB_FETCH_TIMEOUT_MS", 30_000, 1_000, 120_000),
    cacheTtlSeconds: numberFromEnv(env, "GRIHA_WEB_CACHE_TTL_SECONDS", 900, 0, 86_400),
    searchProvider,
    ...(env.GRIHA_WEB_SEARCH_BRAVE_KEY?.trim() ? { braveApiKey: env.GRIHA_WEB_SEARCH_BRAVE_KEY.trim() } : {}),
    ...(env.GRIHA_WEB_SEARCH_TAVILY_KEY?.trim() ? { tavilyApiKey: env.GRIHA_WEB_SEARCH_TAVILY_KEY.trim() } : {}),
    ...(env.GRIHA_WEB_SEARCH_SEARXNG_URL?.trim() ? { searxngUrl: env.GRIHA_WEB_SEARCH_SEARXNG_URL.trim().replace(/\/+$/, "") } : {}),
  };
}

export function defaultWebToolsConfig(overrides: Partial<WebToolsConfig> = {}): WebToolsConfig {
  return { ...loadWebToolsConfig({}), ...overrides };
}
