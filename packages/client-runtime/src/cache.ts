import type { CacheRecord, StreamCursor } from "./types.js";

export interface ClientCacheStore {
  get<T>(environmentId: string, key: string, schemaVersion: number): CacheRecord<T> | undefined;
  set<T>(record: CacheRecord<T>): void;
  remove(environmentId: string, key: string): void;
  clearEnvironment(environmentId: string): void;
}

export class MemoryClientCache implements ClientCacheStore {
  private readonly records = new Map<string, CacheRecord<unknown>>();

  private mapKey(environmentId: string, key: string): string {
    return `${environmentId}\u0000${key}`;
  }

  get<T>(environmentId: string, key: string, schemaVersion: number): CacheRecord<T> | undefined {
    const record = this.records.get(this.mapKey(environmentId, key));
    if (!record || record.schemaVersion !== schemaVersion) return undefined;
    return record as CacheRecord<T>;
  }

  set<T>(record: CacheRecord<T>): void {
    if (!Number.isFinite(record.schemaVersion) || record.schemaVersion < 1) {
      throw new Error("cache schemaVersion must be positive");
    }
    this.records.set(this.mapKey(record.environmentId, record.key), record);
  }

  remove(environmentId: string, key: string): void {
    this.records.delete(this.mapKey(environmentId, key));
  }

  clearEnvironment(environmentId: string): void {
    const prefix = `${environmentId}\u0000`;
    for (const key of this.records.keys()) {
      if (key.startsWith(prefix)) this.records.delete(key);
    }
  }
}

export function isNewerCursor(next: StreamCursor | undefined, current: StreamCursor | undefined): boolean {
  if (!next) return false;
  if (!current) return true;
  if (next.eventLogId !== current.eventLogId) return next.seq >= current.seq;
  return next.seq > current.seq;
}
