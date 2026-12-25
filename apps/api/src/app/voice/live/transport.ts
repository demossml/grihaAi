export interface LiveTransportConfig {
  transport: "ws" | "webrtc";
  webrtc: boolean;
  turnDetection: {
    silenceMs: number;
    minSpeechMs: number;
    semantic: boolean;
  };
  bargeIn: boolean;
  maxFrameBytes: number;
}

export interface VoiceTurnMetrics {
  speechMs: number;
  silentMs: number;
  interruptions: number;
  turns: number;
}

export class VoiceTurnState {
  private speechStartedAt: number | null = null;
  private lastSpeechAt: number | null = null;
  private metricsState: VoiceTurnMetrics = { speechMs: 0, silentMs: 0, interruptions: 0, turns: 0 };

  constructor(private readonly config: Pick<LiveTransportConfig, "turnDetection">) {}

  onSpeechFrame(now: number): void {
    if (this.speechStartedAt === null) this.speechStartedAt = now;
    this.lastSpeechAt = now;
  }

  onSilenceFrame(now: number): { turnEnded: boolean; speechMs: number; silenceMs: number } {
    if (this.speechStartedAt === null || this.lastSpeechAt === null) {
      this.metricsState.silentMs += 20;
      return { turnEnded: false, speechMs: 0, silenceMs: 20 };
    }
    const speechMs = this.lastSpeechAt - this.speechStartedAt;
    const silenceMs = now - this.lastSpeechAt;
    this.metricsState.silentMs += 20;
    const minSpeechOk = speechMs >= this.config.turnDetection.minSpeechMs;
    const turnEnded = minSpeechOk && silenceMs >= this.config.turnDetection.silenceMs;
    if (turnEnded) {
      this.metricsState.speechMs += speechMs;
      this.metricsState.turns += 1;
      this.speechStartedAt = null;
      this.lastSpeechAt = null;
    }
    return { turnEnded, speechMs, silenceMs };
  }

  onInterrupt(): void {
    this.metricsState.interruptions += 1;
    this.speechStartedAt = null;
    this.lastSpeechAt = null;
  }

  metrics(): VoiceTurnMetrics {
    return { ...this.metricsState };
  }
}

export function resolveLiveTransportConfig(env: NodeJS.ProcessEnv = process.env): LiveTransportConfig {
  const requested = (env.GRIHA_VOICE_TRANSPORT ?? "ws").trim().toLowerCase();
  const resolved = requested === "auto" ? (env.GRIHA_WEBRTC_ENABLED === "1" ? "webrtc" : "ws") : requested;
  if (resolved !== "ws" && resolved !== "webrtc") throw new Error("live_voice_transport_unsupported");
  const numberEnv = (name: string, fallback: number, min: number, max: number): number => {
    const text = env[name];
    if (text === undefined || text.trim() === "") return fallback;
    const raw = Number(text);
    return Number.isFinite(raw) ? Math.min(max, Math.max(min, Math.trunc(raw))) : fallback;
  };
  return {
    transport: resolved,
    webrtc: resolved === "webrtc",
    turnDetection: {
      silenceMs: numberEnv("GRIHA_VOICE_TURN_SILENCE_MS", 700, 200, 3000),
      minSpeechMs: numberEnv("GRIHA_VOICE_MIN_SPEECH_MS", 180, 50, 1500),
      semantic: env.GRIHA_VOICE_SEMANTIC_TURN !== "0",
    },
    bargeIn: env.GRIHA_VOICE_BARGE_IN !== "0",
    maxFrameBytes: numberEnv("GRIHA_VOICE_MAX_FRAME_BYTES", 65_536, 4096, 262_144),
  };
}
