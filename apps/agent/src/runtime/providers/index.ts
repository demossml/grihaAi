/**
 * Provider adapters public API. GRIHA_PROVIDER_ADAPTER=1 selects the adapter
 * path in callers; OFF keeps legacy calls 1:1.
 */
export * from "./types.js";
export { PiProviderAdapter, createPiProviderAdapter, type PiProviderAdapterOptions, type PiSessionPort } from "./pi-adapter.js";
export { HttpProviderAdapter, createHttpProviderAdapter, type HttpProviderAdapterOptions } from "./http-adapter.js";
export { ProviderRegistry } from "./registry.js";
export {
  CliHarnessAdapter,
  createCliHarnessAdapter,
  type CliHarnessAdapterOptions,
  type HarnessRunFn,
  type HarnessRunInput,
  type HarnessRunResult,
} from "./harness-adapter.js";
export {
  QuotaStore,
  defaultQuotaDbPath,
  type ProviderUsageInput,
  type UsageReportRow,
} from "./quota-store.js";

export function isProviderAdapterEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.GRIHA_PROVIDER_ADAPTER;
  return raw === "1" || raw?.toLowerCase() === "true";
}
