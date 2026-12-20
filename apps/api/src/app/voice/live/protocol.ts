import type { DialogueMode } from "@griha/secretary-core";

export const LIVE_PROTOCOL_VERSION = 1;
export const LIVE_SAMPLE_RATE = 16000;
export const LIVE_FRAME_MS = 20;
export const LIVE_FRAME_SAMPLES = 320;
export const LIVE_FRAME_BYTES = 640;

export interface LiveAudioConfig {
  format: "pcm_s16le";
  sampleRate: number;
  channels: 1;
  frameMs: number;
}

export const DEFAULT_LIVE_AUDIO_CONFIG: LiveAudioConfig = {
  format: "pcm_s16le",
  sampleRate: LIVE_SAMPLE_RATE,
  channels: 1,
  frameMs: LIVE_FRAME_MS,
};

export type LiveClientMessage =
  | {
      type: "session.start";
      conversationId?: string;
      dialogueMode?: DialogueMode;
      audio?: Partial<LiveAudioConfig>;
    }
  | { type: "audio.chunk"; seq: number; pcm: string; sampleRate?: number }
  | { type: "audio.end"; seq?: number }
  | { type: "barge_in" }
  | { type: "session.stop" }
  | { type: "ping" };

export type LiveServerMessage =
  | {
      type: "session.ready";
      sessionId: string;
      protocolVersion: number;
      audio: LiveAudioConfig;
      features: { partial: boolean; tts: boolean; vad: boolean };
    }
  | { type: "audio.normalized"; seq: number; frames: number; bytes: number; sampleRate: number; channels: 1; format: "pcm_s16le" }
  | { type: "transcript.partial"; utteranceId: string; text: string }
  | { type: "transcript.final"; utteranceId: string; text: string; language?: string; confidence?: number }
  | { type: "endpoint"; utteranceId: string }
  | { type: "turn.created"; turnId: string; conversationId: string; mode: "turn" | "queue" | "steer" | "interrupt"; queued: boolean }
  | { type: "assistant.filler"; turnId: string; text: string }
  | { type: "assistant.delta"; turnId: string; text: string }
  | { type: "assistant.completed"; turnId: string; text: string }
  | { type: "tts.chunk"; turnId: string; segmentId: string; seq: number; mime: string; audio: string }
  | { type: "tts.stop"; reason: "barge_in" | "turn_cancelled" | "session_closed" }
  | { type: "error"; code: string; message?: string; retryable?: boolean }
  | { type: "session.closed"; reason: string }
  | { type: "pong" };

export class LiveProtocolError extends Error {
  readonly code: string;

  constructor(code: string, message?: string) {
    super(message ?? code);
    this.name = "LiveProtocolError";
    this.code = code;
  }
}

export function encodeLiveBase64(data: Uint8Array | Buffer): string {
  return Buffer.from(data).toString("base64");
}

export function decodeLiveBase64(raw: unknown): Buffer {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 220_000) {
    throw new LiveProtocolError("invalid_audio_chunk", "audio chunk must be a non-empty base64 string under 220000 chars");
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) {
    throw new LiveProtocolError("invalid_audio_chunk", "audio chunk is not valid base64");
  }
  return Buffer.from(raw, "base64");
}

export function parseLiveAudioConfig(raw: Partial<LiveAudioConfig> | undefined): LiveAudioConfig {
  const format = raw?.format ?? DEFAULT_LIVE_AUDIO_CONFIG.format;
  const sampleRate = raw?.sampleRate ?? DEFAULT_LIVE_AUDIO_CONFIG.sampleRate;
  const channels = raw?.channels ?? DEFAULT_LIVE_AUDIO_CONFIG.channels;
  const frameMs = raw?.frameMs ?? DEFAULT_LIVE_AUDIO_CONFIG.frameMs;
  if (format !== "pcm_s16le") {
    throw new LiveProtocolError("unsupported_audio_format", "only pcm_s16le is supported by the live ingress");
  }
  if (!Number.isInteger(sampleRate) || sampleRate < 8000 || sampleRate > 48_000) {
    throw new LiveProtocolError("invalid_audio_config", "sampleRate must be an integer between 8000 and 48000");
  }
  if (channels !== 1) {
    throw new LiveProtocolError("invalid_audio_config", "only mono audio is supported");
  }
  if (!Number.isFinite(frameMs) || frameMs < 10 || frameMs > 100) {
    throw new LiveProtocolError("invalid_audio_config", "frameMs must be between 10 and 100");
  }
  return { format, sampleRate, channels: 1, frameMs: Math.floor(frameMs) };
}

export function parseLiveClientMessage(raw: string): LiveClientMessage {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new LiveProtocolError("invalid_json", "message is not valid JSON");
  }
  if (!parsed || typeof parsed !== "object" || !("type" in parsed) || typeof parsed.type !== "string") {
    throw new LiveProtocolError("invalid_message", "message must be an object with type");
  }
  const message = parsed as Record<string, unknown>;
  switch (message.type) {
    case "session.start": {
      const audio =
        message.audio && typeof message.audio === "object" && !Array.isArray(message.audio)
          ? (message.audio as Partial<LiveAudioConfig>)
          : undefined;
      const dialogueMode =
        message.dialogueMode === "chat" || message.dialogueMode === "agent" || message.dialogueMode === "auto"
          ? message.dialogueMode
          : undefined;
      return {
        type: "session.start",
        ...(typeof message.conversationId === "string" && message.conversationId ? { conversationId: message.conversationId.slice(0, 120) } : {}),
        ...(dialogueMode ? { dialogueMode } : {}),
        ...(audio ? { audio } : {}),
      };
    }
    case "audio.chunk": {
      if (typeof message.seq !== "number" || !Number.isInteger(message.seq) || message.seq < 0) {
        throw new LiveProtocolError("invalid_sequence", "audio.chunk requires a non-negative integer seq");
      }
      if (typeof message.pcm !== "string") {
        throw new LiveProtocolError("invalid_audio_chunk", "audio.chunk requires pcm base64");
      }
      return {
        type: "audio.chunk",
        seq: message.seq,
        pcm: message.pcm,
        ...(typeof message.sampleRate === "number" ? { sampleRate: message.sampleRate } : {}),
      };
    }
    case "audio.end":
      return { type: "audio.end", ...(typeof message.seq === "number" ? { seq: message.seq } : {}) };
    case "barge_in":
      return { type: "barge_in" };
    case "session.stop":
      return { type: "session.stop" };
    case "ping":
      return { type: "ping" };
    default:
      throw new LiveProtocolError("unknown_message", `unknown message type: ${String(message.type)}`);
  }
}
