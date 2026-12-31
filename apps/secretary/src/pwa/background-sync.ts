/**
 * Background Sync для outbox (план Platform 2027, волна 2).
 * Обёртка над существующим requestOutboxSync (pwa/sync.ts) с явными типами и детектом.
 */

export interface OutboxSyncRegistration {
  readonly supported: boolean;
  request(): Promise<"requested" | "unsupported" | "denied">;
}

export interface OutboxSyncResult {
  readonly flushed: number;
  readonly remaining: number;
  readonly failed: number;
}

export function backgroundSyncSupported(): boolean {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return false;
  if (typeof ServiceWorkerRegistration === "undefined") return false;
  return "sync" in ServiceWorkerRegistration.prototype;
}

export const OUTBOX_SYNC_TAG = "griha-outbox";

export function createOutboxSyncRegistration(
  register: (tag: string) => Promise<void> = async (tag) => {
    const registration = await navigator.serviceWorker.ready;
    const sync = (registration as ServiceWorkerRegistration & { sync?: { register(tag: string): Promise<void> } }).sync;
    if (!sync) throw new Error("unsupported");
    await sync.register(tag);
  },
): OutboxSyncRegistration {
  return {
    supported: backgroundSyncSupported(),
    async request() {
      if (!backgroundSyncSupported()) return "unsupported";
      try {
        await register(OUTBOX_SYNC_TAG);
        return "requested";
      } catch {
        return "denied";
      }
    },
  };
}
