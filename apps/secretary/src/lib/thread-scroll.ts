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

/**
 * W7 (smoothScroll2027): контроллер прокрутки ленты.
 * Инвариант: если читатель «прибит» к низу — после любой мутации ленты остаёмся внизу
 * (синхронный scrollTop без smooth). Если не прибит — позиция сохраняется через якорь
 * (первое видимое сообщение), а не через абсолютный scrollTop: контент выше может менять высоту.
 */
export interface ScrollAnchor {
  id: string;
  /** offsetTop элемента относительно контейнера ленты до/после мутации. */
  offsetTop: number;
}

export interface ScrollMutationInput {
  pinned: boolean;
  prevScrollTop: number;
  nextScrollHeight: number;
  nextClientHeight: number;
  anchorBefore?: ScrollAnchor | null;
  anchorAfter?: ScrollAnchor | null;
}

export const PIN_THRESHOLD_PX = 48;

export function isPinnedToBottom(scrollTop: number, scrollHeight: number, clientHeight: number, threshold = PIN_THRESHOLD_PX): boolean {
  return scrollHeight - scrollTop - clientHeight < threshold;
}

/**
 * Куда поставить scrollTop после мутации ленты.
 * Возвращает число (новый scrollTop) или null — «не трогать».
 */
export function planScrollAfterMutation(input: ScrollMutationInput): number | null {
  const max = Math.max(0, input.nextScrollHeight - input.nextClientHeight);
  if (input.pinned) return max;
  if (input.anchorBefore && input.anchorAfter && input.anchorBefore.id === input.anchorAfter.id) {
    const delta = input.anchorAfter.offsetTop - input.anchorBefore.offsetTop;
    if (delta === 0) return null;
    return Math.min(Math.max(0, input.prevScrollTop + delta), max);
  }
  const clamped = Math.min(Math.max(0, input.prevScrollTop), max);
  return clamped === input.prevScrollTop ? null : clamped;
}

/** Показывать ли плашку «Новые сообщения ↓»: пользователь не внизу и пришли новые сообщения. */
export function shouldShowNewMessagesPill(pinned: boolean, addedCount: number, streaming: boolean): boolean {
  return !pinned && addedCount > 0 && !streaming;
}

/**
 * Планировщик стрима: батчим токены в один кадр, чтобы не перерисовывать DOM на каждый токен.
 * Возвращает функцию, которая накапливает текст и раз в кадр отдаёт накопленное.
 */
export function createStreamBuffer(flush: (chunk: string) => void, schedule: (cb: () => void) => void = (cb) => queueMicrotask(cb)): (token: string) => void {
  let pending = "";
  let scheduled = false;
  return (token: string) => {
    if (!token) return;
    pending += token;
    if (scheduled) return;
    scheduled = true;
    schedule(() => {
      scheduled = false;
      const chunk = pending;
      pending = "";
      if (chunk) flush(chunk);
    });
  };
}
