import type { MemoryPersistence, MemoryRecord, MemoryVersionRecord } from "./MemoryVersioning.js";
import { scopeMatches } from "./MemoryVersioning.js";

export class MemoryKernelPersistence implements MemoryPersistence {
  private readonly records = new Map<string, MemoryRecord>();
  private readonly versions = new Map<string, MemoryVersionRecord[]>();

  create(record: MemoryRecord): MemoryRecord | "exists" {
    if (this.records.has(record.id)) return "exists";
    this.records.set(record.id, record);
    return record;
  }

  get(id: string): MemoryRecord | null {
    return this.records.get(id) ?? null;
  }

  update(id: string, patch: Partial<MemoryRecord>): MemoryRecord | null {
    const current = this.records.get(id);
    if (!current) return null;
    const next = { ...current, ...patch } as MemoryRecord;
    this.records.set(id, next);
    return next;
  }

  list(filter: Parameters<MemoryPersistence["list"]>[0]): MemoryRecord[] {
    return [...this.records.values()]
      .filter((record) => scopeMatches(record, filter) && (!filter.kind || record.kind === filter.kind))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, filter.limit ?? 200);
  }

  saveVersion(version: MemoryVersionRecord): void {
    const list = this.versions.get(version.memoryId) ?? [];
    if (!list.some((item) => item.version === version.version)) list.push(version);
    this.versions.set(version.memoryId, list);
  }

  listVersions(memoryId: string): MemoryVersionRecord[] {
    return [...(this.versions.get(memoryId) ?? [])].sort((a, b) => a.version - b.version);
  }
}
