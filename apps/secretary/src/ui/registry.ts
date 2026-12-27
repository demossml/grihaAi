export interface RegistryEntry<T> {
  id: string;
  value: T;
  priority?: number;
  source?: string;
}

export class NamedRegistry<T> {
  private readonly entries = new Map<string, RegistryEntry<T>[]>();

  register(entry: RegistryEntry<T>): () => void {
    const current = this.entries.get(entry.id) ?? [];
    const existing = current[current.length - 1];
    if (existing && (existing.priority ?? 0) > (entry.priority ?? 0)) return () => undefined;
    const next = [...current, entry].sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0));
    this.entries.set(entry.id, next);
    return () => {
      const list = this.entries.get(entry.id) ?? [];
      const filtered = list.filter((item) => item !== entry);
      if (filtered.length > 0) this.entries.set(entry.id, filtered);
      else this.entries.delete(entry.id);
    };
  }

  replace(id: string, value: T, source = "override"): () => void {
    return this.register({ id, value, priority: 1000, source });
  }

  get(id: string): T | undefined {
    const list = this.entries.get(id);
    return list && list.length > 0 ? list[list.length - 1]?.value : undefined;
  }

  entriesFor(id: string): RegistryEntry<T>[] {
    return [...(this.entries.get(id) ?? [])];
  }

  list(): RegistryEntry<T>[] {
    return [...this.entries.values()].flat().sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0));
  }

  size(): number {
    return this.list().length;
  }
}

export class SlotRegistry<T> {
  private readonly slots = new Map<string, RegistryEntry<T>[]>();

  add(place: string, entry: RegistryEntry<T>): () => void {
    const list = this.slots.get(place) ?? [];
    list.push(entry);
    list.sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0));
    this.slots.set(place, list);
    return () => {
      const current = this.slots.get(place) ?? [];
      const next = current.filter((item) => item !== entry);
      if (next.length > 0) this.slots.set(place, next);
      else this.slots.delete(place);
    };
  }

  at(place: string): T[] {
    return (this.slots.get(place) ?? []).map((entry) => entry.value);
  }

  places(): string[] {
    return [...this.slots.keys()].sort();
  }
}

export function createUiRegistries<T>() {
  return {
    components: new NamedRegistry<T>(),
    slots: new SlotRegistry<T>(),
    contexts: new Map<string, unknown>(),
  };
}
