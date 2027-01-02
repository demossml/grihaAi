/**
 * PWA-02: сохранение позиции прокрутки ленты при полной перерисовке thread-экрана
 * (`renderThread` пересоздаёт `<main id="thread-scroll">`, scrollTop нового узла = 0).
 */
export interface ThreadScrollMetrics {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}

/** Запоминаем scrollTop только когда пользователь не прибит к низу ленты. */
export function captureThreadScroll(metrics: ThreadScrollMetrics | null, pinnedToBottom: boolean): number | null {
  if (pinnedToBottom || !metrics) return null;
  return Math.max(0, metrics.scrollTop);
}

/** Восстанавливаем позицию, ограничивая её реальным максимумом новой ленты. */
export function restoreThreadScrollTop(saved: number | null, next: ThreadScrollMetrics): number | null {
  if (saved === null) return null;
  const max = Math.max(0, next.scrollHeight - next.clientHeight);
  return Math.min(Math.max(0, saved), max);
}
