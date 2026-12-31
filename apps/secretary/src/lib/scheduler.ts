/** Кооперативное планирование в main thread (план Platform 2027, волна 1). */

export type YieldReason = "render-transcript" | "render-list" | "hydrate";

type SchedulerWithYield = {
  yield?: () => Promise<void>;
};

function yieldFallback(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof MessageChannel === "function") {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => {
        channel.port1.close();
        resolve();
      };
      channel.port2.postMessage(null);
      return;
    }
    setTimeout(resolve, 0);
  });
}

/** Уступает main thread. Использует scheduler.yield, иначе MessageChannel/setTimeout(0). */
export function yieldToMain(reason: YieldReason): Promise<void> {
  void reason;
  if (typeof navigator !== "undefined") {
    const scheduler = (navigator as Navigator & { scheduler?: SchedulerWithYield }).scheduler;
    if (scheduler && typeof scheduler.yield === "function") {
      try {
        return scheduler.yield();
      } catch {
        // падаем в фолбэк
      }
    }
  }
  return yieldFallback();
}

export interface ChunkedWorkOptions {
  /** Сколько элементов обрабатывать за раз (по умолчанию 25). */
  readonly chunkSize?: number;
  /** Бюджет времени на чанк в мс (по умолчанию 8). */
  readonly budgetMs?: number;
  readonly reason?: YieldReason;
  /** Проверка отмены (например, экран сменился во время рендера). */
  readonly isCancelled?: () => boolean;
}

/**
 * Разбивает работу на чанки: между чанками уступает main thread.
 * Возвращает true, если работа завершена; false — если отменена.
 */
export async function chunkedWork<T>(
  items: readonly T[],
  work: (item: T, index: number) => void,
  options: ChunkedWorkOptions = {},
): Promise<boolean> {
  const chunkSize = Math.max(1, options.chunkSize ?? 25);
  const budgetMs = Math.max(1, options.budgetMs ?? 8);
  const reason = options.reason ?? "render-list";
  let processedInChunk = 0;
  let chunkStartedAt = now();

  for (let index = 0; index < items.length; index += 1) {
    if (options.isCancelled?.()) return false;
    work(items[index] as T, index);
    processedInChunk += 1;
    if (processedInChunk >= chunkSize || now() - chunkStartedAt >= budgetMs) {
      if (index < items.length - 1) await yieldToMain(reason);
      processedInChunk = 0;
      chunkStartedAt = now();
    }
  }
  return !options.isCancelled?.();
}

function now(): number {
  return typeof performance !== "undefined" && typeof performance.now === "function" ? performance.now() : Date.now();
}
