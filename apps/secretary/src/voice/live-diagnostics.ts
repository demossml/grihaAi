/** Browser-side live-voice diagnostic ring. Logs to console and prepares uploads. */

export type LiveDiagLevel = "debug" | "info" | "warn" | "error";

export interface LiveDiagEntry {
  seq: number;
  ts: string;
  level: LiveDiagLevel;
  event: string;
  data: Record<string, unknown>;
}

function isSecretKey(key: string): boolean {
  const normalized = key.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
  return /(?:^|_)(?:secret|token|password|authorization|cookie|credential)$/.test(normalized)
    || /(?:^|_)(?:api_key|master_key|secret_key|private_key)$/.test(normalized);
}
const SECRET_TEXT_RE = /((?:api[_-]?key|token|secret|password|authorization|cookie)\s*[:=]\s*['"]?)[^\s'"]+/gi;
const BEARER_RE = /bearer\s+[a-z0-9\-._~+/]+=*/gi;

function sanitizeString(value: string, max = 400): string {
  const cleaned = value
    .replace(BEARER_RE, "Bearer <REDACTED>")
    .replace(SECRET_TEXT_RE, "$1<REDACTED>")
    .replace(/sk-[a-zA-Z0-9_-]{8,}/g, "sk-<REDACTED>")
    .replace(/gh[pousr]_[a-zA-Z0-9_]{8,}/g, "gh_<REDACTED>");
  return cleaned.length > max ? `${cleaned.slice(0, max)}…[+${cleaned.length - max}]` : cleaned;
}

function sanitizeValue(value: unknown, depth = 0): unknown {
  if (depth > 4) return "[depth-limit]";
  if (value === null || value === undefined) return value;
  if (typeof value === "string") return sanitizeString(value);
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "bigint") return value.toString();
  if (Array.isArray(value)) return value.slice(0, 30).map((item) => sanitizeValue(item, depth + 1));
  if (value instanceof Error) {
    return { name: value.name, message: sanitizeString(value.message), ...(value.stack ? { stack: sanitizeString(value.stack, 900) } : {}) };
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, raw] of Object.entries(value as Record<string, unknown>).slice(0, 60)) {
      out[key] = isSecretKey(key) ? "<REDACTED>" : sanitizeValue(raw, depth + 1);
    }
    return out;
  }
  return String(value);
}

export class LiveDiagnostics {
  readonly clientId: string;
  private readonly entries: LiveDiagEntry[] = [];
  private readonly maxEntries: number;
  private seq = 0;

  constructor(clientId?: string, maxEntries = 300) {
    this.clientId = clientId ?? `pwa_${Math.random().toString(36).slice(2, 10)}_${Date.now().toString(36)}`;
    this.maxEntries = Math.max(50, maxEntries);
  }

  private write(level: LiveDiagLevel, event: string, data: Record<string, unknown>): void {
    const ts = new Date().toISOString();
    const entry: LiveDiagEntry = {
      seq: ++this.seq,
      ts,
      level,
      event,
      data: sanitizeValue(data) as Record<string, unknown>,
    };
    this.entries.push(entry);
    if (this.entries.length > this.maxEntries) this.entries.splice(0, this.entries.length - this.maxEntries);
    try {
      const line = `[GrihaLive] ${entry.event} ${JSON.stringify(entry.data)}`;
      if (level === "error") console.error(line);
      else if (level === "warn") console.warn(line);
      else if (level === "debug") console.debug(line);
      else console.info(line);
    } catch {
      // Console may be unavailable in restricted browser contexts.
    }
  }

  debug(event: string, data: Record<string, unknown> = {}): void { this.write("debug", event, data); }
  info(event: string, data: Record<string, unknown> = {}): void { this.write("info", event, data); }
  warn(event: string, data: Record<string, unknown> = {}): void { this.write("warn", event, data); }
  error(event: string, data: Record<string, unknown> = {}): void { this.write("error", event, data); }

  snapshot(limit = 120): LiveDiagEntry[] {
    return this.entries.slice(-Math.min(Math.max(limit, 1), this.maxEntries));
  }

  lines(limit = 80): string[] {
    return this.snapshot(limit).map((entry) => `${entry.ts} [${entry.level}] ${entry.event} ${JSON.stringify(entry.data)}`);
  }

  text(limit = 300): string {
    return this.lines(limit).join("\n");
  }

  count(): number {
    return this.entries.length;
  }

  uploadPayload(reason: string, sessionId?: string | null): Record<string, unknown> {
    return {
      clientId: this.clientId,
      ...(sessionId ? { sessionId } : {}),
      reason,
      entries: this.snapshot(120).map((entry) => ({ ts: entry.ts, level: entry.level, event: entry.event, data: entry.data })),
    };
  }
}

export { sanitizeString };
