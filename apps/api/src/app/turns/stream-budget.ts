/**
 * SSE/live-stream byte accounting.
 * Byte estimation adapted from T3 Code LiveStreamBudget.ts
 * (MIT, Copyright (c) 2026 T3 Tools Inc.); no Effect dependency.
 */
export const MAX_STREAM_EVENTS = 5_000;
export const MAX_STREAM_BYTES = 4 * 1024 * 1024;

export function jsonStringBytes(value: string): number {
  if (value.length <= 64) {
    let bytes = 2;
    for (let i = 0; i < value.length; i += 1) {
      const code = value.charCodeAt(i);
      if (code >= 0x20 && code <= 0x7f) {
        bytes += code === 0x22 || code === 0x5c ? 2 : 1;
      } else if (code < 0x20) {
        bytes += code === 0x0a || code === 0x0d || code === 0x09 || code === 0x0b || code === 0x0c ? 2 : 6;
      } else if (code < 0x800) {
        bytes += 2;
      } else if (code >= 0xd800 && code <= 0xdfff) {
        if (code <= 0xdbff && i + 1 < value.length) {
          const next = value.charCodeAt(i + 1);
          if (next >= 0xdc00 && next <= 0xdfff) {
            bytes += 4;
            i += 1;
            continue;
          }
        }
        bytes += 6;
      } else {
        bytes += 3;
      }
    }
    return bytes;
  }
  return Buffer.byteLength(JSON.stringify(value));
}

export function estimateJsonBytes(value: unknown, depth = 0): number {
  switch (typeof value) {
    case "string":
      return jsonStringBytes(value);
    case "number":
      return Number.isFinite(value) ? String(value).length : 4;
    case "boolean":
      return value ? 4 : 5;
    case "object": {
      if (value === null) return 4;
      if (depth > 32) return 0;
      if (Array.isArray(value)) {
        let total = 2;
        for (let index = 0; index < value.length; index += 1) {
          if (index > 0) total += 1;
          total += estimateJsonBytes(value[index], depth + 1);
        }
        return total;
      }
      let total = 2;
      let first = true;
      const record = value as Record<string, unknown>;
      for (const key in record) {
        if (!Object.hasOwn(record, key)) continue;
        const entry = record[key];
        if (entry === undefined || typeof entry === "function" || typeof entry === "symbol") continue;
        if (!first) total += 1;
        first = false;
        total += jsonStringBytes(key) + 1 + estimateJsonBytes(entry, depth + 1);
      }
      return total;
    }
    default:
      return 0;
  }
}

export interface StreamBudget {
  events: number;
  bytes: number;
  maxEvents: number;
  maxBytes: number;
}

export function createStreamBudget(limits: { maxEvents?: number; maxBytes?: number } = {}): StreamBudget {
  return {
    events: 0,
    bytes: 0,
    maxEvents: limits.maxEvents ?? MAX_STREAM_EVENTS,
    maxBytes: limits.maxBytes ?? MAX_STREAM_BYTES,
  };
}

export function addStreamPayload(budget: StreamBudget, payload: unknown): boolean {
  const bytes = estimateJsonBytes(payload) + 64;
  if (budget.events + 1 > budget.maxEvents || budget.bytes + bytes > budget.maxBytes) {
    return false;
  }
  budget.events += 1;
  budget.bytes += bytes;
  return true;
}
