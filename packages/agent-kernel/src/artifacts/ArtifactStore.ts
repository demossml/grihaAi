import { createHash, randomUUID } from "node:crypto";
import { jsonByteLength } from "../contracts/json.js";

export interface ArtifactRef {
  readonly id: string;
  readonly tenantId: string;
  /** Владелец артефакта: пользователь, чей прогон/браузер его создал. */
  readonly ownerUserId?: string;
  readonly kind: string;
  readonly mime: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly summary?: string;
  readonly createdAt: string;
  readonly expiresAt?: string;
}

export interface ArtifactRecord extends ArtifactRef {
  readonly content: Buffer;
  readonly metadata?: Record<string, unknown>;
}

export interface ArtifactPersistence {
  save(record: ArtifactRecord): void | Promise<void>;
  get(id: string): ArtifactRecord | null | Promise<ArtifactRecord | null>;
  list(tenantId: string, limit?: number): ArtifactRecord[] | Promise<ArtifactRecord[]>;
  delete(id: string): void | Promise<void>;
}

export interface ArtifactStoreOptions {
  readonly persistence?: ArtifactPersistence;
  readonly now?: () => Date;
  readonly defaultMaxBytes?: number;
  readonly defaultTtlMs?: number;
  readonly maxArtifactsPerTenant?: number;
}

function toBuffer(data: string | Uint8Array | Buffer | unknown): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (data instanceof Uint8Array) return Buffer.from(data);
  if (typeof data === "string") return Buffer.from(data, "utf8");
  return Buffer.from(JSON.stringify(data ?? null), "utf8");
}

function refOf(record: ArtifactRecord): ArtifactRef {
  const { content: _content, metadata: _metadata, ...ref } = record;
  return ref;
}

export class ArtifactStore {
  private readonly records = new Map<string, ArtifactRecord>();
  private readonly now: () => Date;

  constructor(private readonly options: ArtifactStoreOptions = {}) {
    this.now = options.now ?? (() => new Date());
  }

  async put(input: {
    readonly tenantId: string;
    readonly ownerUserId?: string;
    readonly kind: string;
    readonly mime?: string;
    readonly data: string | Uint8Array | Buffer | unknown;
    readonly summary?: string;
    readonly metadata?: Record<string, unknown>;
    readonly maxBytes?: number;
    readonly ttlMs?: number;
    readonly id?: string;
  }): Promise<ArtifactRef> {
    const content = toBuffer(input.data);
    const maxBytes = Math.max(1, input.maxBytes ?? this.options.defaultMaxBytes ?? 256 * 1024);
    if (content.byteLength > maxBytes) {
      throw new ArtifactTooLargeError(content.byteLength, maxBytes);
    }
    await this.prune(input.tenantId);
    const createdAt = this.now();
    const ttlMs = input.ttlMs ?? this.options.defaultTtlMs ?? 7 * 24 * 60 * 60 * 1000;
    const record: ArtifactRecord = {
      id: input.id ?? `art_${randomUUID()}`,
      tenantId: input.tenantId,
      ...(input.ownerUserId ? { ownerUserId: input.ownerUserId } : {}),
      kind: input.kind,
      mime: input.mime ?? "application/json",
      sizeBytes: content.byteLength,
      sha256: createHash("sha256").update(content).digest("hex"),
      ...(input.summary ? { summary: input.summary } : {}),
      createdAt: createdAt.toISOString(),
      expiresAt: ttlMs > 0 ? new Date(createdAt.getTime() + ttlMs).toISOString() : undefined,
      content,
      ...(input.metadata ? { metadata: input.metadata } : {}),
    };
    this.records.set(record.id, record);
    await this.options.persistence?.save(record);
    return refOf(record);
  }

  async get(id: string, tenantId?: string): Promise<ArtifactRecord | null> {
    let record = this.records.get(id) ?? (await this.options.persistence?.get(id)) ?? null;
    if (!record) return null;
    if (record.expiresAt && Date.parse(record.expiresAt) <= this.now().getTime()) {
      this.records.delete(id);
      await this.options.persistence?.delete(id);
      return null;
    }
    if (tenantId && record.tenantId !== tenantId) return null;
    if (!this.records.has(id)) this.records.set(id, record);
    return record;
  }

  async ref(id: string, tenantId?: string): Promise<ArtifactRef | null> {
    const record = await this.get(id, tenantId);
    return record ? refOf(record) : null;
  }

  async list(tenantId: string, limit = 50): Promise<readonly ArtifactRef[]> {
    const local = [...this.records.values()].filter((record) => record.tenantId === tenantId);
    const persisted = (await this.options.persistence?.list(tenantId, limit)) ?? [];
    const byId = new Map<string, ArtifactRecord>();
    for (const record of [...persisted, ...local]) {
      if (this.records.has(record.id)) byId.set(record.id, this.records.get(record.id)!);
      else byId.set(record.id, record);
    }
    return [...byId.values()]
      .filter((record) => !record.expiresAt || Date.parse(record.expiresAt) > this.now().getTime())
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, Math.max(1, Math.min(500, limit)))
      .map(refOf);
  }

  async delete(id: string, tenantId?: string): Promise<boolean> {
    const record = await this.get(id);
    if (!record) return false;
    if (tenantId && record.tenantId !== tenantId) return false;
    this.records.delete(id);
    await this.options.persistence?.delete(id);
    return true;
  }

  async prune(tenantId: string): Promise<void> {
    const max = this.options.maxArtifactsPerTenant ?? 500;
    const now = this.now().getTime();
    const all = [...this.records.values()].filter((record) => record.tenantId === tenantId);
    for (const record of all) {
      if (record.expiresAt && Date.parse(record.expiresAt) <= now) {
        this.records.delete(record.id);
        await this.options.persistence?.delete(record.id);
      }
    }
    const remaining = [...this.records.values()]
      .filter((record) => record.tenantId === tenantId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    for (const record of remaining.slice(max)) {
      this.records.delete(record.id);
      await this.options.persistence?.delete(record.id);
    }
  }
}

export class ArtifactTooLargeError extends Error {
  constructor(
    readonly sizeBytes: number,
    readonly maxBytes: number,
  ) {
    super(`artifact too large: ${sizeBytes} > ${maxBytes}`);
    this.name = "ArtifactTooLargeError";
  }
}

export function artifactJsonSize(value: unknown): number {
  return jsonByteLength(value);
}
