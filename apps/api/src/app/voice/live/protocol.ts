import type { DialogueMode } from "@griha/secretary-core";

export const LIVE_PROTOCOL_VERSION = 2;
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
      protocolVersion?: number;
      conversationId?: string;
      dialogueMode?: DialogueMode;
      audio?: Partial<LiveAudioConfig>;
      clientFeatures?: { localVad?: boolean; bargeIn?: boolean; binaryAudio?: boolean };
    }
  | { type: "audio.chunk"; seq: number; pcm: string; sampleRate?: number }
  | { type: "audio.end"; seq?: number }
  | { type: "barge_in"; reason?: "speech" | "stop_phrase" | "manual"; seq?: number }
  | { type: "tts.played"; turnId: string; segmentId: string; seq: number; completed: boolean }
  | { type: "session.stop" }
  | { type: "ping" }
  | { type: "pong" };

export type LiveServerMessage =
  | {
      type: "session.ready";
      sessionId: string;
      protocolVersion: number;
      audio: LiveAudioConfig;
      features: {
        partial: boolean;
        tts: boolean;
        vad: boolean;
        binaryAudio?: boolean;
        bargeIn?: boolean;
        turnModel?: boolean;
        echoMode?: "full" | "half";
      };
    }
  | { type: "state"; status: "idle" | "listening" | "thinking" | "speaking" | "reconnecting"; turnId?: string }
  | {
      type: "metrics";
      metrics: {
        speechStartMs?: number;
        endpointMs?: number;
        finalMs?: number;
        firstPartialMs?: number;
        firstTokenMs?: number;
        firstAudioMs?: number;
        interruptMs?: number;
      };
    }
  | { type: "audio.normalized"; seq: number; frames: number; bytes: number; sampleRate: number; channels: 1; format: "pcm_s16le" }
  | { type: "transcript.partial"; utteranceId: string; text: string }
  | { type: "transcript.final"; utteranceId: string; text: string; language?: string; confidence?: number }
  | { type: "endpoint"; utteranceId: string }
  | { type: "turn.created"; turnId: string; conversationId: string; mode: "turn" | "queue" | "steer" | "interrupt"; queued: boolean }
  | { type: "assistant.filler"; turnId: string; text: string }
  | { type: "assistant.delta"; turnId: string; text: string }
  | { type: "assistant.completed"; turnId: string; text: string }
  | { type: "tts.chunk"; turnId: string; segmentId: string; seq: number; generation?: number; mime: string; audio: string; text?: string }
  | { type: "tts.stop"; reason: "barge_in" | "turn_cancelled" | "session_closed"; generation?: number }
  | { type: "tts.done"; turnId?: string; generation: number }
  | { type: "error"; code: string; message?: string; retryable?: boolean }
  | { type: "session.closed"; reason: string }
  | { type: "ping" }
  | { type: "pong" };

export const LIVE_BINARY_AUDIO_VERSION = 2;
export const LIVE_BINARY_AUDIO_HEADER_BYTES = 6;

/** v2 binary audio frame: [version=2][seq u32 LE][flags u8][pcm16le...]. */
export function encodeLiveAudioFrame(seq: number, pcm: Buffer | Uint8Array, flags = 0): Buffer {
  const body = Buffer.from(pcm);
  if (body.length === 0 || body.length % 2 !== 0) throw new LiveProtocolError("invalid_audio_chunk", "PCM16LE must have non-zero even byte length");
  const frame = Buffer.alloc(LIVE_BINARY_AUDIO_HEADER_BYTES + body.length);
  frame[0] = LIVE_BINARY_AUDIO_VERSION;
  frame.writeUInt32LE(seq >>> 0, 1);
  frame[5] = flags & 0xff;
  body.copy(frame, LIVE_BINARY_AUDIO_HEADER_BYTES);
  return frame;
}

export function decodeLiveAudioFrame(raw: Buffer): { seq: number; pcm: Buffer; flags: number } {
  if (raw.length < LIVE_BINARY_AUDIO_HEADER_BYTES + 2) throw new LiveProtocolError("invalid_audio_chunk", "binary audio frame is too short");
  if (raw[0] !== LIVE_BINARY_AUDIO_VERSION) throw new LiveProtocolError("unsupported_audio_version", "unsupported binary audio version");
  const seq = raw.readUInt32LE(1);
  const flags = raw[5] ?? 0;
  const pcm = raw.subarray(LIVE_BINARY_AUDIO_HEADER_BYTES);
  if (pcm.length % 2 !== 0) throw new LiveProtocolError("invalid_audio_chunk", "binary audio PCM16LE must have even byte length");
  return { seq, pcm, flags };
}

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
      const clientFeatures =
        message.clientFeatures && typeof message.clientFeatures === "object" && !Array.isArray(message.clientFeatures)
          ? (message.clientFeatures as Record<string, unknown>)
          : undefined;
      return {
        type: "session.start",
        ...(typeof message.protocolVersion === "number" && Number.isInteger(message.protocolVersion) ? { protocolVersion: message.protocolVersion } : {}),
        ...(typeof message.conversationId === "string" && message.conversationId ? { conversationId: message.conversationId.slice(0, 120) } : {}),
        ...(dialogueMode ? { dialogueMode } : {}),
        ...(audio ? { audio } : {}),
        ...(clientFeatures
          ? {
              clientFeatures: {
                ...(clientFeatures.localVad === true ? { localVad: true } : {}),
                ...(clientFeatures.bargeIn === true ? { bargeIn: true } : {}),
                ...(clientFeatures.binaryAudio === true ? { binaryAudio: true } : {}),
              },
            }
          : {}),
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
    case "barge_in": {
      const reason =
        message.reason === "speech" || message.reason === "stop_phrase" || message.reason === "manual"
          ? message.reason
          : undefined;
      return {
        type: "barge_in",
        ...(reason ? { reason } : {}),
        ...(typeof message.seq === "number" && Number.isInteger(message.seq) ? { seq: message.seq } : {}),
      };
    }
    case "tts.played": {
      if (typeof message.turnId !== "string" || typeof message.segmentId !== "string") {
        throw new LiveProtocolError("invalid_tts_played", "tts.played requires turnId and segmentId");
      }
      if (typeof message.seq !== "number" || !Number.isInteger(message.seq) || message.seq < 0) {
        throw new LiveProtocolError("invalid_tts_played", "tts.played requires non-negative integer seq");
      }
      return {
        type: "tts.played",
        turnId: message.turnId.slice(0, 120),
        segmentId: message.segmentId.slice(0, 160),
        seq: message.seq,
        completed: message.completed === true,
      };
    }
    case "session.stop":
      return { type: "session.stop" };
    case "ping":
      return { type: "ping" };
    case "pong":
      return { type: "pong" };
    default:
      throw new LiveProtocolError("unknown_message", `unknown message type: ${String(message.type)}`);
  }
}
