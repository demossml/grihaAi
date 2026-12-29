/** Shared live voice protocol v2/v3 (Griha PWA <-> API). */

export const LIVE_PROTOCOL_VERSION_V2 = 2;
export type LiveProtocolVersion = 2 | 3;
export function resolveLiveProtocolVersion(env: NodeJS.ProcessEnv = process.env): LiveProtocolVersion {
  return env.GRIHA_LIVE_PROTOCOL_VERSION?.trim() === "2" ? 2 : 3;
}
export const LIVE_PROTOCOL_VERSION: LiveProtocolVersion = resolveLiveProtocolVersion();
export const LIVE_SAMPLE_RATE = 16000;
export const LIVE_FRAME_MS = 20;
export const LIVE_FRAME_SAMPLES = 320;
export const LIVE_FRAME_BYTES = 640;
export const LIVE_BINARY_AUDIO_VERSION = 2;
export const LIVE_BINARY_AUDIO_HEADER_BYTES = 6;

export type DialogueMode = "chat" | "agent" | "auto";
export type LiveVoiceStatus =
  | "idle"
  | "connecting"
  | "listening"
  | "thinking"
  | "speaking"
  | "waiting_approval"
  | "reconnecting"
  | "error";
export type AgentState = "idle" | "listening" | "thinking" | "speaking" | "waiting_approval" | "reconnecting" | "error";
export type UserState = "listening" | "speaking" | "away";
export type LiveTurnStatus = "user_speaking" | "endpoint_pending" | "thinking" | "tool_running" | "waiting_approval" | "speaking" | "completed" | "cancelled" | "failed";
export type LiveInterruptionReason = "speech" | "stop_phrase" | "manual" | "backchannel";
export type LiveApprovalStatus = "pending" | "approved" | "rejected" | "expired" | "consumed" | "cancelled";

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
      mode?: "hands_free" | "push_to_talk" | "addressed";
    }
  | { type: "session.resume"; sessionId: string; lastSeq: number }
  | { type: "audio.chunk"; seq: number; pcm: string; sampleRate?: number }
  | { type: "audio.end"; seq?: number }
  | { type: "barge_in"; reason?: LiveInterruptionReason; seq?: number }
  | { type: "push_to_talk.start" }
  | { type: "push_to_talk.end" }
  | { type: "turn.commit"; utteranceId?: string }
  | { type: "turn.cancel"; reason?: string }
  | { type: "approval.decision"; approvalId: string; decision: "approve" | "reject" }
  | { type: "config.update"; mode?: "hands_free" | "push_to_talk" | "addressed"; bargeIn?: boolean; addressedSpeech?: boolean }
  | { type: "tts.played"; turnId: string; segmentId: string; seq: number; completed: boolean }
  | { type: "session.stop" }
  | { type: "ping" }
  | { type: "pong" };

export interface LiveServerEventMeta {
  v?: number;
  seq?: number;
  eventId?: string;
  sessionId?: string;
  ts?: string;
}

export interface LiveSessionFeatures {
  partial: boolean;
  tts: boolean;
  vad: boolean;
  binaryAudio?: boolean;
  bargeIn?: boolean;
  turnModel?: boolean;
  semanticTurn?: boolean;
  reconnect?: boolean;
  addressedSpeech?: boolean;
  echoMode?: "full" | "half";
}

