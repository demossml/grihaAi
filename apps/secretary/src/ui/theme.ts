import { isFlagEnabled } from "../lib/flags.js";

export type ThemePreference = "light" | "dark" | "system";

export const THEME_STORAGE_KEY = "griha_secretary_theme";

export function readThemePreference(storage: Pick<Storage, "getItem"> = localStorage): ThemePreference {
  const saved = storage.getItem(THEME_STORAGE_KEY);
  return saved === "dark" || saved === "light" ? saved : "system";
}

export function resolveTheme(preference: ThemePreference, systemDark = false): "light" | "dark" {
  if (preference === "dark" || preference === "light") return preference;
  return systemDark ? "dark" : "light";
}

export function applyTheme(preference: ThemePreference = readThemePreference()): "light" | "dark" {
  const systemDark = typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: dark)").matches;
  const theme = resolveTheme(preference, systemDark);
  if (typeof document !== "undefined") {
    document.body.classList.toggle("dark", theme === "dark");
    document.documentElement.classList.toggle("dark", theme === "dark");
    document.documentElement.dataset.theme = theme;
    // Дизайн 2027: токены --g-* и палитра «Тёплый графит» включаются флагом design2027.
    if (isFlagEnabled("design2027")) document.documentElement.dataset.design = "2027";
    else delete document.documentElement.dataset.design;
    document.documentElement.style.colorScheme = theme;
  }
  return theme;
}

export function watchSystemTheme(onChange: (dark: boolean) => void): () => void {
  if (typeof window === "undefined") return () => undefined;
  const media = window.matchMedia("(prefers-color-scheme: dark)");
  const listener = (event: MediaQueryListEvent) => onChange(event.matches);
  media.addEventListener("change", listener);
  return () => media.removeEventListener("change", listener);
}
