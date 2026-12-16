/**
 * Provider registry + deterministic capability selection.
 * Orchestration asks for capabilities, not provider ids.
 */
import type { ProviderAdapter, ProviderCapabilities } from "./types.js";

export class ProviderRegistry {
  private readonly adapters = new Map<string, ProviderAdapter>();

  register(adapter: ProviderAdapter): void {
    if (this.adapters.has(adapter.id)) {
      throw new Error(`provider adapter already registered: ${adapter.id}`);
    }
    this.adapters.set(adapter.id, adapter);
  }

  get(id: string): ProviderAdapter | undefined {
    return this.adapters.get(id);
  }

  list(): ProviderAdapter[] {
    return [...this.adapters.values()];
  }

  /** First registered adapter that satisfies every required capability. */
  select(required: Partial<ProviderCapabilities> = {}): ProviderAdapter | undefined {
    for (const adapter of this.adapters.values()) {
      const caps = adapter.capabilities;
      const ok = (Object.keys(required) as Array<keyof ProviderCapabilities>).every((key) => {
        const want = required[key];
        if (want === undefined) return true;
        const have = caps[key];
        if (typeof want === "boolean") return have === want;
        if (typeof want === "number" && typeof have === "number") return have >= want;
        return have === want;
      });
      if (ok) return adapter;
    }
    return undefined;
  }
}
