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
  { id: "chat-message", methods: ["POST"], pattern: /^\/chat\/[^/]+\/messages$/, limit: 30, windowMs: MINUTE },
  { id: "chat-steer", methods: ["POST"], pattern: /^\/chat\/turns\/[^/]+\/steer$/, limit: 20, windowMs: MINUTE },
  { id: "chat-stream", methods: ["GET"], pattern: /^\/chat\/turns\/[^/]+\/stream$/, limit: 60, windowMs: MINUTE },
  { id: "attachment-upload", methods: ["POST"], pattern: /^\/attachments$/, limit: 30, windowMs: 10 * MINUTE },
  { id: "voice-upload", methods: ["POST"], pattern: /^\/voice\/transcribe$/, limit: 10, windowMs: 10 * MINUTE },
  { id: "voice-tts", methods: ["POST"], pattern: /^\/voice\/tts$/, limit: 30, windowMs: MINUTE },
  { id: "default-app", methods: ["*"], pattern: /^.*$/, limit: 300, windowMs: MINUTE },
];

export interface RateLimiterOptions {
  rules?: RateRule[];
  now?: () => number;
}

export function createRateLimiter(options: RateLimiterOptions = {}): MiddlewareHandler {
  const rules = options.rules ?? RULES;
  const now = options.now ?? Date.now;
  const buckets = new Map<string, number[]>();
  let lastSweep = now();

  const sweep = (ts: number) => {
    if (ts - lastSweep < 60_000) return;
    lastSweep = ts;
    for (const [key, entries] of buckets) {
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
    const recent = (buckets.get(key) ?? []).filter((at) => ts - at < rule.windowMs);
    if (recent.length >= rule.limit) {
      const retryAfter = Math.max(1, Math.ceil((rule.windowMs - (ts - recent[0]!)) / 1000));
      c.header("Retry-After", String(retryAfter));
      return c.json({ ok: false, error: "rate_limited", retryAfter }, 429);
    }
    recent.push(ts);
    buckets.set(key, recent);
    // Bound memory: drop the oldest buckets if a flood of unique IPs appears.
    if (buckets.size > 10_000) {
      const oldest = [...buckets.entries()].sort((a, b) => (a[1][0] ?? 0) - (b[1][0] ?? 0)).slice(0, 1_000);
      for (const [oldKey] of oldest) buckets.delete(oldKey);
    }
    await next();
  };
}
