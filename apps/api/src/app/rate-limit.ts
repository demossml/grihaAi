import type { MiddlewareHandler } from "hono";
import { normalizeAppPath } from "./auth/permissions.js";

interface RateRule {
  id: string;
  methods: string[];
  pattern: RegExp;
  limit: number;
  windowMs: number;
}

const MINUTE = 60_000;

/**
 * R-29: client IP resolution.
 * X-Forwarded-For / X-Real-IP are only trusted for the configured number of proxy
 * hops (GRIHA_TRUSTED_PROXY_HOPS, default 0 = direct connection); otherwise the
 * socket address is used. Spoofed headers therefore cannot bypass rate limits.
 */
export function trustedProxyHops(env: NodeJS.ProcessEnv = process.env): number {
  const raw = Number(env.GRIHA_TRUSTED_PROXY_HOPS ?? "0");
  return Number.isFinite(raw) && raw > 0 ? Math.min(10, Math.floor(raw)) : 0;
}

export function resolveClientIp(
  headers: { get: (name: string) => string | undefined },
  remoteAddress: string | undefined,
  hops: number = trustedProxyHops(),
): string {
  if (hops > 0) {
    const xff = (headers.get("x-forwarded-for") ?? "").split(",").map((part) => part.trim()).filter(Boolean);
    if (xff.length > 0) {
      // Right-most N-1 entries are added by our own proxies; the first untrusted hop is the client.
      return xff[Math.max(0, xff.length - hops)] ?? xff[xff.length - 1]!;
    }
    const real = headers.get("x-real-ip")?.trim();
    if (real) return real;
  }
  return remoteAddress?.trim() || "local";
}

/** Rate rules for the legacy control API under /api/auth (R-29). */
export const AUTH_RATE_RULES: RateRule[] = [
  { id: "auth-control-claim", methods: ["POST"], pattern: /^\/api\/auth\/(pairing\/claim|oauth\/token)$/, limit: 10, windowMs: 5 * MINUTE },
  { id: "auth-control-default", methods: ["*"], pattern: /^.*$/, limit: 60, windowMs: MINUTE },
];

const RULES: RateRule[] = [
  { id: "auth-invite-claim", methods: ["POST"], pattern: /^\/auth\/invite\/claim$/, limit: 10, windowMs: 10 * MINUTE },
  { id: "auth-dev", methods: ["POST"], pattern: /^\/auth\/(pair\/request|dev-login|claims)$/, limit: 20, windowMs: 5 * MINUTE },
  { id: "auth-pair-claim", methods: ["POST"], pattern: /^\/auth\/pair\/claim$/, limit: 10, windowMs: 5 * MINUTE },
  { id: "auth-reentry-claim", methods: ["POST"], pattern: /^\/auth\/reentry\/claim$/, limit: 10, windowMs: 10 * MINUTE },
  { id: "chat-message", methods: ["POST"], pattern: /^\/chat\/[^/]+\/messages$/, limit: 30, windowMs: MINUTE },
  { id: "chat-steer", methods: ["POST"], pattern: /^\/chat\/turns\/[^/]+\/steer$/, limit: 20, windowMs: MINUTE },
  { id: "chat-stream", methods: ["GET"], pattern: /^\/chat\/turns\/[^/]+\/stream$/, limit: 60, windowMs: MINUTE },
  { id: "attachment-upload", methods: ["POST"], pattern: /^\/attachments$/, limit: 30, windowMs: 10 * MINUTE },
  { id: "voice-upload", methods: ["POST"], pattern: /^\/voice\/transcribe$/, limit: 10, windowMs: 10 * MINUTE },
  { id: "voice-tts", methods: ["POST"], pattern: /^\/voice\/tts$/, limit: 30, windowMs: MINUTE },
  // EVR-10: сервисный ingest usage — отдельный лимит, путь нормализован (normalizeAppPath).
  { id: "usage-ingest", methods: ["POST"], pattern: /^\/usage\/record$/, limit: 600, windowMs: MINUTE },
  { id: "default-app", methods: ["*"], pattern: /^.*$/, limit: 300, windowMs: MINUTE },
];

