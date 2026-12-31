/**
 * Platform 2027, волна 1: общий HTTP-пул (Undici Agent) для исходящих вызовов провайдеров.
 * Настраивается env: GRIHA_HTTP_POOL_CONNECTIONS, GRIHA_HTTP_POOL_TIMEOUT_MS.
 */

export interface ProviderHttpOptions {
  readonly connections: number;
  readonly keepAliveTimeoutMs: number;
  readonly headersTimeoutMs: number;
  readonly bodyTimeoutMs?: number;
}

export type ProviderFetch = (
  input: string | URL,
  init?: RequestInit & { signal?: AbortSignal },
) => Promise<Response>;

export function providerHttpOptionsFromEnv(env: NodeJS.ProcessEnv = process.env): ProviderHttpOptions {
  const int = (name: string, fallback: number): number => {
    const parsed = Number(env[name]);
    return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
  };
  return {
    connections: int("GRIHA_HTTP_POOL_CONNECTIONS", 8),
    keepAliveTimeoutMs: int("GRIHA_HTTP_POOL_TIMEOUT_MS", 30_000),
    headersTimeoutMs: int("GRIHA_HTTP_POOL_HEADERS_TIMEOUT_MS", 30_000),
  };
}

interface DispatcherLike {
  close?: () => Promise<void>;
}

let installed: { dispatcher: DispatcherLike; options: ProviderHttpOptions } | null = null;

/**
 * Устанавливает глобальный Undici-диспетчер один раз.
 * Возвращает true, если пул активен; false — если undici недоступен (фолбэк на fetch).
 */
export async function installGlobalHttpPool(options: ProviderHttpOptions = providerHttpOptionsFromEnv()): Promise<boolean> {
  if (installed) return true;
  try {
    const undici = (await import("undici")) as unknown as {
      Agent: new (opts: Record<string, unknown>) => DispatcherLike;
      setGlobalDispatcher: (dispatcher: DispatcherLike) => void;
    };
    const dispatcher = new undici.Agent({
      connections: options.connections,
      keepAliveTimeout: options.keepAliveTimeoutMs,
      headersTimeout: options.headersTimeoutMs,
      ...(options.bodyTimeoutMs ? { bodyTimeout: options.bodyTimeoutMs } : {}),
    });
    undici.setGlobalDispatcher(dispatcher);
    installed = { dispatcher, options };
    return true;
  } catch {
    installed = null;
    return false;
  }
}

export function isGlobalHttpPoolInstalled(): boolean {
  return installed !== null;
}

export function createProviderFetch(fetchImpl: ProviderFetch = (input, init) => fetch(input, init)): ProviderFetch {
  return (input, init) => fetchImpl(input, init);
}

/** Только для тестов. */
export function resetGlobalHttpPoolForTests(): void {
  installed = null;
}
