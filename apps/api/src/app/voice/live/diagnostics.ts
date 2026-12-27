/**
 * Live-voice diagnostic log ring + structured stdout logging.
 * Designed for production troubleshooting through journalctl and /voice-live/diagnostics.
 * Never logs raw PCM or full secrets; text previews are sanitized and bounded.
 */

export type LiveDiagnosticLevel = "debug" | "info" | "warn" | "error";

export interface LiveDiagnosticEntry {
  ts: string;
  level: LiveDiagnosticLevel;
  stage: string;
  sessionId?: string;
  data: Record<string, unknown>;
}

export interface ClientDiagnosticEntry {
  ts?: string;
  level?: string;
  event?: string;
  data?: unknown;
}

function isSecretKey(key: string): boolean {
  const normalized = key.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
  return /(?:^|_)(?:secret|token|password|authorization|cookie|credential)$/.test(normalized)
    || /(?:^|_)(?:api_key|master_key|secret_key|private_key)$/.test(normalized);
}
const SECRET_TEXT_RE = /((?:api[_-]?key|token|secret|password|authorization|cookie)\s*[:=]\s*['"]?)[^\s'"]+/gi;
const BEARER_RE = /bearer\s+[a-z0-9\-._~+/]+=*/gi;

function sanitizeString(value: string, max = 600): string {
  const sanitized = value
    .replace(BEARER_RE, "Bearer <REDACTED>")
    .replace(SECRET_TEXT_RE, "$1<REDACTED>")
    .replace(/sk-[a-zA-Z0-9_-]{8,}/g, "sk-<REDACTED>")
    .replace(/gh[pousr]_[a-zA-Z0-9_]{8,}/g, "gh_<REDACTED>");
  return sanitized.length > max ? `${sanitized.slice(0, max)}…[+${sanitized.length - max}]` : sanitized;
}

function sanitizeValue(value: unknown, depth = 0): unknown {
  if (depth > 4) return "[depth-limit]";
  if (value === null || value === undefined) return value;
  if (typeof value === "string") return sanitizeString(value);
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "bigint") return value.toString();
  if (Array.isArray(value)) return value.slice(0, 50).map((item) => sanitizeValue(item, depth + 1));
  if (value instanceof Error) {
    return { name: value.name, message: sanitizeString(value.message), ...(value.stack ? { stack: sanitizeString(value.stack, 1200) } : {}) };
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, raw] of Object.entries(value as Record<string, unknown>).slice(0, 80)) {
      out[key] = isSecretKey(key) ? "<REDACTED>" : sanitizeValue(raw, depth + 1);
    }
    return out;
  }
  return String(value);
}

export class LiveDiagnostics {
  private readonly entries: LiveDiagnosticEntry[] = [];
  private readonly maxEntries: number;
  private readonly stdoutEnabled: boolean;
  private readonly minLevel: LiveDiagnosticLevel;
  private readonly levelOrder: Record<LiveDiagnosticLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 };

  constructor(opts: { maxEntries?: number; stdout?: boolean; minLevel?: LiveDiagnosticLevel } = {}) {
    this.maxEntries = Math.max(50, opts.maxEntries ?? 800);
    const envLevel = (process.env.GRIHA_LIVE_DIAG_LEVEL ?? "info").toLowerCase();
    this.minLevel = opts.minLevel ?? (envLevel === "debug" || envLevel === "warn" || envLevel === "error" ? envLevel : "info");
    this.stdoutEnabled = opts.stdout ?? process.env.GRIHA_LIVE_DIAGNOSTICS !== "0";
  }

  record(stage: string, data: Record<string, unknown> = {}, level: LiveDiagnosticLevel = "info", sessionId?: string): void {
    if (this.levelOrder[level] < this.levelOrder[this.minLevel] && level !== "error") return;
    const entry: LiveDiagnosticEntry = {
      ts: new Date().toISOString(),
      level,
      stage,
      ...(sessionId ? { sessionId } : {}),
      data: sanitizeValue(data) as Record<string, unknown>,
    };
    this.entries.push(entry);
    if (this.entries.length > this.maxEntries) this.entries.splice(0, this.entries.length - this.maxEntries);
    if (this.stdoutEnabled) {
      try {
        process.stdout.write(`${JSON.stringify({ tag: "griha-live", ...entry })}\n`);
      } catch {
        // Logging must never break a live voice session.
      }
    }
  }

  debug(stage: string, data?: Record<string, unknown>, sessionId?: string): void {
    this.record(stage, data, "debug", sessionId);
  }

  info(stage: string, data?: Record<string, unknown>, sessionId?: string): void {
    this.record(stage, data, "info", sessionId);
  }

  warn(stage: string, data?: Record<string, unknown>, sessionId?: string): void {
    this.record(stage, data, "warn", sessionId);
  }

  error(stage: string, data?: Record<string, unknown>, sessionId?: string): void {
    this.record(stage, data, "error", sessionId);
  }

  recordClient(reason: string, clientId: string | undefined, entries: ClientDiagnosticEntry[]): number {
    let count = 0;
    for (const raw of entries.slice(0, 120)) {
      const levelRaw = typeof raw.level === "string" ? raw.level : "info";
      const level: LiveDiagnosticLevel = levelRaw === "error" || levelRaw === "warn" || levelRaw === "debug" ? levelRaw : "info";
      const event = typeof raw.event === "string" ? raw.event : "client-event";
      this.record(`client.${event}`, {
        clientId: clientId ?? "unknown",
        reason,
        ...(raw.ts ? { clientTs: raw.ts } : {}),
        ...(raw.data && typeof raw.data === "object" && !Array.isArray(raw.data) ? raw.data as Record<string, unknown> : { value: raw.data }),
      }, level);
      count += 1;
    }
    return count;
  }

  textPreview(value: string, max = 180): string {
    return sanitizeString(value, max);
  }

  snapshot(limit = 200, sessionId?: string): LiveDiagnosticEntry[] {
    const bounded = Math.min(Math.max(1, limit), this.maxEntries);
    const filtered = sessionId ? this.entries.filter((entry) => entry.sessionId === sessionId) : this.entries;
    return filtered.slice(-bounded);
  }

  count(): number {
    return this.entries.length;
  }
}

export { sanitizeString, sanitizeValue };
