/**
 * Interruption classification ported from LiveKit Agents JS InterruptionOptions
 * (Apache-2.0) with false-interruption/backchannel handling.
 */
import { defaultInterruptionOptions, type InterruptionOptions } from "./options.js";

const STOP_PHRASE = /^(стоп|остановись|отмена|хватит|stop|cancel)(?=$|[\s.,!?;:])/iu;
const BACKCHANNEL_PHRASE = /^(ага|угу|ок|окей|хорошо|понятно|да|ну|мм+|ok|okay|yeah|yep|uh-huh|угу-угу|ага-ага)(?=$|[\s.,!?;:])/iu;

export type FinalInterruptionClass = "stop" | "backchannel" | "short" | "interrupt" | "none";

export interface FinalInterruptionResult {
  readonly kind: FinalInterruptionClass;
  readonly shouldStopTurn: boolean;
  readonly shouldSteerTurn: boolean;
  readonly shouldResumeFalseInterruption: boolean;
  readonly words: number;
}

export interface InterruptionSpeechStart {
  readonly shouldInterrupt: boolean;
  readonly reason: "backchannel_window" | "interruption_disabled" | "speech";
}

export class InterruptionController {
  private readonly options: InterruptionOptions;
  private agentSpeaking = false;
  private agentStartedAt: number | null = null;
  private agentEndedAt: number | null = null;
  private interruptedAt: number | null = null;
  private interruptedTurnId: string | null = null;
  private falseInterruptionTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly onFalseInterruptionTimeout: ((turnId: string | null) => void) | undefined;
  private readonly now: () => number;

  constructor(
    options: Partial<InterruptionOptions> = {},
    onFalseInterruptionTimeout?: (turnId: string | null) => void,
    now: () => number = () => Date.now(),
  ) {
    this.options = { ...defaultInterruptionOptions, ...options };
    this.onFalseInterruptionTimeout = onFalseInterruptionTimeout;
    this.now = now;
  }

  configure(options: Partial<InterruptionOptions>): void {
    Object.assign(this.options, options);
  }

  get config(): Readonly<InterruptionOptions> {
    return this.options;
  }

  get isAgentSpeaking(): boolean {
    return this.agentSpeaking;
  }

  onAgentSpeechStart(at: number): void {
    this.agentSpeaking = true;
    this.agentStartedAt = at;
    this.agentEndedAt = null;
  }

  onAgentSpeechEnd(at: number): void {
    this.agentSpeaking = false;
    this.agentEndedAt = at;
    this.clearFalseInterruptionTimer();
  }

  onUserSpeechStart(at: number, activeTurnId?: string): InterruptionSpeechStart {
    if (!this.options.enabled || !this.agentSpeaking) {
      return { shouldInterrupt: false, reason: this.options.enabled ? "speech" : "interruption_disabled" };
    }
    const withinBoundary = this.withinBackchannelBoundary(at);
    this.interruptedAt = at;
    this.interruptedTurnId = activeTurnId ?? null;
    if (withinBoundary) {
      // Do not classify yet: wait for the final transcript to tell backchannel from real interruption.
      return { shouldInterrupt: false, reason: "backchannel_window" };
    }
    return { shouldInterrupt: true, reason: "speech" };
  }

  onUserSpeechEnd(_at: number): void {
  }

  /** Called when TTS was stopped by speech. Starts the false interruption timer. */
  markInterrupted(turnId: string | null, at: number): void {
    this.interruptedAt = at;
    this.interruptedTurnId = turnId;
    this.clearFalseInterruptionTimer();
    if (!this.options.resumeFalseInterruption || this.options.falseInterruptionTimeout <= 0) return;
    this.falseInterruptionTimer = setTimeout(() => {
      this.falseInterruptionTimer = null;
      this.onFalseInterruptionTimeout?.(this.interruptedTurnId);
    }, this.options.falseInterruptionTimeout);
    this.falseInterruptionTimer.unref?.();
  }

  /** Force interruption when the client sends an explicit manual/stop barge-in. */
  forceInterrupt(at: number, turnId?: string): void {
    this.interruptedAt = at;
    this.interruptedTurnId = turnId ?? this.interruptedTurnId;
    this.clearFalseInterruptionTimer();
  }

  classifyFinalTranscript(text: string, activeTurn: boolean): FinalInterruptionResult {
    const trimmed = text.trim();
    const words = trimmed.split(/\s+/u).filter(Boolean).length;
    const withinFalseWindow =
      this.interruptedAt !== null && this.now() - this.interruptedAt <= this.options.falseInterruptionTimeout;
    this.clearFalseInterruptionTimer();

    if (activeTurn && STOP_PHRASE.test(trimmed)) {
      return { kind: "stop", shouldStopTurn: true, shouldSteerTurn: false, shouldResumeFalseInterruption: false, words };
    }
    if (BACKCHANNEL_PHRASE.test(trimmed)) {
      return {
        kind: "backchannel",
        shouldStopTurn: false,
        shouldSteerTurn: false,
        shouldResumeFalseInterruption: Boolean(this.options.resumeFalseInterruption && withinFalseWindow),
        words,
      };
    }
    if (activeTurn && this.options.minWords > 0 && words < this.options.minWords) {
      return {
        kind: "short",
        shouldStopTurn: false,
        shouldSteerTurn: false,
        shouldResumeFalseInterruption: Boolean(this.options.resumeFalseInterruption && withinFalseWindow),
        words,
      };
    }
    if (activeTurn) {
      return { kind: "interrupt", shouldStopTurn: false, shouldSteerTurn: true, shouldResumeFalseInterruption: false, words };
    }
    return { kind: "none", shouldStopTurn: false, shouldSteerTurn: false, shouldResumeFalseInterruption: false, words };
  }

  markSpeechConsumed(): void {
    this.clearFalseInterruptionTimer();
    this.interruptedAt = null;
    this.interruptedTurnId = null;
  }

  reset(): void {
    this.clearFalseInterruptionTimer();
    this.agentSpeaking = false;
    this.agentStartedAt = null;
    this.agentEndedAt = null;
    this.interruptedAt = null;
    this.interruptedTurnId = null;
  }

  private withinBackchannelBoundary(at: number): boolean {
    const boundary = this.options.backchannelBoundary;
    if (boundary === null) return false;
    const [startBoundary, endBoundary] = Array.isArray(boundary) ? boundary : [boundary, boundary];
    if (this.agentStartedAt !== null && at - this.agentStartedAt <= startBoundary) return true;
    if (this.agentEndedAt !== null && at - this.agentEndedAt <= endBoundary) return true;
    return false;
  }

  private clearFalseInterruptionTimer(): void {
    if (this.falseInterruptionTimer) {
      clearTimeout(this.falseInterruptionTimer);
      this.falseInterruptionTimer = null;
    }
  }
}

export { STOP_PHRASE, BACKCHANNEL_PHRASE };
