/**
 * Platform 2027, волна 1: SSE-писатель с backpressure и отключением медленных клиентов.
 * Пороги: GRIHA_SSE_MAX_QUEUE (по умолчанию 1000), GRIHA_SSE_SLOW_MS (по умолчанию 10000).
 */

export interface SseEvent {
  readonly type: string;
  readonly data: unknown;
}

export interface SseWriter {
  readonly queued: number;
  readonly dropped: number;
  readonly closed: boolean;
  write(event: SseEvent): boolean;
  drain(): Promise<void>;
  close(): void;
}

export interface SseWriterOptions {
  readonly maxQueue?: number;
  readonly slowClientMs?: number;
  readonly now?: () => number;
}

export function sseWriterOptionsFromEnv(env: NodeJS.ProcessEnv = process.env): SseWriterOptions {
  const int = (name: string, fallback: number): number => {
    const parsed = Number(env[name]);
    return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
  };
  return { maxQueue: int("GRIHA_SSE_MAX_QUEUE", 1000), slowClientMs: int("GRIHA_SSE_SLOW_MS", 10_000) };
}

/** Форматирует событие в SSE-кадр. */
export function formatSseEvent(event: SseEvent): string {
  const payload = typeof event.data === "string" ? event.data : JSON.stringify(event.data ?? null);
  return `event: ${event.type}\ndata: ${payload}\n\n`;
}

/** Писатель поверх синхронного «отправить строку в сокет» колбэка. */
export function createSseWriter(
  send: (frame: string) => void | Promise<void>,
  options: SseWriterOptions = {},
): SseWriter {
  const maxQueue = Math.max(1, options.maxQueue ?? sseWriterOptionsFromEnv().maxQueue ?? 1000);
  const slowClientMs = Math.max(1, options.slowClientMs ?? sseWriterOptionsFromEnv().slowClientMs ?? 10000);
  const now = options.now ?? (() => Date.now());
  let queued = 0;
  let dropped = 0;
  let closed = false;
  let blockedSince: number | null = null;
  const pending: string[] = [];
  let flushing = false;

  const flush = async (): Promise<void> => {
    if (flushing) return;
    flushing = true;
    try {
      while (pending.length > 0 && !closed) {
        const frame = pending[0] as string;
        try {
          const result = send(frame);
          if (result instanceof Promise) await result;
          pending.shift();
          queued = pending.length;
          blockedSince = null;
        } catch {
          // отправка не удалась — считаем клиента медленным/мёртвым
          blockedSince ??= now();
          if (now() - blockedSince >= slowClientMs) {
            dropped += pending.length;
            pending.length = 0;
            queued = 0;
            closed = true;
          }
          break;
        }
      }
    } finally {
      flushing = false;
    }
  };

  return {
    get queued() { return queued; },
    get dropped() { return dropped; },
    get closed() { return closed; },
    write(event: SseEvent): boolean {
      if (closed) return false;
      const frame = formatSseEvent(event);
      pending.push(frame);
      queued = pending.length;
      if (pending.length > maxQueue) {
        dropped += 1;
        pending.shift();
        queued = pending.length;
        void flush();
        return false;
      }
      void flush();
      return true;
    },
    async drain(): Promise<void> {
      await flush();
    },
    close(): void {
      closed = true;
    },
  };
}

/** Заголовки SSE-ответа. */
export function sseResponseHeaders(): Record<string, string> {
  return {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
  };
}
