export interface BackoffOptions {
  baseMs?: number;
  maxMs?: number;
}

/** Exponentially capped backoff with deterministic jitter input for tests. */
export function computeBackoffMs(
  attempt: number,
  options: BackoffOptions = {},
  rand: () => number = Math.random,
): number {
  const base = Math.max(100, options.baseMs ?? 500);
  const max = Math.max(base, options.maxMs ?? 30_000);
  const exp = Math.min(max, base * 2 ** Math.max(0, attempt));
  const jitter = 0.5 + rand() * 0.5;
  return Math.min(max, Math.round(exp * jitter));
}

export interface ReconnectSupervisorOptions {
  baseMs?: number;
  maxMs?: number;
  rand?: () => number;
  onAttempt: (attempt: number) => Promise<void>;
}

/** Sole owner of transport retries. Reset explicitly after a healthy connection. */
export class ReconnectSupervisor {
  private attempt = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  private readonly baseMs: number;
  private readonly maxMs: number;
  private readonly rand: () => number;
  private readonly onAttempt: (attempt: number) => Promise<void>;

  constructor(options: ReconnectSupervisorOptions) {
    this.baseMs = options.baseMs ?? 500;
    this.maxMs = options.maxMs ?? 30_000;
    this.rand = options.rand ?? Math.random;
    this.onAttempt = options.onAttempt;
  }

  reset(): void {
    this.attempt = 0;
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  async runAttempt(): Promise<boolean> {
    if (this.stopped) return false;
    this.attempt += 1;
    try {
      await this.onAttempt(this.attempt);
      return true;
    } catch {
      this.schedule();
      return false;
    }
  }

  schedule(): void {
    if (this.stopped || this.timer) return;
    const delay = computeBackoffMs(this.attempt, { baseMs: this.baseMs, maxMs: this.maxMs }, this.rand);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.runAttempt();
    }, delay);
  }
}
