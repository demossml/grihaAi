/**
 * Port of LiveKit Agents JS DynamicEndpointing (Apache-2.0).
 * Source: livekit/agents-js agents/src/voice/turn_config/endpointing.ts (commit c6630a50).
 */

export interface EndpointingOptions {
  mode: "fixed" | "dynamic";
  minDelay: number;
  maxDelay: number;
  alpha: number;
}

export const defaultEndpointingOptions: EndpointingOptions = {
  mode: "fixed",
  minDelay: 500,
  maxDelay: 3000,
  alpha: 0.9,
};

export const streamingEndpointingOptions: EndpointingOptions = {
  mode: "fixed",
  minDelay: 300,
  maxDelay: 2500,
  alpha: 0.9,
};

export class ExpFilter {
  private alpha: number;
  private min?: number;
  private max?: number;
  private filtered?: number;

  constructor(alphaOrOpts: number | { alpha: number; initial?: number; minVal?: number; maxVal?: number }, max?: number) {
    if (typeof alphaOrOpts === "number") {
      this.alpha = alphaOrOpts;
      this.max = max;
      return;
    }
    this.validateAlpha(alphaOrOpts.alpha);
    this.alpha = alphaOrOpts.alpha;
    this.filtered = alphaOrOpts.initial;
    this.min = alphaOrOpts.minVal;
    this.max = alphaOrOpts.maxVal;
  }

  reset(alphaOrOpts?: number | { alpha?: number; initial?: number; minVal?: number; maxVal?: number }): void {
    if (typeof alphaOrOpts === "object") {
      if (alphaOrOpts.alpha !== undefined) {
        this.validateAlpha(alphaOrOpts.alpha);
        this.alpha = alphaOrOpts.alpha;
      }
      if (alphaOrOpts.initial !== undefined) this.filtered = alphaOrOpts.initial;
      if (alphaOrOpts.minVal !== undefined) this.min = alphaOrOpts.minVal;
      if (alphaOrOpts.maxVal !== undefined) this.max = alphaOrOpts.maxVal;
      return;
    }
    if (alphaOrOpts) this.alpha = alphaOrOpts;
    this.filtered = undefined;
  }

  apply(exp: number, sample: number): number {
    if (this.filtered !== undefined) {
      const a = this.alpha ** exp;
      this.filtered = a * this.filtered + (1 - a) * sample;
    } else {
      this.filtered = sample;
    }
    if (this.max !== undefined && this.filtered > this.max) this.filtered = this.max;
    if (this.min !== undefined && this.filtered < this.min) this.filtered = this.min;
    return this.filtered;
  }

  get value(): number | undefined {
    return this.filtered;
  }

  private validateAlpha(alpha: number): void {
    if (alpha <= 0 || alpha > 1) throw new Error("alpha must be in (0, 1].");
  }
}

const AGENT_SPEECH_LEADING_SILENCE_GRACE_PERIOD = 250;

export class BaseEndpointing {
  protected minDelayMs: number;
  protected maxDelayMs: number;
  protected overlappingFlag = false;

  constructor({ minDelay, maxDelay }: { minDelay: number; maxDelay: number }) {
    this.minDelayMs = minDelay;
    this.maxDelayMs = maxDelay;
  }

  updateOptions({ minDelay, maxDelay }: { minDelay?: number; maxDelay?: number }): void {
    if (minDelay !== undefined) this.minDelayMs = minDelay;
    if (maxDelay !== undefined) this.maxDelayMs = maxDelay;
  }

  get minDelay(): number {
    return this.minDelayMs;
  }

  get maxDelay(): number {
    return this.maxDelayMs;
  }

  get overlapping(): boolean {
    return this.overlappingFlag;
  }

  onStartOfSpeech(_startedAt: number, overlapping = false): void {
    this.overlappingFlag = overlapping;
  }

  onEndOfSpeech(_endedAt: number, _interruption?: boolean): void {
    this.overlappingFlag = false;
  }

  onStartOfAgentSpeech(_startedAt: number): void {}

  onEndOfAgentSpeech(_endedAt: number): void {}
}

export class DynamicEndpointing extends BaseEndpointing {
  private readonly utterancePause: ExpFilter;
  private utteranceStartedAt?: number;
  private utteranceEndedAt?: number;
  private agentSpeechStartedAt?: number;
  private agentSpeechEndedAt?: number;
  private agentSpeaking = false;
  private speaking = false;

  constructor({ minDelay, maxDelay, alpha = 0.9 }: { minDelay: number; maxDelay: number; alpha?: number }) {
    super({ minDelay, maxDelay });
    this.utterancePause = new ExpFilter({ alpha, initial: minDelay, minVal: minDelay, maxVal: maxDelay });
  }

