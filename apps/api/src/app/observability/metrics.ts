/**
 * Platform 2027, волна 2: минимальный Prometheus-совместимый MetricsSink.
 * Существующий /metrics остаётся; новые метрики добавляются через sink.
 */

export interface MetricDescriptor {
  readonly name: string;
  readonly type: "counter" | "gauge" | "histogram";
  readonly help: string;
  readonly buckets?: readonly number[];
}

export interface MetricsSink {
  inc(name: string, value?: number, labels?: Record<string, string>): void;
  observe(name: string, value: number, labels?: Record<string, string>): void;
  set(name: string, value: number, labels?: Record<string, string>): void;
  snapshot(): string;
}

function labelKey(labels?: Record<string, string>): string {
  if (!labels) return "";
  const entries = Object.entries(labels).sort(([a], [b]) => a.localeCompare(b));
  if (entries.length === 0) return "";
  return `{${entries.map(([k, v]) => `${k}="${String(v).replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n")}"`).join(",")}}`;
}

const DEFAULT_BUCKETS: readonly number[] = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];

export function createMetricsSink(descriptors: readonly MetricDescriptor[]): MetricsSink {
  const byName = new Map(descriptors.map((d) => [d.name, d]));
  const series = new Map<string, Map<string, number>>();
  const buckets = new Map<string, Map<string, number[]>>();
  const bucketSums = new Map<string, Map<string, number>>();
  const bucketCounts = new Map<string, Map<string, number>>();

  const bump = (map: Map<string, Map<string, number>>, name: string, key: string, delta: number): void => {
    let inner = map.get(name);
    if (!inner) { inner = new Map(); map.set(name, inner); }
    inner.set(key, (inner.get(key) ?? 0) + delta);
  };

  return {
    inc(name, value = 1, labels) {
      if (!byName.has(name)) return;
      bump(series, name, labelKey(labels), value);
    },
    set(name, value, labels) {
      if (!byName.has(name)) return;
      const key = labelKey(labels);
      let inner = series.get(name);
      if (!inner) { inner = new Map(); series.set(name, inner); }
      inner.set(key, value);
    },
    observe(name, value, labels) {
      const descriptor = byName.get(name);
      if (!descriptor || descriptor.type !== "histogram") return;
      const key = labelKey(labels);
      const bounds = descriptor.buckets ?? DEFAULT_BUCKETS;
      let bucketMap = buckets.get(name);
      if (!bucketMap) { bucketMap = new Map(); buckets.set(name, bucketMap); }
      let counts = bucketMap.get(key);
      if (!counts) { counts = bounds.map(() => 0); bucketMap.set(key, counts); }
      for (let i = 0; i < bounds.length; i += 1) if (value <= (bounds[i] as number)) counts[i] = (counts[i] ?? 0) + 1;
      bump(bucketSums, name, key, value);
      bump(bucketCounts, name, key, 1);
    },
    snapshot(): string {
      const lines: string[] = [];
      for (const descriptor of descriptors) {
        lines.push(`# HELP ${descriptor.name} ${descriptor.help}`, `# TYPE ${descriptor.name} ${descriptor.type}`);
        if (descriptor.type === "histogram") {
          const bounds = descriptor.buckets ?? DEFAULT_BUCKETS;
          const bucketMap = buckets.get(descriptor.name) ?? new Map<string, number[]>();
          const sums = bucketSums.get(descriptor.name) ?? new Map<string, number>();
          const counts = bucketCounts.get(descriptor.name) ?? new Map<string, number>();
          const keys = new Set([...bucketMap.keys(), ...sums.keys(), ...counts.keys()]);
          for (const key of keys) {
            const countsArr = bucketMap.get(key) ?? bounds.map(() => 0);
            const base = key ? key.slice(1, -1) : "";
            const suffix = (extra: string): string => (base ? `{${base},${extra}}` : `{${extra}}`);
            for (let i = 0; i < bounds.length; i += 1) lines.push(`${descriptor.name}_bucket${suffix(`le="${bounds[i]}"`)} ${countsArr[i] ?? 0}`);
            lines.push(`${descriptor.name}_bucket${suffix('le="+Inf"')} ${counts.get(key) ?? 0}`);
            lines.push(`${descriptor.name}_sum${key} ${sums.get(key) ?? 0}`);
            lines.push(`${descriptor.name}_count${key} ${counts.get(key) ?? 0}`);
          }
        } else {
          const inner = series.get(descriptor.name) ?? new Map<string, number>();
          for (const [key, value] of inner) lines.push(`${descriptor.name}${key} ${value}`);
        }
      }
      return `${lines.join("\n")}\n`;
    },
  };
}

export const PLATFORM_METRIC_DESCRIPTORS: readonly MetricDescriptor[] = [
  { name: "griha_turn_duration_seconds", type: "histogram", help: "Turn duration in seconds" },
  { name: "griha_turn_cancel_seconds", type: "histogram", help: "Latency between cancel request and abort" },
  { name: "griha_turn_cancel_late_total", type: "counter", help: "Cancels that arrived after the turn step finished" },
  { name: "griha_provider_request_duration_seconds", type: "histogram", help: "Outbound provider request duration in seconds" },
  { name: "griha_validation_duration_seconds", type: "histogram", help: "Schema validation duration in seconds" },
  { name: "griha_sse_slow_consumers", type: "counter", help: "Slow SSE consumers disconnected" },
  { name: "griha_sse_dropped_total", type: "counter", help: "SSE events dropped for slow consumers" },
  { name: "griha_sqlite_write_seconds", type: "histogram", help: "SQLite write duration in seconds" },
  { name: "griha_sqlite_busy_total", type: "counter", help: "SQLite busy errors" },
  { name: "griha_queue_depth", type: "gauge", help: "Queue depth by queue name" },
];

/** Процессный sink со стандартными дескрипторами платформы. */
export const platformMetrics: MetricsSink = createMetricsSink(PLATFORM_METRIC_DESCRIPTORS);
