export type HoldState<T> =
  | { status: "loading" }
  | { status: "ready"; data: T }
  | { status: "unavailable"; reason: string }
  | { status: "failed"; error: string };

export interface Hold<T> {
  read(): HoldState<T>;
  subscribe(listener: (state: HoldState<T>) => void): () => void;
  loading(): void;
  set(data: T): void;
  unavailable(reason: string): void;
  fail(error: unknown): void;
}

export function createHold<T>(initial: HoldState<T> = { status: "loading" }): Hold<T> {
  let state = initial;
  const listeners = new Set<(state: HoldState<T>) => void>();
  const publish = (next: HoldState<T>): void => {
    state = next;
    for (const listener of listeners) listener(state);
  };
  return {
    read: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    loading: () => publish({ status: "loading" }),
    set: (data) => publish({ status: "ready", data }),
    unavailable: (reason) => publish({ status: "unavailable", reason }),
    fail: (error) => publish({ status: "failed", error: error instanceof Error ? error.message : String(error) }),
  };
}

export function holdReady<T>(hold: Hold<T>): boolean {
  return hold.read().status === "ready";
}

export function holdData<T>(hold: Hold<T>): T | null {
  const state = hold.read();
  return state.status === "ready" ? state.data : null;
}

export function holdMessage(state: HoldState<unknown>): string | null {
  if (state.status === "unavailable") return state.reason;
  if (state.status === "failed") return state.error;
  return null;
}

export interface ActionState {
  running: boolean;
  error: string | null;
  refusal: string | null;
  attempts: number;
}

export class ActionRunner {
  private state: ActionState = { running: false, error: null, refusal: null, attempts: 0 };
  private current: AbortController | null = null;

  read(): ActionState {
    return this.state;
  }

  async run<T>(fn: (signal: AbortSignal) => Promise<T>, opts: { overlap?: boolean } = {}): Promise<T | undefined> {
    if (this.state.running && !opts.overlap) return undefined;
    this.current?.abort();
    const controller = new AbortController();
    this.current = controller;
    this.state = { running: true, error: null, refusal: null, attempts: this.state.attempts + 1 };
    try {
      return await fn(controller.signal);
    } catch (error) {
      if (!controller.signal.aborted) {
        this.state = { ...this.state, error: error instanceof Error ? error.message : String(error) };
      }
      return undefined;
    } finally {
      if (this.current === controller) {
        this.current = null;
        this.state = { ...this.state, running: false };
      }
    }
  }

  refuse(reason: string): void {
    this.state = { ...this.state, refusal: reason };
  }

  cancel(): void {
    this.current?.abort();
  }
}
