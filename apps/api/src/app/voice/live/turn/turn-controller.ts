/**
 * Live turn coordinator. Combines:
 * - LiveKit DynamicEndpointing (Apache-2.0),
 * - Pipecat turn completion/speculation/idle ideas (BSD-2-Clause),
 * - OpenAI addressed-speech gate (MIT).
 */
import { createEndpointing, type BaseEndpointing, type EndpointingOptions } from "./endpointing.js";
import { createCompletionStrategy, type TurnCompletionResult, type TurnCompletionStrategy } from "./completion.js";
import { InterruptionController, type FinalInterruptionResult, type InterruptionSpeechStart } from "./interruption.js";
import { AddressedSpeechGate, type AddressedSpeechDecision } from "./addressed-speech.js";
import { UserIdleController } from "./idle.js";
import { SpeculationGate, type SpeculationFrame } from "./speculation.js";
import { resolveLiveTurnOptions, type LiveTurnOptions } from "./options.js";

export interface TurnControllerFinalInput {
  readonly utteranceId: string;
  readonly text: string;
  readonly activeTurn: boolean;
  readonly isRoom: boolean;
  readonly pushToTalk?: boolean;
  readonly replyToAssistant?: boolean;
  readonly assistantAskedQuestion?: boolean;
  readonly lastAssistantAt?: number;
}

export type TurnControllerFinalDecision =
  | {
      readonly action: "commit";
      readonly utteranceId: string;
      readonly text: string;
      readonly completion: TurnCompletionResult;
      readonly addressed: AddressedSpeechDecision;
      readonly interruption: FinalInterruptionResult;
    }
  | {
      readonly action: "defer";
      readonly utteranceId: string;
      readonly text: string;
      readonly completion: TurnCompletionResult;
      readonly addressed: AddressedSpeechDecision;
      readonly deadlineMs: number;
    }
  | {
      readonly action: "backchannel" | "stop" | "interrupt";
      readonly utteranceId: string;
      readonly text: string;
      readonly resumeFalseInterruption: boolean;
    }
  | {
      readonly action: "ignored";
      readonly utteranceId: string;
      readonly text: string;
      readonly reason: string;
    };

export type LiveTurnOptionsPatch = {
  endpointing?: Partial<LiveTurnOptions["endpointing"]>;
  interruption?: Partial<LiveTurnOptions["interruption"]>;
  preemptive?: Partial<LiveTurnOptions["preemptive"]>;
  addressed?: Partial<LiveTurnOptions["addressed"]>;
  idle?: Partial<LiveTurnOptions["idle"]>;
  completionMode?: LiveTurnOptions["completionMode"];
};

export interface TurnControllerCallbacks {
  readonly onUserIdle?: () => void;
  readonly onUserWaiting?: () => void;
  readonly onFalseInterruptionTimeout?: (turnId: string | null) => void;
}

export class TurnController {
  readonly options: LiveTurnOptions;
  readonly endpointing: BaseEndpointing;
  readonly completion: TurnCompletionStrategy;
  readonly interruption: InterruptionController;
  readonly addressed: AddressedSpeechGate;
  readonly idle: UserIdleController;
  readonly speculation: SpeculationGate<unknown>;

  private pendingDeferred: { utteranceId: string; text: string; deadlineAt: number } | null = null;
  private pushToTalkActive = false;
  private lastAssistantAt: number | null = null;
  private assistantAskedQuestion = false;