export type LiveServerMessage =
  | ({
      type: "session.ready";
      sessionId: string;
      protocolVersion: number;
      audio: LiveAudioConfig;
      features: LiveSessionFeatures;
    } & LiveServerEventMeta)
  | ({ type: "session.resumed"; sessionId: string; lastSeq: number; replayed: number } & LiveServerEventMeta)
  | ({ type: "state"; status: LiveVoiceStatus; turnId?: string; generation?: number } & LiveServerEventMeta)
  | ({ type: "user_state"; state: UserState } & LiveServerEventMeta)
  | ({ type: "user_idle"; timeoutMs: number } & LiveServerEventMeta)
  | ({ type: "user_waiting"; timeoutMs: number } & LiveServerEventMeta)
  | ({
      type: "metrics";
      metrics: {
        speechStartMs?: number;
        endpointMs?: number;
        finalMs?: number;
        firstPartialMs?: number;
        firstTokenMs?: number;
        firstAudioMs?: number;
        interruptMs?: number;
        reconnectCount?: number;
      };
    } & LiveServerEventMeta)
  | ({ type: "audio.normalized"; seq: number; frames: number; bytes: number; sampleRate: number; channels: 1; format: "pcm_s16le" } & LiveServerEventMeta)
  | ({ type: "vad.speech_started" } & LiveServerEventMeta)
  | ({ type: "vad.speech_stopped" } & LiveServerEventMeta)
  | ({ type: "transcript.partial"; utteranceId: string; text: string } & LiveServerEventMeta)
  | ({ type: "transcript.final"; utteranceId: string; text: string; language?: string; confidence?: number } & LiveServerEventMeta)
  | ({ type: "endpoint"; utteranceId: string; decision?: "complete" | "incomplete_short" | "incomplete_long" } & LiveServerEventMeta)
  | ({ type: "turn.committed"; turnId: string; utteranceId: string; text?: string } & LiveServerEventMeta)
  | ({ type: "turn.ignored"; utteranceId: string; reason: string } & LiveServerEventMeta)
  | ({ type: "turn.created"; turnId: string; conversationId: string; mode: "turn" | "queue" | "steer" | "interrupt"; queued: boolean } & LiveServerEventMeta)
  | ({ type: "turn.cancelled"; turnId: string; reason: string } & LiveServerEventMeta)
  | ({ type: "turn.completed"; turnId: string; status: string } & LiveServerEventMeta)
  | ({ type: "assistant.output_part"; turnId: string; partId: string; kind: "text" | "reasoning" | "tool" | "artifact"; text?: string; data?: Record<string, unknown> } & LiveServerEventMeta)
  | ({ type: "assistant.filler"; turnId: string; text: string } & LiveServerEventMeta)
  | ({ type: "assistant.delta"; turnId: string; text: string } & LiveServerEventMeta)
  | ({ type: "assistant.completed"; turnId: string; text: string } & LiveServerEventMeta)
  | ({ type: "bot.interrupted"; turnId?: string; reason: LiveInterruptionReason; generation?: number } & LiveServerEventMeta)
  | ({ type: "bot.false_interruption"; turnId?: string; resumed: boolean } & LiveServerEventMeta)
  | ({ type: "tool.started"; turnId: string; toolCallId: string; name: string; argsSummary?: Record<string, unknown> } & LiveServerEventMeta)
  | ({ type: "tool.progress"; turnId: string; toolCallId?: string; name?: string; status: string; detail?: string } & LiveServerEventMeta)
  | ({ type: "tool.completed"; turnId: string; toolCallId?: string; name?: string; summary?: string; artifactId?: string } & LiveServerEventMeta)
  | ({ type: "tool.failed"; turnId: string; toolCallId?: string; name?: string; error: string } & LiveServerEventMeta)
  | ({ type: "approval.required"; turnId: string; approvalId: string; action: string; reason: string; risk?: string; expiresAt?: string } & LiveServerEventMeta)
  | ({ type: "approval.updated"; approvalId: string; status: LiveApprovalStatus; decidedBy?: string } & LiveServerEventMeta)
  | ({ type: "artifact.created"; turnId: string; artifactId: string; kind?: string; mime?: string; summary?: string; url?: string } & LiveServerEventMeta)
  | ({ type: "tts.chunk"; turnId: string; segmentId: string; seq: number; generation?: number; mime: string; audio: string; text?: string } & LiveServerEventMeta)
  | ({ type: "tts.stop"; reason: "barge_in" | "turn_cancelled" | "session_closed"; generation?: number } & LiveServerEventMeta)
  | ({ type: "tts.done"; turnId?: string; generation: number } & LiveServerEventMeta)
  | ({ type: "error"; code: string; message?: string; retryable?: boolean } & LiveServerEventMeta)
  | ({ type: "session.closed"; reason: string; recoverable?: boolean } & LiveServerEventMeta)
  | ({ type: "ping" } & LiveServerEventMeta)
  | ({ type: "pong" } & LiveServerEventMeta);

export class LiveProtocolError extends Error {
  readonly code: string;
  constructor(code: string, message?: string) {
    super(message ?? code);
    this.name = "LiveProtocolError";
    this.code = code;
  }
}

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
  if (format !== "pcm_s16le") throw new LiveProtocolError("unsupported_audio_format", "only pcm_s16le is supported by the live ingress");
  if (!Number.isInteger(sampleRate) || sampleRate < 8000 || sampleRate > 48_000) throw new LiveProtocolError("invalid_audio_config", "sampleRate must be between 8000 and 48000");
  if (channels !== 1) throw new LiveProtocolError("invalid_audio_config", "only mono audio is supported");
  if (!Number.isFinite(frameMs) || frameMs < 10 || frameMs > 100) throw new LiveProtocolError("invalid_audio_config", "frameMs must be between 10 and 100");
  return { format, sampleRate, channels: 1, frameMs: Math.floor(frameMs) };
}

