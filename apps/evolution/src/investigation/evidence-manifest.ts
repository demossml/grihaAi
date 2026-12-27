import { DataSanitizer } from "../security/dataSanitizer.js";

export interface EvidencePackItem {
  label: string;
  sourceEventIds: string[];
  text: string;
  truncated: boolean;
  bytes: number;
}

export interface EvidenceManifest {
  items_count: number;
  source_event_ids: string[];
  truncated: boolean;
  bytes: number;
  missing_scope_reason: string | null;
}

export interface EvidencePack {
  text: string;
  manifest: EvidenceManifest;
  sufficient: boolean;
  reason: string | null;
}

export class EvidencePackBuilder {
  private readonly sanitizer: DataSanitizer;
  private readonly maxTotalChars: number;
  private readonly maxItemChars: number;
  private readonly items: EvidencePackItem[] = [];
  private missingReason: string | null = null;

  constructor(opts: { maxTotalChars?: number; maxItemChars?: number; sanitizer?: DataSanitizer } = {}) {
    this.maxTotalChars = Math.max(1024, opts.maxTotalChars ?? 24_000);
    this.maxItemChars = Math.max(256, opts.maxItemChars ?? 12_000);
    this.sanitizer = opts.sanitizer ?? new DataSanitizer({ maxValueChars: this.maxItemChars });
  }

  add(label: string, value: unknown, sourceEventIds: string[] = []): this {
    if (value == null) return this;
    if (Array.isArray(value) && value.length === 0) return this;
    const serialized = this.sanitizer.serializeValue(label, value, this.maxItemChars);
    this.items.push({
      label,
      sourceEventIds: [...new Set(sourceEventIds.filter((id) => typeof id === "string" && id.length > 0))],
      text: serialized.text,
      truncated: serialized.truncated,
      bytes: serialized.bytes,
    });
    return this;
  }

  markMissingScope(reason: string): this {
    this.missingReason = reason;
    return this;
  }

  build(): EvidencePack {
    const parts: string[] = [];
    let bytes = 0;
    let truncated = false;
    let remaining = this.maxTotalChars;
    for (const item of this.items) {
      if (remaining <= 0) {
        truncated = true;
        break;
      }
      const sourceHeader = item.sourceEventIds.length > 0 ? `[source_event_ids: ${item.sourceEventIds.join(", ")}]\n` : "";
      const wrapped = this.sanitizer.wrapUntrusted(item.label, `${sourceHeader}${item.text}`);
      const part = wrapped.length > remaining ? `${wrapped.slice(0, remaining)}\n...[global evidence truncated]` : wrapped;
      if (part.length < wrapped.length) truncated = true;
      parts.push(part);
      bytes += Buffer.byteLength(part, "utf8");
      remaining -= part.length;
    }
    const sourceIds = [...new Set(this.items.flatMap((item) => item.sourceEventIds))];
    const manifest: EvidenceManifest = {
      items_count: this.items.length,
      source_event_ids: sourceIds,
      truncated: truncated || this.items.some((item) => item.truncated),
      bytes,
      missing_scope_reason: this.missingReason,
    };
    const text = parts.join("\n");
    const sufficient = manifest.items_count > 0 && text.trim().length > 0 && !manifest.missing_scope_reason;
    return {
      text,
      manifest,
      sufficient,
      reason: manifest.missing_scope_reason ?? (sufficient ? null : "empty_evidence_pack"),
    };
  }
}

/** Validate a previously serialized evidence manifest before an LLM call. */
export function validateEvidenceManifest(manifest: unknown): { ok: boolean; reason?: string } {
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    return { ok: false, reason: "invalid_evidence_manifest" };
  }
  const m = manifest as Partial<EvidenceManifest>;
  if (!Number.isFinite(m.items_count) || Number(m.items_count) <= 0) {
    return { ok: false, reason: "empty_evidence_manifest" };
  }
  if (m.missing_scope_reason) {
    return { ok: false, reason: String(m.missing_scope_reason) };
  }
  if (!Array.isArray(m.source_event_ids) || m.source_event_ids.length === 0) {
    return { ok: false, reason: "missing_source_event_ids" };
  }
  return { ok: true };
}
