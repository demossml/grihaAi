export interface PerfSample {
  name: string;
  value: number;
  rating?: "good" | "needs-improvement" | "poor";
}

const thresholds: Record<string, [number, number]> = {
  LCP: [2500, 4000],
  CLS: [0.1, 0.25],
  INP: [200, 500],
};

function rate(name: string, value: number): PerfSample["rating"] {
  const pair = thresholds[name];
  if (!pair) return undefined;
  return value <= pair[0] ? "good" : value <= pair[1] ? "needs-improvement" : "poor";
}

export function observeWebVitals(onSample: (sample: PerfSample) => void): () => void {
  if (typeof PerformanceObserver === "undefined") return () => undefined;
  const observers: PerformanceObserver[] = [];
  const observe = (entryTypes: string[], handler: (entries: PerformanceEntryList) => void): void => {
    try {
      const observer = new PerformanceObserver((list) => handler(list.getEntries()));
      observer.observe({ type: entryTypes[0], buffered: true });
      observers.push(observer);
    } catch {
      // Browser doesn't support this entry type.
    }
  };
  observe(["largest-contentful-paint"], (entries) => {
    const last = entries[entries.length - 1] as PerformanceEntry | undefined;
    if (last) onSample({ name: "LCP", value: Math.round(last.startTime), ...(rate("LCP", last.startTime) ? { rating: rate("LCP", last.startTime) } : {}) });
  });
  observe(["layout-shift"], (entries) => {
    const sum = entries.reduce((total, entry) => total + ((entry as PerformanceEntry & { value?: number }).value ?? 0), 0);
    if (sum > 0) onSample({ name: "CLS", value: Number(sum.toFixed(4)), ...(rate("CLS", sum) ? { rating: rate("CLS", sum) } : {}) });
  });
  observe(["event"], (entries) => {
    const last = entries[entries.length - 1] as PerformanceEntry & { duration?: number };
    if (last?.duration !== undefined) onSample({ name: "INP", value: Math.round(last.duration), ...(rate("INP", last.duration) ? { rating: rate("INP", last.duration) } : {}) });
  });
  return () => {
    for (const observer of observers) observer.disconnect();
  };
}

// ---------- Platform 2027: Soft Navigations + LoAF (волна 2) ----------

export type PerfObserverKind = "web-vitals" | "loaf" | "soft-navigation" | "interaction";

export interface SoftNavigationSample {
  readonly id: string;
  readonly name: string;
  readonly startTime: number;
  readonly duration: number;
  readonly interactionId?: string;
}

export interface LoafSample {
  readonly startTime: number;
  readonly duration: number;
  readonly blockingDuration: number;
  readonly source: "script" | "layout" | "style" | "unknown";
}

export interface PerfTelemetry {
  readonly lcp?: number;
  readonly cls?: number;
  readonly inp?: number;
  readonly softNavigations: readonly SoftNavigationSample[];
  readonly loaf: readonly LoafSample[];
}

/** Наблюдает long-animation-frame (LoAF), если браузер поддерживает. */
export function observeLoaf(onSample: (sample: LoafSample) => void): () => void {
  if (typeof PerformanceObserver === "undefined") return () => undefined;
  let observer: PerformanceObserver;
  try {
    observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as Array<PerformanceEntry & { blockingDuration?: number; scripts?: unknown[]; renderStart?: number; styleAndLayoutStart?: number }>) {
        const blockingDuration = Math.round(entry.blockingDuration ?? Math.max(0, (entry.duration ?? 0) - 50));
        if (blockingDuration <= 0) continue;
        const styleStart = entry.styleAndLayoutStart ?? 0;
        const source: LoafSample["source"] = entry.scripts && entry.scripts.length > 0
          ? "script"
          : styleStart > 0 && entry.renderStart && styleStart >= entry.renderStart
            ? "style"
            : "layout";
        onSample({
          startTime: Math.round(entry.startTime),
          duration: Math.round(entry.duration ?? 0),
          blockingDuration,
          source,
        });
      }
    });
    observer.observe({ type: "long-animation-frame", buffered: true, durationThreshold: 50 } as PerformanceObserverInit);
  } catch {
    return () => undefined;
  }
  return () => observer.disconnect();
}

/** Наблюдает soft-navigation (Chrome, experimental), если тип записи поддерживается. */
export function observeSoftNavigations(onSample: (sample: SoftNavigationSample) => void): () => void {
  if (typeof PerformanceObserver === "undefined") return () => undefined;
  let observer: PerformanceObserver;
  try {
    observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as Array<PerformanceEntry & { interactionId?: number }>) {
        onSample({
          id: entry.name || `soft-${Math.round(entry.startTime)}`,
          name: entry.name || "soft-navigation",
          startTime: Math.round(entry.startTime),
          duration: Math.round(entry.duration ?? 0),
          ...(entry.interactionId ? { interactionId: String(entry.interactionId) } : {}),
        });
      }
    });
    observer.observe({ type: "soft-navigation", buffered: true } as PerformanceObserverInit);
  } catch {
    return () => undefined;
  }
  return () => observer.disconnect();
}

/** Собирает телеметрию мягких навигаций и LoAF; возвращает накопитель и отписку. */
export function createSoftNavTelemetry(): { telemetry: PerfTelemetry; stop: () => void } {
  const telemetry: { lcp?: number; cls?: number; inp?: number; softNavigations: SoftNavigationSample[]; loaf: LoafSample[] } = {
    softNavigations: [],
    loaf: [],
  };
  const stopVitals = observeWebVitals((sample) => {
    if (sample.name === "LCP") telemetry.lcp = sample.value;
    else if (sample.name === "CLS") telemetry.cls = sample.value;
    else if (sample.name === "INP") telemetry.inp = sample.value;
  });
  const stopLoaf = observeLoaf((sample) => {
    telemetry.loaf.push(sample);
  });
  const stopSoft = observeSoftNavigations((sample) => {
    telemetry.softNavigations.push(sample);
  });
  return {
    telemetry,
    stop: () => {
      stopVitals();
      stopLoaf();
      stopSoft();
    },
  };
}
