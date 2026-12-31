/**
 * Feature flags (план Platform 2027, волна 0).
 * Приоритет: URL `?ff=name:1,name2:0` → localStorage["griha_ff_v1"] → defaults.
 * В Node/SSR всегда возвращаются defaults.
 */

export type FeatureFlag =
  | "popoverAnchor"
  | "contentVisibility"
  | "schedulerYield"
  | "trustedTypes"
  | "scopedViewTransition"
  | "navigationApi"
  | "customHighlights"
  | "textBoxTrim"
  | "colorFunctions"
  | "interpolateSize"
  | "containerStyleQueries"
  | "virtualTranscript"
  | "shikiCode"
  | "streamingMarkdown"
  | "backgroundSync"
  | "softNavMetrics"
  | "speculationRules"
  | "fetchPriority"
  | "historyRouting"
  | "paletteKeyboard"
  | "iconTooltips"
  | "swipeReply"
  | "longPressMenu"
  | "sheetDrag"
  | "fileDrop"
  | "tableSort"
  | "densityCompact"
  | "sidebarResize"
  | "contextMenu"
  | "relativeTime"
  | "shortcutsExt"
  | "i18n"
  | "design2027"
  | "chatHub"
  | "roomsMobileTab"
  | "calendarScreen"
  | "calendarDock"
  | "roomTasks"
  | "smoothScroll2027";

export const FLAG_NAMES: readonly FeatureFlag[] = [
  "popoverAnchor",
  "contentVisibility",
  "schedulerYield",
  "trustedTypes",
  "scopedViewTransition",
  "navigationApi",
  "customHighlights",
  "textBoxTrim",
  "colorFunctions",
  "interpolateSize",
  "containerStyleQueries",
  "virtualTranscript",
  "shikiCode",
  "streamingMarkdown",
  "backgroundSync",
  "softNavMetrics",
  "speculationRules",
  "fetchPriority",
  "historyRouting",
  "paletteKeyboard",
  "iconTooltips",
  "swipeReply",
  "longPressMenu",
  "sheetDrag",
  "fileDrop",
  "tableSort",
  "densityCompact",
  "sidebarResize",
  "contextMenu",
  "relativeTime",
  "shortcutsExt",
  "i18n",
  "design2027",
  "chatHub",
  "roomsMobileTab",
  "calendarScreen",
  "calendarDock",
  "roomTasks",
  "smoothScroll2027",
];

export const FLAGS_STORAGE_KEY = "griha_ff_v1";

export interface FlagsState {
  /** Явные переопределения (URL/localStorage). */
  readonly overrides: Readonly<Partial<Record<FeatureFlag, boolean>>>;
  /** Значения по умолчанию (до/после раскатки). */
  readonly defaults: Readonly<Record<FeatureFlag, boolean>>;
}

const DEFAULTS: Readonly<Record<FeatureFlag, boolean>> = {
  popoverAnchor: false,
  contentVisibility: true,
  schedulerYield: true,
  trustedTypes: true,
  scopedViewTransition: true,
  navigationApi: false,
  customHighlights: false,
  textBoxTrim: true,
  colorFunctions: true,
  interpolateSize: true,
  containerStyleQueries: false,
  virtualTranscript: false,
  shikiCode: false,
  streamingMarkdown: false,
  backgroundSync: true,
  softNavMetrics: true,
  speculationRules: false,
  fetchPriority: true,
  historyRouting: true,
  paletteKeyboard: false,
  iconTooltips: false,
  swipeReply: false,
  longPressMenu: false,
  sheetDrag: false,
  fileDrop: false,
  tableSort: false,
  densityCompact: false,
  sidebarResize: false,
  contextMenu: false,
  relativeTime: true,
  shortcutsExt: false,
  i18n: false,
  design2027: false,
  chatHub: false,
  roomsMobileTab: false,
  calendarScreen: false,
  calendarDock: false,
  roomTasks: false,
  smoothScroll2027: false,
};

let overrides: Partial<Record<FeatureFlag, boolean>> = {};
let loaded = false;

function isFlagName(value: string): value is FeatureFlag {
  return (FLAG_NAMES as readonly string[]).includes(value);
}

/** Разбирает `?ff=popoverAnchor:1,contentVisibility:0`. */
export function resolveFlags(search: string | undefined | null): Partial<Record<FeatureFlag, boolean>> {
  const resolved: Partial<Record<FeatureFlag, boolean>> = {};
  if (!search) return resolved;
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const raw = params.get("ff");
  if (!raw) return resolved;
  for (const chunk of raw.split(",")) {
    const [name, value] = chunk.split(":");
    if (!name || !isFlagName(name.trim())) continue;
    const flag = name.trim() as FeatureFlag;
    const normalized = (value ?? "1").trim().toLowerCase();
    resolved[flag] = !(normalized === "0" || normalized === "false" || normalized === "off" || normalized === "no");
  }
  return resolved;
}

function readStoredFlags(): Partial<Record<FeatureFlag, boolean>> {
  try {
    if (typeof localStorage === "undefined") return {};
    const raw = localStorage.getItem(FLAGS_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return {};
    const result: Partial<Record<FeatureFlag, boolean>> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (isFlagName(key) && typeof value === "boolean") result[key] = value;
    }
    return result;
  } catch {
    return {};
  }
}

function ensureLoaded(): void {
  if (loaded) return;
  loaded = true;
  if (typeof window === "undefined") return;
  const fromStorage = readStoredFlags();
  const fromUrl = typeof location !== "undefined" ? resolveFlags(location.search) : {};
  overrides = { ...fromStorage, ...fromUrl };
}

/** Состояние флагов (для отладки/UI). */
export function flagsState(): FlagsState {
  ensureLoaded();
  return { overrides: { ...overrides }, defaults: DEFAULTS };
}

export function isFlagEnabled(flag: FeatureFlag): boolean {
  ensureLoaded();
  const override = overrides[flag];
  if (typeof override === "boolean") return override;
  return DEFAULTS[flag];
}

/** Ставит override (в браузере — ещё и в localStorage). */
export function setFlagOverride(flag: FeatureFlag, value: boolean | null): void {
  ensureLoaded();
  if (value === null) {
    delete overrides[flag];
  } else {
    overrides[flag] = value;
  }
  try {
    if (typeof localStorage !== "undefined") {
      const next: Partial<Record<FeatureFlag, boolean>> = { ...readStoredFlags() };
      if (value === null) delete next[flag];
      else next[flag] = value;
      localStorage.setItem(FLAGS_STORAGE_KEY, JSON.stringify(next));
    }
  } catch {
    // storage может быть недоступен — overrides в памяти остаются.
  }
}

/** Только для тестов: сбросить загруженное состояние. */
export function resetFlagsForTests(): void {
  loaded = false;
  overrides = {};
}
