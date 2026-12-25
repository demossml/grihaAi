import { prefersReducedMotion } from "./a11y.js";

export const MOTION = {
  fast: 120,
  base: 180,
  slow: 260,
} as const;

export function motionDuration(ms: number): number {
  return prefersReducedMotion() ? 0 : ms;
}
