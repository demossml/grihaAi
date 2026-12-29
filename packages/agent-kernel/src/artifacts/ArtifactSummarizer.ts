import { createHash } from "node:crypto";
import { jsonByteLength } from "../contracts/json.js";
import type { ArtifactRef, ArtifactStore } from "./ArtifactStore.js";

export interface BoundedValue {
  readonly value: unknown;
  readonly summary: string;
  readonly truncated: boolean;
  readonly bytes: number;
  readonly artifactRef?: ArtifactRef;
  readonly preview: string;
}

function previewText(text: string, maxBytes: number): string {
  const buffer = Buffer.from(text, "utf8");
  if (buffer.byteLength <= maxBytes) return text;
  const headSize = Math.max(1, Math.floor(maxBytes * 0.6));
  const tailSize = Math.max(1, maxBytes - headSize - 8);
  const head = buffer.subarray(0, headSize).toString("utf8");
  const tail = buffer.subarray(Math.max(0, buffer.byteLength - tailSize)).toString("utf8");
  return `${head}\n...\n${tail}`;
}

export function stableJson(value: unknown): string {
  return JSON.stringify(value ?? null, (_key, item) => {
    if (item && typeof item === "object" && !Array.isArray(item)) {
      const record = item as Record<string, unknown>;
      return Object.fromEntries(Object.keys(record).sort().map((key) => [key, record[key]]));
    }
    return item;
  });
}

export class ArtifactSummarizer {
  constructor(
    private readonly artifacts?: ArtifactStore,
    private readonly options: { readonly maxPreviewBytes?: number; readonly maxSummaryChars?: number } = {},
  ) {}

  async bound(input: {
    readonly tenantId: string;
    readonly ownerUserId?: string;
    readonly kind: string;
    readonly value: unknown;
    readonly maxBytes?: number;
    readonly summary?: string;
  }): Promise<BoundedValue> {
    const raw = stableJson(input.value);
    const bytes = jsonByteLength(input.value);
    const maxBytes = Math.max(128, input.maxBytes ?? 8 * 1024);
    const preview = previewText(raw, this.options.maxPreviewBytes ?? Math.min(maxBytes, 2048));
    if (bytes <= maxBytes) {
      return {
        value: input.value,
        summary: input.summary ?? preview.slice(0, this.options.maxSummaryChars ?? 500),
        truncated: false,
        bytes,
        preview,
      };
    }
    if (!this.artifacts) {
      return {
        value: preview,
        summary: input.summary ?? `Результат обрезан: ${bytes} байт (до ${maxBytes})`,
        truncated: true,
        bytes,
        preview,
      };
    }
    const ref = await this.artifacts.put({
      tenantId: input.tenantId,
      ...(input.ownerUserId ? { ownerUserId: input.ownerUserId } : {}),
      kind: input.kind,
      mime: "application/json",
      data: raw,
      summary: input.summary ?? `Артефакт ${input.kind} (${bytes} байт)`,
      maxBytes: Math.max(maxBytes, bytes),
    });
    return {
      value: {
        artifactId: ref.id,
        sha256: ref.sha256,
        sizeBytes: ref.sizeBytes,
        preview,
      },
      summary: ref.summary ?? `Артефакт ${ref.id}: ${bytes} байт`,
      truncated: true,
      bytes,
      artifactRef: ref,
      preview,
    };
  }
}

export function contentHash(value: unknown): string {
  return createHash("sha256").update(stableJson(value)).digest("hex");
}
