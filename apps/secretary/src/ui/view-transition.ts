import { prefersReducedMotion } from "./a11y.js";

type TransitionStarter = (callback: () => void | Promise<void>) => { finished: Promise<void> };
interface TypedTransitionStarter {
  (options: { update: () => void | Promise<void>; types?: string[] }): { finished: Promise<void> };
}

export interface ViewTransitionOptions {
  /** Элемент-скоуп (для scoped view transitions). */
  scope?: Element;
  /** Типы перехода (Interop 2026): CSS-селектор :active-view-transition-type(name). */
  types?: string[];
}

export type ScreenDirection = "forward" | "back";

/** Браузер поддерживает типизированные view transitions (:active-view-transition-type). */
export function typedTransitionsSupported(): boolean {
  try {
    return typeof CSS !== "undefined" && typeof CSS.supports === "function" && CSS.supports("selector(:active-view-transition-type(back))");
  } catch {
    return false;
  }
}

/** Направление перехода по порядку пунктов навигации: вправо по меню — forward, влево — back. */
export function transitionDirection(fromIndex: number, toIndex: number): ScreenDirection {
  return toIndex >= fromIndex ? "forward" : "back";
}

/**
 * Runs an update inside same-document View Transition when available; otherwise plain update.
 * Uses the typed-transition form ({ update, types }) when the browser supports it,
 * falling back to the callback form, and to a plain update when unsupported.
 */
export async function withViewTransition(
  update: () => void | Promise<void>,
  options?: ViewTransitionOptions | Element,
): Promise<void> {
  if (typeof document === "undefined" || prefersReducedMotion()) {
    await update();
    return;
  }
  const opts: ViewTransitionOptions = options && "nodeType" in options ? { scope: options } : (options ?? {});
  const scope = opts.scope as (Element & { startViewTransition?: TransitionStarter | TypedTransitionStarter }) | undefined;
  const doc = document as Document & { startViewTransition?: TransitionStarter | TypedTransitionStarter };
  const start = (scope?.startViewTransition?.bind(scope) ?? doc.startViewTransition?.bind(document)) as
    | (TransitionStarter | TypedTransitionStarter)
    | undefined;
  if (!start) {
    await update();
    return;
  }
  let applied = false;
  // PERF: имена view-transition включаем только на время перехода (см. styles/platform.css §7).
  document.documentElement.classList.add("vt-active");
  try {
    const transition = opts.types?.length && typedTransitionsSupported()
      ? (start as TypedTransitionStarter)({
          update: async () => {
            applied = true;
            await update();
          },
          types: opts.types,
        })
      : (start as TransitionStarter)(async () => {
          applied = true;
          await update();
        });
    await transition.finished;
  } catch {
    // A skipped/cancelled transition still must render the new screen.
  } finally {
    document.documentElement.classList.remove("vt-active");
  }
  if (!applied) await update();
}

export function viewTransitionName(id: string): string {
  return `vt-${id.replace(/[^a-zA-Z0-9_-]/g, "-")}`;
}
