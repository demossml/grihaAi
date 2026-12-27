import {
  LIVE_FRAME_BYTES,
  LIVE_FRAME_MS,
  LIVE_SAMPLE_RATE,
  LiveProtocolError,
  decodeLiveBase64,
} from "./protocol.js";

export interface AudioNormalizeResult {
  frames: number;
  bytes: number;
}

export interface VadConfig {
  speechThreshold: number;
  minSpeechMs: number;
  endpointSilenceMs: number;
  minUtteranceMs: number;
  maxUtteranceMs: number;
  preRollMs: number;
  postRollMs: number;
  partialIntervalMs: number;
  noiseFloorMultiplier: number;
  noiseFloorMax: number;
}

export const DEFAULT_VAD_CONFIG: VadConfig = {
  speechThreshold: 0.035,
  minSpeechMs: 180,
  endpointSilenceMs: 800,
  minUtteranceMs: 250,
  maxUtteranceMs: 60_000,
  preRollMs: 300,
  postRollMs: 250,
  partialIntervalMs: 500,
  noiseFloorMultiplier: 2.5,
  noiseFloorMax: 0.08,
};

/** Environment overrides for the live VAD; explicit constructor config still wins. */
export function resolveLiveVadConfig(env: NodeJS.ProcessEnv = process.env): Partial<VadConfig> {
  const numberEnv = (names: string[], fallback: number, min: number, max: number, integer = false): number => {
    for (const name of names) {
      const raw = env[name];
      if (raw === undefined || raw.trim() === "") continue;
      const value = Number(raw);
      if (Number.isFinite(value)) {
        const bounded = Math.min(max, Math.max(min, value));
        return integer ? Math.floor(bounded) : bounded;
      }
    }
    return fallback;
  };
  return {
    speechThreshold: numberEnv(["GRIHA_LIVE_VAD_SPEECH_THRESHOLD"], DEFAULT_VAD_CONFIG.speechThreshold, 0.005, 0.5),
    minSpeechMs: numberEnv(["GRIHA_LIVE_VAD_MIN_SPEECH_MS", "GRIHA_VOICE_MIN_SPEECH_MS"], DEFAULT_VAD_CONFIG.minSpeechMs, 40, 1000, true),
    endpointSilenceMs: numberEnv(["GRIHA_LIVE_VAD_ENDPOINT_MS", "GRIHA_VOICE_TURN_SILENCE_MS"], DEFAULT_VAD_CONFIG.endpointSilenceMs, 300, 3000, true),
    minUtteranceMs: numberEnv(["GRIHA_LIVE_VAD_MIN_UTTERANCE_MS"], DEFAULT_VAD_CONFIG.minUtteranceMs, 50, 5000, true),
    partialIntervalMs: numberEnv(["GRIHA_LIVE_VAD_PARTIAL_INTERVAL_MS"], DEFAULT_VAD_CONFIG.partialIntervalMs, 100, 5000, true),
    noiseFloorMultiplier: numberEnv(["GRIHA_LIVE_VAD_NOISE_MULTIPLIER"], DEFAULT_VAD_CONFIG.noiseFloorMultiplier, 1, 10),
    noiseFloorMax: numberEnv(["GRIHA_LIVE_VAD_NOISE_FLOOR_MAX"], DEFAULT_VAD_CONFIG.noiseFloorMax, 0.01, 1),
  };
}

export function pcm16Rms(frame: Buffer): number {
  if (frame.length < 2) return 0;
  let sum = 0;
  const samples = Math.floor(frame.length / 2);
  for (let i = 0; i < samples; i++) {
    const sample = frame.readInt16LE(i * 2) / 32768;
    sum += sample * sample;
  }
  return Math.sqrt(sum / samples);
}