/** Runtime validation for client -> server messages (v2 and v3). */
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
  const nonNegInt = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0;
  switch (message.type) {
    case "session.start": {
      const audio = message.audio && typeof message.audio === "object" && !Array.isArray(message.audio) ? (message.audio as Partial<LiveAudioConfig>) : undefined;
      const dialogueMode = message.dialogueMode === "chat" || message.dialogueMode === "agent" || message.dialogueMode === "auto" ? message.dialogueMode : undefined;
      const clientFeatures = message.clientFeatures && typeof message.clientFeatures === "object" && !Array.isArray(message.clientFeatures) ? (message.clientFeatures as Record<string, unknown>) : undefined;
      const mode = message.mode === "hands_free" || message.mode === "push_to_talk" || message.mode === "addressed" ? message.mode : undefined;
      return {
        type: "session.start",
        ...(typeof message.protocolVersion === "number" && Number.isInteger(message.protocolVersion) ? { protocolVersion: message.protocolVersion } : {}),
        ...(typeof message.conversationId === "string" && message.conversationId ? { conversationId: message.conversationId.slice(0, 120) } : {}),
        ...(dialogueMode ? { dialogueMode } : {}),
        ...(audio ? { audio } : {}),
        ...(mode ? { mode } : {}),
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
    case "session.resume": {
      if (typeof message.sessionId !== "string" || !message.sessionId) throw new LiveProtocolError("invalid_session_resume", "sessionId required");
      if (!nonNegInt(message.lastSeq)) throw new LiveProtocolError("invalid_session_resume", "lastSeq must be a non-negative integer");
      return { type: "session.resume", sessionId: message.sessionId.slice(0, 120), lastSeq: message.lastSeq };
    }
    case "audio.chunk": {
      if (!nonNegInt(message.seq)) throw new LiveProtocolError("invalid_sequence", "audio.chunk requires a non-negative integer seq");
      if (typeof message.pcm !== "string") throw new LiveProtocolError("invalid_audio_chunk", "audio.chunk requires pcm base64");
      return { type: "audio.chunk", seq: message.seq, pcm: message.pcm, ...(typeof message.sampleRate === "number" ? { sampleRate: message.sampleRate } : {}) };
    }
    case "audio.end":
      return { type: "audio.end", ...(nonNegInt(message.seq) ? { seq: message.seq } : {}) };
    case "barge_in": {
      const reason = message.reason === "speech" || message.reason === "stop_phrase" || message.reason === "manual" || message.reason === "backchannel" ? message.reason : undefined;
      return { type: "barge_in", ...(reason ? { reason } : {}), ...(nonNegInt(message.seq) ? { seq: message.seq } : {}) };
    }
    case "push_to_talk.start":
      return { type: "push_to_talk.start" };
    case "push_to_talk.end":
      return { type: "push_to_talk.end" };
    case "turn.commit":
      return { type: "turn.commit", ...(typeof message.utteranceId === "string" && message.utteranceId ? { utteranceId: message.utteranceId.slice(0, 120) } : {}) };
    case "turn.cancel":
      return { type: "turn.cancel", ...(typeof message.reason === "string" && message.reason ? { reason: message.reason.slice(0, 120) } : {}) };
    case "approval.decision": {
      if (typeof message.approvalId !== "string" || !message.approvalId) throw new LiveProtocolError("invalid_approval_decision", "approvalId required");
      if (message.decision !== "approve" && message.decision !== "reject") throw new LiveProtocolError("invalid_approval_decision", "decision must be approve or reject");
      return { type: "approval.decision", approvalId: message.approvalId.slice(0, 160), decision: message.decision };
    }
    case "config.update": {
      const mode = message.mode === "hands_free" || message.mode === "push_to_talk" || message.mode === "addressed" ? message.mode : undefined;
      return {
        type: "config.update",
        ...(mode ? { mode } : {}),
        ...(typeof message.bargeIn === "boolean" ? { bargeIn: message.bargeIn } : {}),
        ...(typeof message.addressedSpeech === "boolean" ? { addressedSpeech: message.addressedSpeech } : {}),
      };
    }
    case "tts.played": {
      if (typeof message.turnId !== "string" || typeof message.segmentId !== "string") throw new LiveProtocolError("invalid_tts_played", "tts.played requires turnId and segmentId");
      if (!nonNegInt(message.seq)) throw new LiveProtocolError("invalid_tts_played", "tts.played requires non-negative integer seq");
      return { type: "tts.played", turnId: message.turnId.slice(0, 120), segmentId: message.segmentId.slice(0, 160), seq: message.seq, completed: message.completed === true };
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
