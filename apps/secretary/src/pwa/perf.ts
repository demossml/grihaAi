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