  constructor(options: Partial<LiveTurnOptions> = {}, callbacks: TurnControllerCallbacks = {}) {
    const defaults = resolveLiveTurnOptions({});
    this.options = {
      endpointing: { ...defaults.endpointing, ...options.endpointing },
      interruption: { ...defaults.interruption, ...options.interruption },
      preemptive: { ...defaults.preemptive, ...options.preemptive },
      addressed: { ...defaults.addressed, ...options.addressed },
      idle: { ...defaults.idle, ...options.idle },
      completionMode: options.completionMode ?? defaults.completionMode,
    };
    this.endpointing = createEndpointing(this.options.endpointing as Partial<EndpointingOptions>);
    this.completion = createCompletionStrategy(this.options.completionMode);
    this.interruption = new InterruptionController(this.options.interruption, callbacks.onFalseInterruptionTimeout);
    this.addressed = new AddressedSpeechGate(this.options.addressed);
    this.idle = new UserIdleController(this.options.idle, {
      ...(callbacks.onUserIdle ? { onUserIdle: callbacks.onUserIdle } : {}),
      ...(callbacks.onUserWaiting ? { onUserWaiting: callbacks.onUserWaiting } : {}),
    });
    this.speculation = new SpeculationGate<unknown>();
  }

  configure(partial: LiveTurnOptionsPatch): void {
    if (partial.endpointing) {
      this.options.endpointing = { ...this.options.endpointing, ...partial.endpointing };
      this.endpointing.updateOptions({ minDelay: this.options.endpointing.minDelay, maxDelay: this.options.endpointing.maxDelay });
    }
    if (partial.interruption) {
      this.options.interruption = { ...this.options.interruption, ...partial.interruption };
      this.interruption.configure(partial.interruption);
    }
    if (partial.preemptive) this.options.preemptive = { ...this.options.preemptive, ...partial.preemptive };
    if (partial.addressed) {
      this.options.addressed = { ...this.options.addressed, ...partial.addressed };
      this.addressed.configure(partial.addressed);
    }
    if (partial.idle) {
      this.options.idle = { ...this.options.idle, ...partial.idle };
      this.idle.configure(partial.idle);
    }
  }

  setPushToTalk(active: boolean): void {
    this.pushToTalkActive = active;
  }

  get isPushToTalkActive(): boolean {
    return this.pushToTalkActive;
  }

  onSpeechStart(at: number, activeTurnId?: string): InterruptionSpeechStart {
    this.idle.onUserStartedSpeaking();
    this.speculation.onUserStartedSpeaking();
    this.endpointing.onStartOfSpeech(at, this.interruption.isAgentSpeaking);
    return this.interruption.onUserSpeechStart(at, activeTurnId);
  }

  onSpeechEnd(at: number, interruption?: boolean): void {
    this.idle.onUserStoppedSpeaking();
    this.interruption.onUserSpeechEnd(at);
    this.endpointing.onEndOfSpeech(at, interruption);
  }

  onAgentSpeechStart(at: number): void {
    this.idle.onBotStartedSpeaking();
    this.interruption.onAgentSpeechStart(at);
    this.endpointing.onStartOfAgentSpeech(at);
    this.lastAssistantAt = at;
  }

  onAgentSpeechEnd(at: number, askedQuestion = false): void {
    this.idle.onBotStoppedSpeaking();
    this.interruption.onAgentSpeechEnd(at);
    this.endpointing.onEndOfAgentSpeech(at);
    this.lastAssistantAt = at;
    this.assistantAskedQuestion = askedQuestion;
  }

  onBackgroundWorkStarted(id: string): void {
    this.idle.onBackgroundWorkStarted(id);
  }

  onBackgroundWorkFinished(id: string): void {
    this.idle.onBackgroundWorkFinished(id);
  }

  onToolStarted(turnId: string, toolCallId: string): void {
    this.onBackgroundWorkStarted(`${turnId}:${toolCallId}`);
  }

  onToolFinished(turnId: string, toolCallId: string): void {
    this.onBackgroundWorkFinished(`${turnId}:${toolCallId}`);
  }

