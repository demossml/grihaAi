/**
 * P0-1: single sanitizer applied to every incoming event BEFORE it hits the bus
 * (and therefore before storage, LLM context and reports).
 *
 * - redacts secrets in every string field and recursively in metadata;
 * - enforces per-field and total size limits (oversized strings are truncated,
 *   events over the hard limit are rejected by the validator/collector).
 */
import { SecretFilter } from "./secretFilter.js";

export interface SanitizeLimits {
  maxFieldLength: number;
  maxEventBytes: number;
  maxMetadataKeys: number;
}

export const DEFAULT_LIMITS: SanitizeLimits = {
  maxFieldLength: 16_384,
  maxEventBytes: 262_144,
  maxMetadataKeys: 100,
};

const STRING_FIELDS = [
  "message_text",
  "error_message",
  "stack_trace",
  "operation",
  "module",
  "tool_name",
  "note",
];

export interface SanitizeResult {
  event: Record<string, unknown>;
  truncated: boolean;
  redacted: boolean;
  bytes: number;
}

export class EventSanitizer {
  private readonly secrets = new SecretFilter();

  constructor(private readonly limits: SanitizeLimits = DEFAULT_LIMITS) {}

  private clean(v: unknown): unknown {
    if (typeof v === "string") return this.secrets.redactText(v);
    if (Array.isArray(v)) return v.map((i) => this.clean(i));
    if (v && typeof v === "object") return this.secrets.redactDict(v as Record<string, unknown>);
    return v;
  }

  sanitize(raw: Record<string, unknown>): SanitizeResult {
    const out: Record<string, unknown> = { ...raw };
    let truncated = false;
    let redacted = false;

    const original = JSON.stringify(raw);

    for (const field of STRING_FIELDS) {
      const v = out[field];
      if (typeof v !== "string") continue;
      let next = this.secrets.redactText(v);
      if (next.length > this.limits.maxFieldLength) {
        next = next.slice(0, this.limits.maxFieldLength) + "…[truncated]";
        truncated = true;
      }
      out[field] = next;
    }

    if (out.metadata && typeof out.metadata === "object" && !Array.isArray(out.metadata)) {
      const meta = this.secrets.redactDict(out.metadata as Record<string, unknown>);
      const keys = Object.keys(meta);
      if (keys.length > this.limits.maxMetadataKeys) {
        for (const k of keys.slice(this.limits.maxMetadataKeys)) delete meta[k];
        truncated = true;
      }
      out.metadata = meta;
    }

    for (const [k, v] of Object.entries(out)) {
      if (STRING_FIELDS.includes(k)) continue;
      if (k === "metadata") continue;
      out[k] = this.clean(v);
    }

    if (out.redacted !== true) out.redacted = false;
    if (out.truncated === true || truncated) out.truncated = true;

    const after = JSON.stringify(out);
    redacted = original !== after && !truncated;

    return { event: out, truncated, redacted, bytes: Buffer.byteLength(after, "utf8") };
  }

  fitsLimit(event: Record<string, unknown>): boolean {
    return Buffer.byteLength(JSON.stringify(event), "utf8") <= this.limits.maxEventBytes;
  }
}
