/** F10: сортировка таблиц — чистая логика для экранов (providers, run-detail). */
export type SortDirection = "asc" | "desc";

export interface SortSpec {
  readonly key: string;
  readonly direction: SortDirection;
}

export function nextSort(current: SortSpec | null, key: string): SortSpec {
  if (!current || current.key !== key) return { key, direction: "asc" };
  return { key, direction: current.direction === "asc" ? "desc" : "asc" };
}

export function ariaSort(current: SortSpec | null, key: string): "ascending" | "descending" | "none" {
  if (!current || current.key !== key) return "none";
  return current.direction === "asc" ? "ascending" : "descending";
}

export function sortRows<T>(rows: readonly T[], spec: SortSpec | null, getValue: (row: T, key: string) => string | number | null | undefined): T[] {
  if (!spec) return [...rows];
  const factor = spec.direction === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const va = getValue(a, spec.key);
    const vb = getValue(b, spec.key);
    if (va == null && vb == null) return 0;
    if (va == null) return 1;
    if (vb == null) return -1;
    if (typeof va === "number" && typeof vb === "number") return (va - vb) * factor;
    return String(va).localeCompare(String(vb), "ru", { numeric: true, sensitivity: "base" }) * factor;
  });
}
