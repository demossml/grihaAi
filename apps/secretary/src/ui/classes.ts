/** Tiny class-name helper: no runtime dependency, no Tailwind class rewriting. */
export function cn(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}
