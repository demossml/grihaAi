/**
 * Минимальная виртуализация транскрипта (план Platform 2027, волна 2).
 * Своя реализация (без внешних зависимостей): задача — не тащить бандл в модульный ESM-пайплайн.
 * Включается только при большом числе сообщений (флаг virtualTranscript).
 */

export interface VirtualWindow {
  readonly startIndex: number;
  readonly endIndex: number;
  readonly totalSize: number;
  readonly offsetTop: number;
}

export interface VirtualTranscriptOptions {
  readonly count: number;
  readonly estimateSize: (index: number) => number;
  readonly overscan?: number;
  readonly viewportHeight: number;
  readonly scrollTop: number;
}

/** Вычисляет окно видимых элементов по оценкам высот. Чистая функция. */
export function computeVirtualWindow(options: VirtualTranscriptOptions): VirtualWindow {
  const { count, estimateSize, viewportHeight, scrollTop } = options;
  const overscan = Math.max(0, options.overscan ?? 4);
  if (count <= 0) return { startIndex: 0, endIndex: 0, totalSize: 0, offsetTop: 0 };
  const offsets: number[] = [0];
  for (let index = 0; index < count; index += 1) {
    offsets.push((offsets[index] ?? 0) + Math.max(1, estimateSize(index)));
  }
  const totalSize = offsets[count] ?? 0;
  const viewTop = Math.max(0, scrollTop);
  const viewBottom = viewTop + Math.max(1, viewportHeight);
  let first = 0;
  while (first < count - 1 && (offsets[first + 1] ?? 0) <= viewTop) first += 1;
  let last = first;
  while (last < count - 1 && (offsets[last] ?? 0) < viewBottom) last += 1;
  const startIndex = Math.max(0, first - overscan);
  const endIndex = Math.min(count, last + 1 + overscan);
  return { startIndex, endIndex, totalSize, offsetTop: offsets[startIndex] ?? 0 };
}

export interface VirtualTranscript {
  update(metrics: { count: number; viewportHeight: number; scrollTop: number }): VirtualWindow;
  resizeItem(index: number, size: number): void;
  destroy(): void;
}

export function createVirtualTranscript(
  initial: Pick<VirtualTranscriptOptions, "count" | "estimateSize" | "overscan">,
): VirtualTranscript {
  let count = initial.count;
  const sizeOverrides = new Map<number, number>();
  const estimate = (index: number): number => sizeOverrides.get(index) ?? initial.estimateSize(index);

  return {
    update(metrics) {
      count = metrics.count;
      return computeVirtualWindow({
        count,
        estimateSize: estimate,
        viewportHeight: metrics.viewportHeight,
        scrollTop: metrics.scrollTop,
        ...(initial.overscan !== undefined ? { overscan: initial.overscan } : {}),
      });
    },
    resizeItem(index, size) {
      sizeOverrides.set(index, Math.max(1, size));
    },
    destroy() {
      sizeOverrides.clear();
    },
  };
}

/** Порог включения виртуализации. */
export const VIRTUAL_TRANSCRIPT_THRESHOLD = 100;
