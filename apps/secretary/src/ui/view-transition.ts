import { prefersReducedMotion } from "./a11y.js";

type TransitionStarter = (callback: () => void | Promise<void>) => { finished: Promise<void> };

/** Runs an update inside same-document View Transition when available; otherwise plain update. */
export async function withViewTransition(update: () => void | Promise<void>, scope?: Element): Promise<void> {
  if (typeof document === "undefined" || prefersReducedMotion()) {
    await update();
    return;
  }
  const scoped = scope as (Element & { startViewTransition?: TransitionStarter }) | undefined;
  const doc = document as Document & { startViewTransition?: TransitionStarter };
  const start = scoped?.startViewTransition?.bind(scope) ?? doc.startViewTransition?.bind(document);
  if (!start) {
    await update();
    return;
  }
  let applied = false;
  try {
    const transition = start(async () => {
      applied = true;
      await update();
    });
    await transition.finished;
  } catch {
    // A skipped/cancelled transition still must render the new screen.
  }
  if (!applied) await update();
}

export function viewTransitionName(id: string): string {
  return `vt-${id.replace(/[^a-zA-Z0-9_-]/g, "-")}`;
}
