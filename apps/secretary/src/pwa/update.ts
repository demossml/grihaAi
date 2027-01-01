import { toTrustedScriptUrl } from "../lib/trusted-types.js";

export interface ServiceWorkerUpdateHandle {
  requestUpdate: () => void;
  checkForUpdate: (force?: boolean) => void;
  dispose: () => void;
}

interface ServiceWorkerContainerLike {
  controller?: ServiceWorker | null;
  register: (url: string, options?: RegistrationOptions) => Promise<ServiceWorkerRegistration>;
  addEventListener: (type: string, listener: EventListener) => void;
  removeEventListener: (type: string, listener: EventListener) => void;
}

interface WindowLike {
  location?: { reload: () => void };
  addEventListener?: (type: string, listener: EventListener) => void;
  removeEventListener?: (type: string, listener: EventListener) => void;
}

interface DocumentLike {
  visibilityState?: string;
  addEventListener?: (type: string, listener: EventListener) => void;
  removeEventListener?: (type: string, listener: EventListener) => void;
}

export interface ServiceWorkerUpdateOptions {
  swUrl?: string;
  onChange: (available: boolean) => void;
  navigator?: { serviceWorker?: ServiceWorkerContainerLike } | undefined;
  window?: WindowLike | undefined;
  document?: DocumentLike | undefined;
  now?: () => number;
  checkCooldownMs?: number;
}

export function setupServiceWorkerUpdates(options: ServiceWorkerUpdateOptions): ServiceWorkerUpdateHandle | null {
  const nav = options.navigator ?? (typeof navigator !== "undefined" ? (navigator as unknown as { serviceWorker?: ServiceWorkerContainerLike }) : undefined);
  if (!nav || !nav.serviceWorker) return null;
  const win = options.window ?? (typeof window !== "undefined" ? (window as unknown as WindowLike) : undefined);
  const doc = options.document ?? (typeof document !== "undefined" ? (document as unknown as DocumentLike) : undefined);
  const now = options.now ?? (() => Date.now());
  const cooldownMs = options.checkCooldownMs ?? 60_000;
  let waiting: ServiceWorker | null = null;
  let disposed = false;
  let lastCheckAt = 0;
  let registration: ServiceWorkerRegistration | null = null;
  const notify = (worker: ServiceWorker | null): void => {
    waiting = worker;
    if (!disposed) options.onChange(Boolean(worker));
  };
  const watchRegistration = (value: ServiceWorkerRegistration): void => {
    if (value.waiting) notify(value.waiting);
    value.addEventListener("updatefound", () => {
      const installing = value.installing;
      if (!installing) return;
      installing.addEventListener("statechange", () => {
        if (installing.state === "installed" && nav.serviceWorker?.controller) notify(installing);
      });
    });
  };
  const checkForUpdate = (force = false): void => {
    if (disposed || !registration) return;
    const timestamp = now();
    if (!force && timestamp - lastCheckAt < cooldownMs) return;
    lastCheckAt = timestamp;
    void registration.update().catch(() => undefined);
  };
  const onControllerChange = (): void => {
    if (waiting) win?.location?.reload?.();
  };
  const onVisibilityChange = (): void => {
    if (doc?.visibilityState === "visible") checkForUpdate();
  };
  const onOnline = (): void => checkForUpdate(true);
  nav.serviceWorker.addEventListener("controllerchange", onControllerChange);
  doc?.addEventListener?.("visibilitychange", onVisibilityChange);
  win?.addEventListener?.("online", onOnline);
  const register = nav.serviceWorker.register(toTrustedScriptUrl(options.swUrl ?? "./sw.js"), { scope: "./" });
  register.then((value) => {
    registration = value;
    watchRegistration(value);
  }).catch(() => undefined);
  return {
    requestUpdate() {
      if (waiting) {
        waiting.postMessage({ type: "SKIP_WAITING" });
        return;
      }
      void registration?.update().catch(() => undefined);
    },
    checkForUpdate,
    dispose() {
      disposed = true;
      waiting = null;
      nav.serviceWorker?.removeEventListener("controllerchange", onControllerChange);
      doc?.removeEventListener?.("visibilitychange", onVisibilityChange);
      win?.removeEventListener?.("online", onOnline);
    },
  };
}