function resamplePcm16To16k(pcm: Buffer, inputSampleRate: number): Buffer {
  if (inputSampleRate === LIVE_SAMPLE_RATE) return pcm;
  const inSamples = Math.floor(pcm.length / 2);
  if (inSamples === 0) return Buffer.alloc(0);
  const ratio = inputSampleRate / LIVE_SAMPLE_RATE;
  const outSamples = Math.max(1, Math.floor(inSamples / ratio));
  const out = Buffer.alloc(outSamples * 2);
  for (let i = 0; i < outSamples; i++) {
    const position = i * ratio;
    const index = Math.floor(position);
    const fraction = position - index;
    const current = pcm.readInt16LE(Math.min(index, inSamples - 1) * 2);
    const next = pcm.readInt16LE(Math.min(index + 1, inSamples - 1) * 2);
    const value = Math.max(-32768, Math.min(32767, Math.round(current + (next - current) * fraction)));
    out.writeInt16LE(value, i * 2);
  }
  return out;
}

/**
 * Normalizes incoming client audio chunks into canonical 20 ms / 16 kHz / mono PCM16LE frames.
 * The rest of the live pipeline only ever sees these normalized frames.
 */
export class PcmNormalizer {
  private remainder = Buffer.alloc(0);
  private readonly sampleRate: number;
  private readonly onFrame: (frame: Buffer) => void;

  constructor(sampleRate: number, onFrame: (frame: Buffer) => void) {
    this.sampleRate = sampleRate;
    this.onFrame = onFrame;
  }

  pushBase64(pcmBase64: string, chunkSampleRate?: number): AudioNormalizeResult {
    const raw = decodeLiveBase64(pcmBase64);
    if (raw.length % 2 !== 0) {
      throw new LiveProtocolError("invalid_audio_chunk", "PCM16LE chunk must have an even byte length");
    }
    const sourceRate = chunkSampleRate ?? this.sampleRate;
    const normalized = resamplePcm16To16k(raw, sourceRate);
    const combined = this.remainder.length > 0 ? Buffer.concat([this.remainder, normalized]) : normalized;
    let offset = 0;
    let frames = 0;
    while (combined.length - offset >= LIVE_FRAME_BYTES) {
      const frame = Buffer.from(combined.subarray(offset, offset + LIVE_FRAME_BYTES));
      offset += LIVE_FRAME_BYTES;
      frames++;
      this.onFrame(frame);
    }
    this.remainder = Buffer.from(combined.subarray(offset));
    return { frames, bytes: normalized.length };
  }

  pendingBytes(): number {
    return this.remainder.length;
  }

  reset(): void {
    this.remainder = Buffer.alloc(0);
  }
}

export interface VadCallbacks {
  onSpeechDetected: () => void;
  onUtteranceStart: (utteranceId: string, frame: Buffer) => void;
  onFrame: (utteranceId: string, frame: Buffer) => void;
  onPartial: (utteranceId: string) => void;
  onUtteranceEnd: (utteranceId: string, pcm: Buffer, durationMs: number) => void;
  onUtteranceDropped?: (utteranceId: string) => void;
}

/**
 * Server-side energy VAD with pre-roll, endpoint silence and long-utterance cut.
 * Frames are always canonical 20 ms / 16 kHz / mono PCM16LE.
 */
export class VadSegmenter {
  private readonly config: VadConfig;
  private readonly callbacks: VadCallbacks;
  private readonly now: () => number;
  private readonly preRollFrames: number;
  private readonly minSpeechFrames: number;
  private endpointSilenceFrames: number;
  private readonly maxUtteranceFrames: number;
  private readonly partialIntervalFrames: number;

  private preRoll: Buffer[] = [];
  private candidate: Buffer[] = [];
  private candidateSpeechFrames = 0;
  private active = false;
  private activeFrames: Buffer[] = [];
  private speechFrames = 0;
  private silenceFrames = 0;
  private utteranceId: string | null = null;
  private sequence = 0;
  private lastPartialFrame = 0;
  private noiseFloor = 0;

