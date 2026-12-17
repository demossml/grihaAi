export const DEFAULT_COFFEE_BASE_URL = "https://app.67coffee.ru/api/agent/v1";

export interface CoffeeTimesheetConfig {
  token: string;
  baseUrl: string;
  storeUuids: string[];
  timeoutMs: number;
}

/**
 * Runtime configuration for the 6.7 Coffee agent API.
 * Secrets stay in the process environment; nothing is persisted to the repo.
 */
export function getCoffeeTimesheetConfig(env: NodeJS.ProcessEnv = process.env): CoffeeTimesheetConfig {
  const rawStores =
    env.GRIHA_COFFEE_STORE_UUIDS?.trim() ||
    env.GRIHA_COFFEE_STORE_UUID?.trim() ||
    env.SIXTY7_COFFEE_STORE_UUIDS?.trim() ||
    env.SIXTY7_COFFEE_STORE_UUID?.trim() ||
    "";
  const storeUuids = rawStores
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  const timeout = Number(env.GRIHA_COFFEE_TIMEOUT_MS ?? 20_000);
  return {
    token: (env.GRIHA_COFFEE_TOKEN ?? env.SIXTY7_COFFEE_TOKEN ?? "").trim(),
    baseUrl: (
      env.GRIHA_COFFEE_BASE_URL ??
      env.SIXTY7_COFFEE_BASE_URL ??
      DEFAULT_COFFEE_BASE_URL
    ).replace(/\/+$/, ""),
    storeUuids: [...new Set(storeUuids)],
    timeoutMs: Number.isFinite(timeout) && timeout > 0 ? timeout : 20_000,
  };
}

export function isCoffeeTimesheetConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return getCoffeeTimesheetConfig(env).token.length > 0;
}