  override get minDelay(): number {
    return Math.min(this.utterancePause.value ?? this.minDelayMs, this.maxDelay);
  }

  get betweenUtteranceDelay(): number {
    if (this.utteranceStartedAt === undefined || this.utteranceEndedAt === undefined) return 0;
    return Math.max(0, this.utteranceStartedAt - this.utteranceEndedAt);
  }

  get betweenTurnDelay(): number {
    if (this.agentSpeechStartedAt === undefined || this.utteranceEndedAt === undefined) return 0;
    return Math.max(0, this.agentSpeechStartedAt - this.utteranceEndedAt);
  }

  get immediateInterruptionDelay(): [number, number] {
    if (this.utteranceStartedAt === undefined || this.agentSpeechStartedAt === undefined) return [0, 0];
    return [this.betweenTurnDelay, Math.abs(this.betweenUtteranceDelay - this.betweenTurnDelay)];
  }

  override onStartOfAgentSpeech(startedAt: number): void {
    if (
      !this.agentSpeaking &&
      this.speaking &&
      this.utteranceStartedAt !== undefined &&
      this.utteranceEndedAt !== undefined &&
      this.utteranceEndedAt < this.utteranceStartedAt
    ) {
      this.utteranceEndedAt = startedAt - 1;
    }
    this.agentSpeechStartedAt = startedAt;
    this.agentSpeechEndedAt = undefined;
    this.agentSpeaking = true;
    this.overlappingFlag = this.speaking;
  }

  override onEndOfAgentSpeech(endedAt: number): void {
    if (this.agentSpeaking) this.agentSpeechEndedAt = endedAt;
    this.agentSpeaking = false;
    this.overlappingFlag = false;
  }

  override onStartOfSpeech(startedAt: number, overlapping = false): void {
    if (this.overlappingFlag) return;
    this.utteranceStartedAt = startedAt;
    this.overlappingFlag = overlapping;
    this.speaking = true;
  }

  override onEndOfSpeech(endedAt: number, interruption?: boolean): void {
    if (interruption === false && this.overlappingFlag) {
      if (
        this.utteranceStartedAt === undefined ||
        this.agentSpeechStartedAt === undefined ||
        Math.abs(this.utteranceStartedAt - this.agentSpeechStartedAt) >= AGENT_SPEECH_LEADING_SILENCE_GRACE_PERIOD
      ) {
        this.overlappingFlag = false;
        this.speaking = false;
        this.utteranceStartedAt = undefined;
        this.utteranceEndedAt = undefined;
        return;
      }
    }

    const agentStillSpeaking = this.agentSpeechStartedAt !== undefined && this.agentSpeechEndedAt === undefined;
    const betweenUtteranceDelay = this.betweenUtteranceDelay;

    if (this.overlappingFlag || agentStillSpeaking) {
      const [turnDelay, interruptionDelay] = this.immediateInterruptionDelay;
      const isImmediateInterruption =
        interruptionDelay > 0 &&
        interruptionDelay <= this.minDelay &&
        turnDelay > 0 &&
        turnDelay <= this.maxDelay &&
        betweenUtteranceDelay > 0;
      if (isImmediateInterruption) this.utterancePause.apply(1, betweenUtteranceDelay);
    } else {
      const noAgentSpeechAroundPause = this.agentSpeechEndedAt === undefined && this.agentSpeechStartedAt === undefined;
      if (betweenUtteranceDelay > 0 && noAgentSpeechAroundPause) this.utterancePause.apply(1, betweenUtteranceDelay);
    }

    this.utteranceEndedAt = endedAt;
    if (!this.agentSpeaking) {
      this.agentSpeechStartedAt = undefined;
      this.agentSpeechEndedAt = undefined;
    }
    this.speaking = false;
    this.overlappingFlag = false;
  }

  override updateOptions({ minDelay, maxDelay, alpha }: { minDelay?: number; maxDelay?: number; alpha?: number }): void {
    if (minDelay !== undefined) {
      this.minDelayMs = minDelay;
      this.utterancePause.reset({ initial: minDelay, minVal: minDelay });
    }
    if (maxDelay !== undefined) {
      this.maxDelayMs = maxDelay;
      this.utterancePause.reset({ maxVal: maxDelay });
    }
    if (alpha !== undefined) this.utterancePause.reset({ alpha });
  }
}

export function createEndpointing(options: Partial<EndpointingOptions> = {}): BaseEndpointing {
  const resolved = { ...defaultEndpointingOptions, ...options };
  if (resolved.mode === "dynamic") {
    return new DynamicEndpointing({ minDelay: resolved.minDelay, maxDelay: resolved.maxDelay, alpha: resolved.alpha });
  }
  return new BaseEndpointing({ minDelay: resolved.minDelay, maxDelay: resolved.maxDelay });
}