/**
 * R-44: pluggable rate-limit counter store. The default is in-process memory
 * (single-node); a Redis implementation can be injected without touching routes
 * (same interface: read/write timestamps per key).
 */
export interface RateLimitStore {
  get(key: string): number[];
  set(key: string, timestamps: number[]): void;
  keys(): Iterable<string>;
  delete(key: string): void;
  get size(): number;
}

export class MemoryRateLimitStore implements RateLimitStore {
  private readonly buckets = new Map<string, number[]>();
  get(key: string): number[] {
    return this.buckets.get(key) ?? [];
  }
  set(key: string, timestamps: number[]): void {
    this.buckets.set(key, timestamps);
  }
  keys(): Iterable<string> {
    return this.buckets.keys();
  }
  delete(key: string): void {
    this.buckets.delete(key);
  }
  get size(): number {
    return this.buckets.size;
  }
}

export interface RateLimiterOptions {
  rules?: RateRule[];
  now?: () => number;
  /** Default: MemoryRateLimitStore (single process). Injection point for a Redis store. */
  store?: RateLimitStore;
}

function configuredLimit(raw: string | undefined, fallback: number): number {
  const parsed = Number(raw?.trim());
  if (!raw?.trim() || !Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.max(1, Math.floor(parsed));
}

function effectiveRules(env: NodeJS.ProcessEnv = process.env): RateRule[] {
  const defaultLimit = configuredLimit(env.GRIHA_RATE_LIMIT_DEFAULT_PER_MINUTE, 300);
  const authDevLimit = configuredLimit(env.GRIHA_RATE_LIMIT_AUTH_DEV_LIMIT, 20);
  return RULES.map((rule) => {
    if (rule.id === "default-app") return { ...rule, limit: defaultLimit };
    if (rule.id === "auth-dev") return { ...rule, limit: authDevLimit };
    return rule;
  });
}

export function createRateLimiter(options: RateLimiterOptions = {}): MiddlewareHandler {
  const rules = options.rules ?? effectiveRules();
  const now = options.now ?? Date.now;
  const buckets: RateLimitStore = options.store ?? new MemoryRateLimitStore();
  let lastSweep = now();

  const sweep = (ts: number) => {
    if (ts - lastSweep < 60_000) return;
    lastSweep = ts;
    for (const key of buckets.keys()) {
      const entries = buckets.get(key);
      if (!entries.length || ts - entries[entries.length - 1]! > 10 * MINUTE) buckets.delete(key);
    }
  };

  return async (c, next) => {
    const method = c.req.method;
    const path = normalizeAppPath(c.req.path);
    if (path === "/meta") {
      await next();
      return;
    }
    const rule = rules.find((item) => (item.methods.includes("*") || item.methods.includes(method)) && item.pattern.test(path));
    if (!rule) {
      await next();
      return;
    }
    if (rule.id === "default-app" && rules.some((item) => item.id !== "default-app" && (item.methods.includes("*") || item.methods.includes(method)) && item.pattern.test(path))) {
      await next();
      return;
    }
    const ts = now();
    sweep(ts);
    const env = (c as { env?: { incoming?: { socket?: { remoteAddress?: string } } } }).env;
    const ip = resolveClientIp({ get: (name: string) => c.req.header(name) }, env?.incoming?.socket?.remoteAddress);
    const key = `${rule.id}:${ip}`;
    const recent = buckets.get(key).filter((at) => ts - at < rule.windowMs);
    if (recent.length >= rule.limit) {
      const retryAfter = Math.max(1, Math.ceil((rule.windowMs - (ts - recent[0]!)) / 1000));
      c.header("Retry-After", String(retryAfter));
      return c.json({ ok: false, error: "rate_limited", retryAfter }, 429);
    }
    recent.push(ts);
    buckets.set(key, recent);
    // Bound memory: drop the oldest buckets if a flood of unique IPs appears.
    if (buckets.size > 10_000) {
      const entries = [...buckets.keys()].map((entryKey) => [entryKey, buckets.get(entryKey)] as const);
      const oldest = entries.sort((a, b) => (a[1][0] ?? 0) - (b[1][0] ?? 0)).slice(0, 1_000);
      for (const [oldKey] of oldest) buckets.delete(oldKey);
    }
    await next();
  };
}
