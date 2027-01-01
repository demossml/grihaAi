/**
 * Навигационный адаптер (план Platform 2027, волна 1).
 * Navigation API → фолбэк на history + popstate.
 * URL-схема: текущий путь + `?screen=<screen>` (совместимо с deep-link ?room=&space=…).
 */
import type { Screen } from "../types.js";
import { isFlagEnabled } from "./flags.js";

export type RouteName = Screen | "room" | "thread" | "login" | "invite";

export interface RouteEntry {
  readonly name: RouteName;
  readonly params: Readonly<Record<string, string>>;
  readonly url: string;
}

export interface NavigateOptions {
  readonly replace?: boolean;
  readonly direction?: "forward" | "back";
}

export interface NavigateEventLike extends Event {
  readonly canIntercept?: boolean;
  readonly downloadRequest?: string | null;
  readonly formData?: FormData | null;
  readonly hashChange?: boolean;
  readonly destination: { readonly url: string };
  intercept(options: { handler: () => Promise<void> | void; scroll?: "manual" | "after-transition"; focusReset?: "manual" | "after-transition" }): void;
}

export interface NavigationLike {
  addEventListener(type: "navigate", listener: (event: NavigateEventLike) => void): void;
  removeEventListener(type: "navigate", listener: (event: NavigateEventLike) => void): void;
  navigate(url: string, options?: { replace?: boolean; info?: unknown; history?: "auto" | "push" | "replace" }): unknown;
}

export interface NavigationAdapter {
  readonly supported: boolean;
  navigate(to: RouteEntry, opts?: NavigateOptions): Promise<void>;
  /** Подписка на back/forward и прямые переходы. Возвращает unsubscribe. */
  onIntercept(handler: (entry: RouteEntry) => Promise<void> | void): () => void;
  current(): RouteEntry | null;
}

const KNOWN_ROUTES: readonly string[] = [
  "chat", "rooms", "calendar", "tasks", "memory", "providers", "widgets", "approvals", "inbox", "jobs", "connectors",
  "environments", "skills", "finance", "members", "assignments", "search", "digest", "host", "devices",
  "workflows", "traces", "automations", "plans", "governance", "workspace-ops", "action-center", "run-detail",
  "artifacts", "more", "settings", "design", "room", "thread", "login", "invite",
];

export const SCREEN_NAMES: readonly string[] = KNOWN_ROUTES.filter((name) => !["room", "thread", "login", "invite"].includes(name));

/** Возвращает Screen из URL (только экраны приложения, не room/thread/login/invite); null — иначе. */
export function screenFromUrl(input: string, base: string = "http://local"): Screen | null {
  let parsed: URL;
  try {
    parsed = new URL(input, base);
  } catch {
    return null;
  }
  const screen = parsed.searchParams.get("screen");
  if (!screen || !SCREEN_NAMES.includes(screen)) return null;
  return screen as Screen;
}

/**
 * AUD-01/02: экран при загрузке страницы (boot) — `?screen=<name>` или `/app/<name>`.
 * Чистая функция: не читает location. null — маршрут не задаёт экран (остаётся дефолт/ensureAllowedScreen).
 */
export function resolveBootScreen(pathname: string, search: string, hash: string = ""): Screen | null {
  const fromQuery = screenFromUrl(`${pathname}${search}`);
  if (fromQuery) return fromQuery;
  const hashPath = hash.startsWith("#/") ? hash.slice(1) : "";
  const source = hashPath || pathname || "";
  const [pathPart] = source.split("?");
  const segments = pathPart.split("/").filter(Boolean).map((part) => {
    try {
      return decodeURIComponent(part);
    } catch {
      return "";
    }
  });
  // приложение смонтировано под `/app/` — срезаем базовый префикс.
  const rest = segments[0] === "app" ? segments.slice(1) : segments;
  if (rest.length !== 1) return null;
  return SCREEN_NAMES.includes(rest[0]) ? (rest[0] as Screen) : null;
}

export function isRouteName(value: string): value is RouteName {
  return KNOWN_ROUTES.includes(value);
}

/** Собирает URL для экрана: `<pathname>?screen=<name>`. */
export function routeToUrl(entry: Pick<RouteEntry, "name" | "params">, base: string = "/app/"): string {
  const url = new URL(base, "http://local");
  url.searchParams.set("screen", entry.name);
  for (const [key, value] of Object.entries(entry.params)) url.searchParams.set(key, value);
  return `${url.pathname}${url.search}`;
}

/** Разбирает URL/строку запроса в RouteEntry; null — если маршрут не наш. */
export function parseRoute(input: string, base: string = "http://local"): RouteEntry | null {
  let parsed: URL;
  try {
    parsed = new URL(input, base);
  } catch {
    return null;
  }
  const params: Record<string, string> = {};
  for (const [key, value] of parsed.searchParams) {
    if (key === "screen") continue;
    params[key] = value;
  }
  const screen = parsed.searchParams.get("screen");
  const name: RouteName | null = screen && isRouteName(screen) ? screen : Object.keys(params).includes("room") ? "room" : "chat";
  return { name, params, url: `${parsed.pathname}${parsed.search}` };
}

function navigationApi(): NavigationLike | null {
  if (typeof window === "undefined") return null;
  const nav = (window as unknown as { navigation?: NavigationLike }).navigation;
  return nav && typeof nav.addEventListener === "function" ? nav : null;
}

export function createNavigationAdapter(): NavigationAdapter {
  const supported = navigationApi() !== null;

  return {
    supported,

    async navigate(to: RouteEntry, opts: NavigateOptions = {}): Promise<void> {
      const nav = navigationApi();
      if (nav) {
        try {
          await nav.navigate(to.url, { replace: opts.replace === true });
          return;
        } catch {
          // падаем в history-фолбэк
        }
      }
      if (typeof history !== "undefined") {
        if (opts.replace) history.replaceState({ screen: to.name }, "", to.url);
        else history.pushState({ screen: to.name }, "", to.url);
      }
    },

    onIntercept(handler: (entry: RouteEntry) => Promise<void> | void): () => void {
      const nav = navigationApi();
      if (nav) {
        const onNavigate = (event: NavigateEventLike): void => {
          if (event.canIntercept !== true || event.downloadRequest || event.formData || event.hashChange) return;
          const entry = parseRoute(event.destination.url, typeof location !== "undefined" ? location.origin : "http://local");
          if (!entry) return;
          event.intercept({
            handler: async () => {
              await handler(entry);
            },
            scroll: "manual",
            focusReset: "manual",
          });
        };
        nav.addEventListener("navigate", onNavigate);
        return () => nav.removeEventListener("navigate", onNavigate);
      }
      if (typeof window === "undefined") return () => undefined;
      const onPopState = (): void => {
        const entry = parseRoute(`${location.pathname}${location.search}`, location.origin);
        if (entry) void handler(entry);
      };
      window.addEventListener("popstate", onPopState);
      return () => window.removeEventListener("popstate", onPopState);
    },

    current(): RouteEntry | null {
      if (typeof location === "undefined") return null;
      return parseRoute(`${location.pathname}${location.search}`, location.origin);
    },
  };
}

/** Включён ли Navigation API-путь (флаг + поддержка). */
export function navigationApiEnabled(adapter: NavigationAdapter): boolean {
  return adapter.supported && isFlagEnabled("navigationApi");
}