  evaluateFinalTranscript(input: TurnControllerFinalInput): TurnControllerFinalDecision {
    const text = input.text.trim();
    const combined = this.pendingDeferred && this.pendingDeferred.text ? `${this.pendingDeferred.text} ${text}`.trim() : text;
    const addressed = this.addressed.evaluate({
      text: combined,
      isRoom: input.isRoom,
      pushToTalk: input.pushToTalk === true || this.pushToTalkActive,
      ...(input.replyToAssistant !== undefined ? { replyToAssistant: input.replyToAssistant } : {}),
      ...(input.assistantAskedQuestion !== undefined ? { assistantAskedQuestion: input.assistantAskedQuestion } : { assistantAskedQuestion: this.assistantAskedQuestion }),
      ...(input.lastAssistantAt !== undefined ? { lastAssistantAt: input.lastAssistantAt } : this.lastAssistantAt !== null ? { lastAssistantAt: this.lastAssistantAt } : {}),
      now: Date.now(),
    });
    if (!addressed.addressed) {
      return { action: "ignored", utteranceId: input.utteranceId, text, reason: addressed.reason };
    }

    const interruption = this.interruption.classifyFinalTranscript(text, input.activeTurn && addressed.addressed);
    if (interruption.kind === "stop") {
      this.pendingDeferred = null;
      return { action: "stop", utteranceId: input.utteranceId, text, resumeFalseInterruption: false };
    }
    if (interruption.kind === "backchannel" || interruption.kind === "short") {
      return {
        action: "backchannel",
        utteranceId: input.utteranceId,
        text,
        resumeFalseInterruption: interruption.shouldResumeFalseInterruption,
      };
    }
    if (interruption.kind === "interrupt") {
      this.pendingDeferred = null;
      return { action: "interrupt", utteranceId: input.utteranceId, text, resumeFalseInterruption: false };
    }

    const completion = this.completion.classify(combined);
    const cleaned = this.completion.stripMarkers(combined);
    if (completion.kind !== "complete") {
      const deferMs = completion.kind === "incomplete_long"
        ? this.options.endpointing.maxDelay
        : Math.min(this.options.endpointing.maxDelay, Math.max(this.options.endpointing.minDelay, 1200));
      this.pendingDeferred = {
        utteranceId: input.utteranceId,
        text: cleaned,
        deadlineAt: Date.now() + deferMs,
      };
      return {
        action: "defer",
        utteranceId: input.utteranceId,
        text: cleaned,
        completion,
        addressed,
        deadlineMs: deferMs,
      };
    }
    this.pendingDeferred = null;
    return { action: "commit", utteranceId: input.utteranceId, text: cleaned, completion, addressed, interruption };
  }

  /** Called when the deferred endpoint timer fires. */
  flushDeferred(now = Date.now()): { utteranceId: string; text: string; completion: TurnCompletionResult } | null {
    if (!this.pendingDeferred || now < this.pendingDeferred.deadlineAt) return null;
    const pending = this.pendingDeferred;
    this.pendingDeferred = null;
    return {
      utteranceId: pending.utteranceId,
      text: this.completion.stripMarkers(pending.text),
      completion: { kind: "complete", confidence: 0.7, reason: "deferred_endpoint_timeout" },
    };
  }

  markSpeechConsumed(): void {
    this.interruption.markSpeechConsumed();
  }

  markInterrupted(turnId: string | null, at: number): void {
    this.interruption.markInterrupted(turnId, at);
  }

  forceInterrupt(at: number, turnId: string | null = null): void {
    this.interruption.forceInterrupt(at, turnId ?? undefined);
  }

  pushSpeculative(frame: SpeculationFrame<unknown>): SpeculationFrame<unknown>[] {
    return this.speculation.process(frame);
  }

  beginSpeculation(speculation = true): void {
    this.speculation.beginSpeculation(speculation);
  }

  confirmSpeculation(): SpeculationFrame<unknown>[] {
    const frames = this.speculation.confirmTurn();
    this.endpointing.onEndOfSpeech(Date.now(), false);
    return frames;
  }

  cancelSpeculation(): SpeculationFrame<unknown>[] {
    return this.speculation.cancelSpeculation();
  }

  reset(): void {
    this.idle.stop();
    this.interruption.reset();
    this.speculation.reset();
    this.pendingDeferred = null;
    this.pushToTalkActive = false;
  }

  isDeferredPending(): boolean {
    return this.pendingDeferred !== null;
  }
}
