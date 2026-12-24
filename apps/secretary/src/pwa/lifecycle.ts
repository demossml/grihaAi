/** Browser lifecycle glue: connectivity, install prompt and onboarding persistence. */

export interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice?: Promise<{ outcome: string }>;
}

export interface InstallPromptOptions {
  onChange: (available: boolean) => void;
  onInstalled?: () => void;
}

export interface InstallPromptController {
  isAvailable(): boolean;
  prompt(): Promise<"accepted" | "dismissed" | "unavailable">;
}

export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export const ONBOARDING_KEY = "griha_secretary_onboarding_v1";

export function isOnboardingDismissed(storage: Pick<KeyValueStorage, "getItem"> = localStorage): boolean {
  return storage.getItem(ONBOARDING_KEY) === "1";
}

export function dismissOnboarding(storage: Pick<KeyValueStorage, "setItem"> = localStorage): void {
  storage.setItem(ONBOARDING_KEY, "1");
}

export function registerConnectivity(onChange: (online: boolean) => void): () => void {
  const onOnline = () => onChange(true);
  const onOffline = () => onChange(false);
  window.addEventListener("online", onOnline);
  window.addEventListener("offline", onOffline);
  return () => {
    window.removeEventListener("online", onOnline);
    window.removeEventListener("offline", onOffline);
  };
}

export function createInstallPromptController(options: InstallPromptOptions): InstallPromptController {
  let deferred: InstallPromptEvent | null = null;
  const onBeforeInstall = (event: Event) => {
    event.preventDefault();
    deferred = event as InstallPromptEvent;
    options.onChange(true);
  };
  const onInstalled = () => {
    deferred = null;
    options.onChange(false);
    options.onInstalled?.();
  };
  window.addEventListener("beforeinstallprompt", onBeforeInstall);
  window.addEventListener("appinstalled", onInstalled);
  return {
    isAvailable() {
      return deferred !== null;
    },
    async prompt() {
      if (!deferred) return "unavailable";
      const event = deferred;
      deferred = null;
      await event.prompt();
      const choice = await event.userChoice?.catch(() => undefined);
      options.onChange(false);
      return choice?.outcome === "accepted" ? "accepted" : "dismissed";
    },
  };
}