  constructor(config: Partial<VadConfig>, callbacks: VadCallbacks, now: () => number = () => Date.now()) {
    this.config = { ...DEFAULT_VAD_CONFIG, ...config };
    this.callbacks = callbacks;
    this.now = now;
    this.preRollFrames = Math.ceil(this.config.preRollMs / LIVE_FRAME_MS);
    this.minSpeechFrames = Math.ceil(this.config.minSpeechMs / LIVE_FRAME_MS);
    this.endpointSilenceFrames = Math.ceil(this.config.endpointSilenceMs / LIVE_FRAME_MS);
    this.maxUtteranceFrames = Math.ceil(this.config.maxUtteranceMs / LIVE_FRAME_MS);
    this.partialIntervalFrames = Math.max(1, Math.ceil(this.config.partialIntervalMs / LIVE_FRAME_MS));
  }

  pushFrame(frame: Buffer): void {
    const rms = pcm16Rms(frame);
    const threshold = Math.max(this.config.speechThreshold, Math.min(this.config.noiseFloorMax, this.noiseFloor * this.config.noiseFloorMultiplier));
    const speech = rms >= threshold;
    if (!speech && !this.active) {
      this.noiseFloor = this.noiseFloor === 0 ? rms : this.noiseFloor * 0.95 + rms * 0.05;
    }
    if (!this.active) {
      if (!speech) {
        this.preRoll.push(frame);
        if (this.preRoll.length > this.preRollFrames) this.preRoll.shift();
        this.candidate = [];
        this.candidateSpeechFrames = 0;
        return;
      }
      this.candidate.push(frame);
      this.candidateSpeechFrames++;
      if (this.candidateSpeechFrames < this.minSpeechFrames) return;

      this.active = true;
      this.callbacks.onSpeechDetected();
      this.sequence++;
      this.utteranceId = `u_${this.sequence}_${this.now().toString(36)}`;
      this.activeFrames = [...this.preRoll, ...this.candidate];
      this.preRoll = [];
      this.candidate = [];
      this.candidateSpeechFrames = 0;
      this.speechFrames = this.activeFrames.length;
      this.silenceFrames = 0;
      this.lastPartialFrame = 0;
      const first = this.activeFrames[0]!;
      this.callbacks.onUtteranceStart(this.utteranceId, first);
      for (let i = 1; i < this.activeFrames.length; i++) {
        this.callbacks.onFrame(this.utteranceId, this.activeFrames[i]!);
      }
      return;
    }

    const utteranceId = this.utteranceId!;
    this.activeFrames.push(frame);
    this.callbacks.onFrame(utteranceId, frame);
    if (speech) {
      this.speechFrames++;
      this.silenceFrames = 0;
    } else {
      this.silenceFrames++;
    }

    if (this.activeFrames.length >= this.maxUtteranceFrames) {
      this.finalize();
      return;
    }
    if (this.silenceFrames >= this.endpointSilenceFrames) {
      this.finalize();
      return;
    }
    if (
      this.speechFrames >= this.minSpeechFrames &&
      this.activeFrames.length - this.lastPartialFrame >= this.partialIntervalFrames
    ) {
      this.lastPartialFrame = this.activeFrames.length;
      this.callbacks.onPartial(utteranceId);
    }
  }

  isActive(): boolean {
    return this.active;
  }

  currentNoiseFloor(): number {
    return this.noiseFloor;
  }

  setEndpointSilenceMs(ms: number): void {
    const bounded = Math.max(100, Math.min(5000, Math.floor(ms)));
    this.endpointSilenceFrames = Math.max(1, Math.ceil(bounded / LIVE_FRAME_MS));
  }

  activeUtteranceId(): string | null {
    return this.active ? this.utteranceId : null;
  }

  private finalize(): void {
    if (!this.active || !this.utteranceId) return;
    const utteranceId = this.utteranceId;
    const frames = this.activeFrames;
    const durationMs = frames.length * LIVE_FRAME_MS;
    this.active = false;
    this.utteranceId = null;
    this.activeFrames = [];
    this.speechFrames = 0;
    this.silenceFrames = 0;
    this.lastPartialFrame = 0;
    this.preRoll = [];
    this.candidate = [];
    this.candidateSpeechFrames = 0;
    if (durationMs >= this.config.minUtteranceMs) {
      this.callbacks.onUtteranceEnd(utteranceId, Buffer.concat(frames), durationMs);
    } else {
      this.callbacks.onUtteranceDropped?.(utteranceId);
    }
  }
}
