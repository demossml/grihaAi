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
const RULES: RateRule[] = [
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
    const forwarded = c.req.header("x-forwarded-for")?.split(",")[0]?.trim();
    const ip = forwarded || c.req.header("x-real-ip")?.trim() || "local";
    const key = `${rule.id}:${ip}`;
    const recent = (buckets.get(key) ?? []).filter((at) => ts - at < rule.windowMs);
    if (recent.length >= rule.limit) {
      const retryAfter = Math.max(1, Math.ceil((rule.windowMs - (ts - recent[0]!)) / 1000));
      c.header("Retry-After", String(retryAfter));
      return c.json({ ok: false, error: "rate_limited", retryAfter }, 429);
    }
    recent.push(ts);
    buckets.set(key, recent);
    await next();
  };
}
