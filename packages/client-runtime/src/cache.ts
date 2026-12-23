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

export interface StorageLike {
  readonly length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** LocalStorage-backed cache for browser/PWA clients (schema-versioned). */
export class StorageClientCache implements ClientCacheStore {
  private readonly prefix: string;

  constructor(private readonly storage: StorageLike, prefix = "griha:cache:") {
    this.prefix = prefix;
  }

  private mapKey(environmentId: string, key: string): string {
    return `${this.prefix}${environmentId}:${key}`;
  }

  get<T>(environmentId: string, key: string, schemaVersion: number): CacheRecord<T> | undefined {
    try {
      const raw = this.storage.getItem(this.mapKey(environmentId, key));
      if (!raw) return undefined;
      const record = JSON.parse(raw) as CacheRecord<T>;
      if (record.schemaVersion !== schemaVersion) return undefined;
      return record;
    } catch {
      return undefined;
    }
  }

  set<T>(record: CacheRecord<T>): void {
    if (!Number.isFinite(record.schemaVersion) || record.schemaVersion < 1) {
      throw new Error("cache schemaVersion must be positive");
    }
    try {
      this.storage.setItem(this.mapKey(record.environmentId, record.key), JSON.stringify(record));
    } catch {
      // Storage quota/privacy mode must not break chat.
    }
  }

  remove(environmentId: string, key: string): void {
    try {
      this.storage.removeItem(this.mapKey(environmentId, key));
    } catch {
      // ignore
    }
  }

  clearEnvironment(environmentId: string): void {
    try {
      const prefix = `${this.prefix}${environmentId}:`;
      const keys: string[] = [];
      for (let i = 0; i < this.storage.length; i += 1) {
        const key = this.storage.key(i);
        if (key?.startsWith(prefix)) keys.push(key);
      }
      for (const key of keys) this.storage.removeItem(key);
    } catch {
      // ignore
    }
  }
}

export function isNewerCursor(next: StreamCursor | undefined, current: StreamCursor | undefined): boolean {
  if (!next) return false;
  if (!current) return true;
  if (next.eventLogId !== current.eventLogId) return next.seq >= current.seq;
  return next.seq > current.seq;
}
