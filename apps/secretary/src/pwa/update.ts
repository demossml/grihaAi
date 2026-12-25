export interface ServiceWorkerUpdateHandle {
  requestUpdate: () => void;
  dispose: () => void;
}

export function setupServiceWorkerUpdates(options: { swUrl?: string; onChange: (available: boolean) => void }): ServiceWorkerUpdateHandle | null {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return null;
  let waiting: ServiceWorker | null = null;
  let disposed = false;
  const notify = (worker: ServiceWorker | null): void => {
    waiting = worker;
    if (!disposed) options.onChange(Boolean(worker));
  };
  const watchRegistration = (registration: ServiceWorkerRegistration): void => {
    if (registration.waiting) notify(registration.waiting);
    registration.addEventListener("updatefound", () => {
      const installing = registration.installing;
      if (!installing) return;
      installing.addEventListener("statechange", () => {
        if (installing.state === "installed" && navigator.serviceWorker.controller) notify(installing);
      });
    });
  };
  let registration: ServiceWorkerRegistration | null = null;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (waiting) window.location.reload();
  });
  const register = navigator.serviceWorker.register(options.swUrl ?? "./sw.js", { scope: "./" });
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
      void registration?.update();
    },
    dispose() {
      disposed = true;
      waiting = null;
    },
  };
}
