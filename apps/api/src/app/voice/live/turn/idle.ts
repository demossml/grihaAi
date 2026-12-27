/**
 * Port of Pipecat UserIdleController (BSD-2-Clause, commit 7d96b511).
 * Distinguishes user idle from waiting on background/tool work.
 */
import type { UserIdleOptions } from "./options.js";

export interface UserIdleCallbacks {
  readonly onUserIdle?: () => void;
  readonly onUserWaiting?: () => void;
}

export interface IdleTimerScheduler {
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
}

const DEFAULT_IDLE_TIMER_SCHEDULER: IdleTimerScheduler = {
  setTimer: (fn, ms) => {
    const handle = setTimeout(fn, ms);
    handle.unref?.();
    return handle;
  },
  clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export class UserIdleController {
  private options: UserIdleOptions;
  private readonly callbacks: UserIdleCallbacks;
  private readonly now: () => number;
  private readonly scheduler: IdleTimerScheduler;
  private readonly backgroundWork = new Set<string>();
  private userTurnInProgress = false;
  private botSpeaking = false;
  private waitingForUser = false;
  private quietSince: number | null = null;
  private idleTimer: unknown = null;
  private waitingTimer: unknown = null;

  constructor(
    options: UserIdleOptions,
    callbacks: UserIdleCallbacks = {},
    now: () => number = () => Date.now(),
    scheduler: IdleTimerScheduler = DEFAULT_IDLE_TIMER_SCHEDULER,
  ) {
    this.options = options;
    this.callbacks = callbacks;
    this.now = now;
    this.scheduler = scheduler;
  }

  configure(options: Partial<UserIdleOptions>): void {
    this.options = { ...this.options, ...options };
    if (this.quietSince !== null) this.restartTimers();
  }

  get isWaitingForUser(): boolean {
    return this.waitingForUser;
  }

  get hasBackgroundWork(): boolean {
    return this.backgroundWork.size > 0;
  }

  get quietMs(): number {
    return this.quietSince === null ? 0 : Math.max(0, this.now() - this.quietSince);
  }

  onUserStartedSpeaking(): void {
    this.userTurnInProgress = true;
    this.waitingForUser = false;
    this.quietSince = null;
    this.clearTimers();
  }

  onUserStoppedSpeaking(): void {
    this.userTurnInProgress = false;
  }

  onBotStartedSpeaking(): void {
    this.botSpeaking = true;
    this.waitingForUser = false;
    this.quietSince = null;
    this.clearTimers();
  }

  onBotStoppedSpeaking(): void {
    this.botSpeaking = false;
    if (this.userTurnInProgress) return;
    this.quietSince = this.now();
    this.restartTimers();
  }

  onBackgroundWorkStarted(id: string): void {
    this.backgroundWork.add(id);
    if (this.quietSince !== null || this.waitingForUser) this.restartTimers();
  }

  onBackgroundWorkFinished(id: string): void {
    this.backgroundWork.delete(id);
    if (this.quietSince !== null) this.restartTimers();
  }

  waitForUser(): void {
    this.waitingForUser = true;
    if (this.quietSince === null) this.quietSince = this.now();
    this.restartTimers();
  }

  stop(): void {
    this.clearTimers();
    this.quietSince = null;
    this.waitingForUser = false;
  }

  private restartTimers(): void {
    this.clearTimers();
    if (this.userTurnInProgress || this.botSpeaking || this.quietSince === null) return;
    if (this.backgroundWork.size > 0) {
      const timeout = this.options.userWaitingTimeoutMs;
      if (timeout <= 0) return;
      this.waitingTimer = this.scheduler.setTimer(() => {
        this.waitingTimer = null;
        if (this.backgroundWork.size > 0) this.callbacks.onUserWaiting?.();
      }, timeout);
      return;
    }
    const timeout = this.options.userIdleTimeoutMs;
    if (timeout <= 0) return;
    this.idleTimer = this.scheduler.setTimer(() => {
      this.idleTimer = null;
      this.waitingForUser = true;
      this.callbacks.onUserIdle?.();
    }, timeout);
  }

  private clearTimers(): void {
    if (this.idleTimer !== null) {
      this.scheduler.clearTimer(this.idleTimer);
      this.idleTimer = null;
    }
    if (this.waitingTimer !== null) {
      this.scheduler.clearTimer(this.waitingTimer);
      this.waitingTimer = null;
    }
  }
}
