import { randomUUID } from "node:crypto";
import type { DialogueMode, Turn, User } from "@griha/secretary-core";
import type { SecretaryStore } from "@griha/secretary-data";
import type { StreamingTtsProvider, TtsProvider } from "@griha/tts";
import {
  LIVE_PROTOCOL_VERSION,
  LIVE_PROTOCOL_VERSION_V2,
  LIVE_SAMPLE_RATE,
  LiveProtocolError,
  parseLiveAudioConfig,
  type LiveAudioConfig,
  type LiveClientMessage,
  type LiveServerMessage,
} from "./protocol.js";
import { PcmNormalizer, VadSegmenter, resolveLiveVadConfig, type VadConfig } from "./audio.js";
import type { FinalTranscript, StreamingSttProvider, StreamingSttSession } from "./streaming-stt.js";
import { TurnController, resolveLiveTurnOptions, STOP_PHRASE } from "./turn/index.js";
import { LiveDiagnostics, sanitizeString } from "./diagnostics.js";
import type { EvolutionSink } from "@griha/core";

export interface LiveVoiceSessionOptions {
  sessionId: string;
  store: SecretaryStore;
  user: User;
  stt: StreamingSttProvider;
  tts?: TtsProvider;
  send: (message: LiveServerMessage) => void;
  onClose?: (reason: string) => void;
  vad?: Partial<VadConfig>;
  now?: () => Date;
  transport?: "ws" | "webrtc";
  initialEventSeq?: number;
  diagnostics?: LiveDiagnostics;
  evolutionSink?: EvolutionSink;
}

function splitTtsChunks(input: string): { chunks: string[]; rest: string } {
  const envMax = Number(process.env.GRIHA_LIVE_TTS_CHUNK_CHARS ?? "");
  const maxChars = Number.isFinite(envMax) && envMax >= 60 ? Math.min(500, Math.floor(envMax)) : 160;
  const chunks: string[] = [];
  let rest = input;
  while (rest.length > 0) {
    const sentence = /[.!?…](?:\s+|$)/.exec(rest);
    if (sentence && sentence.index !== undefined) {
      const end = sentence.index + 1;
      const chunk = rest.slice(0, end).trim();
      if (chunk) chunks.push(chunk);
      rest = rest.slice(sentence[0].length);
      continue;
    }
    if (rest.length < maxChars) break;
    const window = rest.slice(0, maxChars);
    const clause = Math.max(window.lastIndexOf(", "), window.lastIndexOf("; "), window.lastIndexOf(" — "), window.lastIndexOf(" - "));
    if (clause >= 40) {
      const chunk = rest.slice(0, clause + 1).trim();
      if (chunk) chunks.push(chunk);
      rest = rest.slice(clause + 1).trimStart();
      continue;
    }
    break;
  }
  return { chunks, rest };
}

export class LiveVoiceSession {
  private readonly store: SecretaryStore;
  private readonly user: User;
  private readonly sessionId: string;
  private readonly stt: StreamingSttProvider;
  private readonly tts?: TtsProvider;
  private sink: (message: LiveServerMessage) => void;
  private closeSink?: (reason: string) => void;
  private readonly send: (message: LiveServerMessage) => void;
  private readonly vadConfig: Partial<VadConfig>;
  private readonly now: () => Date;
  private readonly fillerText: string;
  private readonly transport: "ws" | "webrtc";
  private readonly diagnostics?: LiveDiagnostics;
  private readonly evolutionSink?: EvolutionSink;
  private readonly lastEvolutionEmit = new Map<string, number>();
  private readonly turnController: TurnController;
  private attached = true;
  private transportToken = 1;
  private eventSeq = 0;
  private readonly eventHistory: Array<{ seq: number; message: LiveServerMessage }> = [];
  private reconnectCount = 0;
  private lastSessionTouchAt = 0;
  private deferredTimer: ReturnType<typeof setTimeout> | null = null;
  private deferredUtteranceId: string | null = null;
  private lastAssistantAt: number | null = null;
  private assistantAskedQuestion = false;
  private roomMode = false;
  private sessionMode: "hands_free" | "push_to_talk" | "addressed" = "hands_free";
  private pushToTalkLatched = false;
  private pausedTts: { items: Array<{ turnId: string; text: string; generation: number; segmentId: string }>; turnId?: string; at: number } | null = null;
  private currentTtsItem: { turnId: string; text: string; generation: number; segmentId: string } | null = null;
  private speechActive = false;

  private started = false;
  private closed = false;
  private conversationId = "";
  private dialogueMode: DialogueMode = "auto";
  private audioConfig: LiveAudioConfig | null = null;
  private normalizer: PcmNormalizer | null = null;
  private vad: VadSegmenter | null = null;
  private sttSession: StreamingSttSession | null = null;
  private lastAudioSeq = -1;
  private normalizedFrames = 0;
  private normalizedBytes = 0;
  private finalizedUtterances = new Set<string>();
  private bargeInRequested = false;
  private protocolVersion = 1;
  private clientFeatures: { localVad?: boolean; bargeIn?: boolean; binaryAudio?: boolean } = {};
  private lastState = "";
  private speechStartAt: number | null = null;
  private endpointAt: number | null = null;
  private firstPartialAt: number | null = null;
  private finalAt: number | null = null;
  private firstTokenAt: number | null = null;
  private firstAudioAt: number | null = null;
  private interruptAt: number | null = null;
  private ttsSegmentCounter = 0;
  private readonly ttsSegments = new Map<string, { turnId: string; text: string }>();
  private readonly spokenSegmentIds = new Set<string>();
  private readonly spokenByTurn = new Map<string, string[]>();
  private readonly interruptedTurns = new Set<string>();
  private readonly assistantMessages = new Map<string, { messageId: string; content: string }>();
  private speakingTurnId: string | null = null;

  private readonly watchers = new Map<string, Promise<void>>();
  private ttsQueue: Array<{ turnId: string; text: string; generation: number; segmentId: string }> = [];
  private ttsDraining = false;
  private ttsGeneration = 0;
  private ttsSequence = 0;
  private ttsAbortController: AbortController | null = null;

  constructor(options: LiveVoiceSessionOptions) {
    this.sessionId = options.sessionId;
    this.store = options.store;
    this.user = options.user;
    this.stt = options.stt;
    this.tts = options.tts;
    this.sink = options.send;
    this.closeSink = options.onClose;
    this.send = (message) => this.emit(message);
    this.vadConfig = { ...resolveLiveVadConfig(), ...(options.vad ?? {}) };
    this.now = options.now ?? (() => new Date());
    this.fillerText = process.env.GRIHA_LIVE_FILLER_TEXT?.trim() || "Слушаю, думаю...";
    this.transport = options.transport ?? "ws";
    this.diagnostics = options.diagnostics;
    this.evolutionSink = options.evolutionSink;
    this.eventSeq = options.initialEventSeq ?? 0;
    this.turnController = new TurnController(resolveLiveTurnOptions(), {
      onUserIdle: () => {
        if (!this.closed) this.send({ type: "user_idle", timeoutMs: this.turnController.options.idle.userIdleTimeoutMs });
      },
      onUserWaiting: () => {
        if (!this.closed) this.send({ type: "user_waiting", timeoutMs: this.turnController.options.idle.userWaitingTimeoutMs });
      },
      onFalseInterruptionTimeout: (turnId) => this.handleFalseInterruptionTimeout(turnId),
    });
  }

  private diag(stage: string, data: Record<string, unknown> = {}, level: "debug" | "info" | "warn" | "error" = "info"): void {
    this.diagnostics?.record(stage, data, level, this.sessionId);
  }

  private emitEvolutionFailure(stage: string, code: string, message: string, extra: Record<string, unknown> = {}): void {
    if (!this.evolutionSink) return;
    const key = `${stage}:${code}`;
    const nowMs = Date.now();
    if (nowMs - (this.lastEvolutionEmit.get(key) ?? 0) < 10_000) return;
    this.lastEvolutionEmit.set(key, nowMs);
    const occurredAt = this.now().toISOString();
    this.evolutionSink.emit({
      event_id: `evt_live_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
      schema_version: "2.0",
      occurred_at: occurredAt,
      timestamp: occurredAt,
      event_name: "runtime.exception",
      event_type: "runtime.exception",
      severity: "ERROR",
      source: "grisha_core",
      service: "api",
      correlation: {
        trace_id: this.sessionId,
        turn_id: typeof extra.turnId === "string" ? extra.turnId : undefined,
        conversation_id: this.conversationId || undefined,
      },
      attributes: {
        component: "voice.live",
        module: "voice.live",
        stage,
        error_code: code,
        error_type: code,
        fingerprint: `voice.live:${stage}:${code}`,
        message: sanitizeString(message, 300),
        sessionId: this.sessionId,
        transport: this.transport,
        ...extra,
      },
      body: { message: sanitizeString(message, 600), sessionId: this.sessionId, transport: this.transport },
      privacy: { redacted: true, truncated: false, classification: "internal" },
    });
  }

  isClosed(): boolean {
    return this.closed;
  }

  getSessionId(): string {
    return this.sessionId;
  }

  getUserId(): string {
    return this.user.id;
  }

  getTenantId(): string {
    return this.user.tenantId;
  }

  /** Reattach a resumable session to a new socket/data-channel sink and replay missed events. */
  attachTransport(send: (message: LiveServerMessage) => void, onClose?: (reason: string) => void, lastSeq?: number): number {
    this.sink = send;
    this.closeSink = onClose;
    this.attached = true;
    this.transportToken += 1;
    this.diag("transport.attached", { transport: this.transport, transportVersion: this.transportToken, lastSeq, eventSeq: this.eventSeq });
    let replayed = 0;
    if (lastSeq !== undefined && this.protocolVersion >= LIVE_PROTOCOL_VERSION) {
      this.reconnectCount += 1;
      const cursor = Math.max(0, Math.min(Math.floor(lastSeq), this.eventSeq));
      const bySeq = new Map<number, LiveServerMessage>();
      for (const item of this.eventHistory) {
        if (
          item.seq > cursor &&
          item.message.type !== "tts.chunk" &&
          item.message.type !== "session.resumed" &&
          item.message.type !== "session.ready"
        ) {
          bySeq.set(item.seq, item.message);
        }
      }
      try {
        for (const row of this.store.listLiveSessionEvents(this.sessionId, cursor, 2000)) {
          const seq = Number(row.seq);
          if (!Number.isFinite(seq) || seq <= cursor || bySeq.has(seq)) continue;
          const type = String(row.type ?? "");
          if (type === "tts.chunk" || type === "session.resumed" || type === "session.ready") continue;
          const payload = JSON.parse(String(row.payload_json ?? "{}")) as LiveServerMessage;
          bySeq.set(seq, payload);
        }
      } catch {
        // In-memory replay still works even if persistence is unavailable.
      }
      for (const seq of [...bySeq.keys()].sort((a, b) => a - b)) {
        const payload = bySeq.get(seq)!;
        send(payload);
        replayed += 1;
      }
      this.send({ type: "session.resumed", sessionId: this.sessionId, lastSeq: cursor, replayed });
    }
    return replayed;
  }

  detachTransport(expectedToken?: number): boolean {
    if (expectedToken !== undefined && expectedToken !== this.transportToken) return false;
    this.attached = false;
    this.closeSink = undefined;
    this.diag("transport.detached", { transport: this.transport, transportVersion: this.transportToken, eventSeq: this.eventSeq });
    return true;
  }

  getTransportToken(): number {
    return this.transportToken;
  }

  isAttached(): boolean {
    return this.attached;
  }

  private summarizeEvent(message: LiveServerMessage): Record<string, unknown> {
    const record = message as unknown as Record<string, unknown>;
    const summary: Record<string, unknown> = { type: message.type };
    for (const key of ["v", "seq", "turnId", "utteranceId", "status", "reason", "generation", "toolCallId", "name", "approvalId", "artifactId", "code", "retryable", "decision"]) {
      if (record[key] !== undefined) summary[key] = record[key];
    }
    if (typeof record.text === "string") summary.textLength = record.text.length;
    if (typeof record.text === "string" && ["transcript.partial", "transcript.final", "assistant.completed", "assistant.filler"].includes(message.type)) {
      summary.textPreview = sanitizeString(record.text, 160);
    }
    if (typeof record.audio === "string") summary.audioBytes = Math.ceil(record.audio.length * 0.75);
    if (typeof record.message === "string") summary.message = sanitizeString(record.message, 240);
    if (message.type === "metrics") summary.metrics = record.metrics;
    if (message.type === "state") summary.state = record.status;
    return summary;
  }

  private emit(message: LiveServerMessage): void {
    if (this.closed && message.type !== "session.closed") return;
    let payload: LiveServerMessage = message;
    if (this.protocolVersion >= LIVE_PROTOCOL_VERSION && message.type !== "pong") {
      const seq = ++this.eventSeq;
      payload = {
        ...message,
        v: this.protocolVersion,
        seq,
        eventId: `evt_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
        sessionId: this.sessionId,
        ts: this.now().toISOString(),
      } as LiveServerMessage;
      if (message.type !== "tts.chunk" && message.type !== "audio.normalized") {
        this.eventHistory.push({ seq, message: payload });
        if (this.eventHistory.length > 3000) this.eventHistory.splice(0, this.eventHistory.length - 3000);
      }
      if (this.shouldPersistEvent(message.type)) {
        try {
          this.store.appendLiveSessionEvent({
            sessionId: this.sessionId,
            seq,
            eventId: String(payload.eventId ?? `evt_${seq}`),
            type: message.type,
            payload: payload as unknown as Record<string, unknown>,
            createdAt: this.now().toISOString(),
          });
        } catch {
          // Durable event logging must never break an active voice session.
        }
      }
      if (message.type !== "tts.chunk" && message.type !== "audio.normalized") {
        const nowMs = this.now().getTime();
        if (nowMs - this.lastSessionTouchAt >= 1000) {
          this.lastSessionTouchAt = nowMs;
          try {
            this.store.updateLiveSession(this.sessionId, { lastActivityAt: this.now().toISOString() });
          } catch {
            // ignore activity update failures
          }
        }
      }
    }
    const record = payload as unknown as Record<string, unknown>;
    const diagLevel = message.type === "error" || message.type === "tool.failed" || message.type === "session.closed"
      ? "warn"
      : message.type === "assistant.delta" || message.type === "tts.chunk" || message.type === "audio.normalized"
        ? "debug"
        : "info";
    if (message.type !== "tts.chunk" && message.type !== "audio.normalized") {
      this.diag("server.event", this.summarizeEvent(payload), diagLevel);
    }
    if (message.type === "error") {
      this.emitEvolutionFailure("server.error", String(record.code ?? "live_error"), String(record.message ?? record.code ?? "live_error"), {
        ...(typeof record.turnId === "string" ? { turnId: record.turnId } : {}),
        retryable: record.retryable === true,
      });
    }
    if (this.attached) {
      try {
        this.sink(payload);
      } catch {
        this.attached = false;
        this.diag("transport.sink_failed", { transport: this.transport, eventType: message.type }, "error");
      }
    }
  }

  private shouldPersistEvent(type: LiveServerMessage["type"]): boolean {
    return type !== "tts.chunk" && type !== "audio.normalized" && type !== "pong" && type !== "ping" && type !== "metrics";
  }

  private sendState(status: "idle" | "listening" | "thinking" | "speaking" | "waiting_approval" | "reconnecting", turnId?: string): void {
    if (this.closed) return;
    const key = `${status}:${turnId ?? ""}`;
    if (this.lastState === key) return;
    this.lastState = key;
    this.send({ type: "state", status, ...(turnId ? { turnId } : {}) });
  }

  private emitMetrics(): void {
    if (this.closed) return;
    const elapsed = (from: number | null): number | undefined => (from !== null ? Math.max(0, this.now().getTime() - from) : undefined);
    const metrics: Extract<LiveServerMessage, { type: "metrics" }>["metrics"] = {
      ...(elapsed(this.speechStartAt) !== undefined ? { speechStartMs: elapsed(this.speechStartAt) } : {}),
      ...(this.endpointAt !== null && this.speechStartAt !== null ? { endpointMs: Math.max(0, this.endpointAt - this.speechStartAt) } : {}),
      ...(this.finalAt !== null && this.endpointAt !== null ? { finalMs: Math.max(0, this.finalAt - this.endpointAt) } : {}),
      ...(this.firstPartialAt !== null && this.speechStartAt !== null ? { firstPartialMs: Math.max(0, this.firstPartialAt - this.speechStartAt) } : {}),
      ...(this.firstTokenAt !== null && this.finalAt !== null ? { firstTokenMs: Math.max(0, this.firstTokenAt - this.finalAt) } : {}),
      ...(this.firstAudioAt !== null && this.finalAt !== null ? { firstAudioMs: Math.max(0, this.firstAudioAt - this.finalAt) } : {}),
      ...(this.interruptAt !== null && this.speechStartAt !== null ? { interruptMs: Math.max(0, this.interruptAt - this.speechStartAt) } : {}),
      ...(this.reconnectCount > 0 ? { reconnectCount: this.reconnectCount } : {}),
    };
    this.send({ type: "metrics", metrics });
  }

  private resetTurnMetrics(): void {
    this.speechStartAt = null;
    this.endpointAt = null;
    this.firstPartialAt = null;
    this.finalAt = null;
    this.firstTokenAt = null;
    this.firstAudioAt = null;
    this.interruptAt = null;
  }

  private markInterrupted(turnId: string | undefined): void {
    if (!turnId) return;
    this.interruptedTurns.add(turnId);
    this.applySpokenTrim(turnId);
  }

  private applySpokenTrim(turnId: string): void {
    const assistant = this.assistantMessages.get(turnId);
    if (!assistant) return;
    const spoken = (this.spokenByTurn.get(turnId) ?? []).join(" ").trim();
    if (!spoken) return;
    const full = assistant.content.trim();
    if (spoken.length >= full.length || !full.startsWith(spoken)) return;
    if (this.store.updateAssistantMessageContent({ id: assistant.messageId, tenantId: this.user.tenantId, content: spoken })) {
      assistant.content = spoken;
    }
  }

  async handleMessage(message: LiveClientMessage): Promise<void> {
    if (this.closed && message.type !== "session.stop") return;
    const incoming = message as unknown as Record<string, unknown>;
    const incomingSummary: Record<string, unknown> = { type: message.type };
    for (const key of ["protocolVersion", "mode", "conversationId", "dialogueMode", "reason", "turnId", "segmentId", "approvalId", "decision"]) {
      if (incoming[key] !== undefined) incomingSummary[key] = incoming[key];
    }
    if (typeof incoming.seq === "number") incomingSummary.seq = incoming.seq;
    if (typeof incoming.pcm === "string") incomingSummary.pcmBytes = Math.ceil(incoming.pcm.length * 0.75);
    if (typeof incoming.lastSeq === "number") incomingSummary.lastSeq = incoming.lastSeq;
    this.diag("client.event", incomingSummary, message.type === "audio.chunk" || message.type === "ping" || message.type === "pong" ? "debug" : "info");
    switch (message.type) {
      case "session.start":
        await this.startSession(message);
        return;
      case "audio.chunk": {
        if (!this.started || !this.normalizer) {
          this.send({ type: "error", code: "session_not_started", message: "send session.start first" });
          return;
        }
        if (message.seq <= this.lastAudioSeq) {
          this.send({ type: "error", code: "duplicate_sequence", message: `audio seq ${message.seq} was already processed`, retryable: false });
          return;
        }
        this.lastAudioSeq = message.seq;
        try {
          const result = this.normalizer.pushBase64(message.pcm, message.sampleRate);
          this.normalizedFrames += result.frames;
          this.normalizedBytes += result.bytes;
        } catch (error) {
          this.send({
            type: "error",
            code: error instanceof LiveProtocolError ? error.code : "audio_chunk_failed",
            message: error instanceof Error ? error.message : "audio_chunk_failed",
            retryable: false,
          });
        }
        return;
      }
      case "audio.end":
        if (this.normalizer && !this.closed) {
          this.send({
            type: "audio.normalized",
            seq: message.seq ?? this.lastAudioSeq,
            frames: this.normalizedFrames,
            bytes: this.normalizedBytes,
            sampleRate: LIVE_SAMPLE_RATE,
            channels: 1,
            format: "pcm_s16le",
          });
        }
        return;
      case "barge_in": {
        this.diag("barge_in.received", { reason: message.reason ?? "manual", seq: message.seq });
        if (message.reason === "backchannel") {
          this.send({ type: "bot.false_interruption", ...(this.speakingTurnId ? { turnId: this.speakingTurnId } : {}), resumed: false });
          return;
        }
        const active = this.findActiveTurn();
        this.bargeInRequested = Boolean(active);
        const nowMs = this.now().getTime();
        this.interruptAt = nowMs;
        const turnId = active?.id ?? this.speakingTurnId ?? undefined;
        this.markInterrupted(turnId);
        this.turnController.forceInterrupt(nowMs, turnId ?? null);
        if (message.reason === "speech" || message.reason === undefined) {
          this.turnController.markInterrupted(turnId ?? null, nowMs);
        }
        this.stopTts("barge_in");
        if (message.reason === "manual" || message.reason === "stop_phrase") this.pausedTts = null;
        this.send({ type: "bot.interrupted", ...(turnId ? { turnId } : {}), reason: message.reason ?? "manual", generation: this.ttsGeneration });
        this.sendState("listening");
        this.emitMetrics();
        return;
      }
      case "push_to_talk.start": {
        this.pushToTalkLatched = true;
        this.turnController.setPushToTalk(true);
        this.sendState("listening");
        return;
      }
      case "push_to_talk.end": {
        this.turnController.setPushToTalk(false);
        if (!this.speechActive && !this.turnController.isDeferredPending()) this.pushToTalkLatched = false;
        return;
      }
      case "turn.commit": {
        const flushed = this.turnController.flushDeferred(Number.MAX_SAFE_INTEGER);
        if (flushed) {
          this.clearDeferredTimer();
          await this.commitFinalText(flushed.utteranceId, flushed.text);
        }
        return;
      }
      case "turn.cancel": {
        const active = this.findActiveTurn();
        if (active) {
          this.markInterrupted(active.id);
          this.store.cancelTurn(active.id);
          this.stopTts("turn_cancelled");
          this.send({ type: "turn.cancelled", turnId: active.id, reason: message.reason ?? "client_cancel" });
        }
        this.sendState("listening");
        return;
      }
      case "approval.decision": {
        await this.handleApprovalDecision(message.approvalId, message.decision);
        return;
      }
      case "config.update": {
        if (message.mode) {
          this.sessionMode = message.mode;
          this.turnController.setPushToTalk(message.mode === "push_to_talk");
          this.turnController.configure({ addressed: { mode: message.mode === "push_to_talk" ? "push_to_talk" : message.addressedSpeech === false ? "automatic" : "addressed" } });
        } else if (typeof message.addressedSpeech === "boolean") {
          this.turnController.configure({ addressed: { mode: message.addressedSpeech ? "addressed" : "automatic" } });
        }
        if (typeof message.bargeIn === "boolean") {
          this.clientFeatures = { ...this.clientFeatures, bargeIn: message.bargeIn };
          this.turnController.configure({ interruption: { enabled: message.bargeIn } });
        }
        return;
      }
      case "session.resume": {
        if (message.sessionId !== this.sessionId) {
          this.send({ type: "error", code: "session_resume_mismatch", retryable: false });
          return;
        }
        this.attachTransport(this.sink, this.closeSink, message.lastSeq);
        return;
      }
      case "tts.played": {
        if (!message.completed || this.spokenSegmentIds.has(message.segmentId)) return;
        const segment = this.ttsSegments.get(message.segmentId);
        if (!segment) return;
        this.spokenSegmentIds.add(message.segmentId);
        const list = this.spokenByTurn.get(segment.turnId) ?? [];
        list.push(segment.text);
        this.spokenByTurn.set(segment.turnId, list);
        if (this.interruptedTurns.has(segment.turnId)) this.applySpokenTrim(segment.turnId);
        return;
      }
      case "session.stop":
        await this.close("client_stop");
        return;
      case "ping":
        this.send({ type: "pong" });
        return;
      case "pong":
        return;
    }
  }

  async startSession(message: Extract<LiveClientMessage, { type: "session.start" }>): Promise<void> {
    this.diag("session.start.received", { protocolVersion: message.protocolVersion ?? 1, mode: message.mode ?? "hands_free", dialogueMode: message.dialogueMode ?? "auto", hasConversationId: Boolean(message.conversationId), clientFeatures: message.clientFeatures ?? {} });
    if (this.closed) return;
    if (this.started) {
      this.diag("session.start.rejected", { reason: "already_started" }, "warn");
      this.send({ type: "error", code: "session_already_started", retryable: false });
      return;
    }
    try {
      this.audioConfig = parseLiveAudioConfig(message.audio);
    } catch (error) {
      this.send({
        type: "error",
        code: error instanceof LiveProtocolError ? error.code : "invalid_audio_config",
        message: error instanceof Error ? error.message : "invalid_audio_config",
        retryable: false,
      });
      return;
    }
    this.dialogueMode = message.dialogueMode ?? "auto";
    this.protocolVersion = message.protocolVersion && message.protocolVersion >= 3 ? LIVE_PROTOCOL_VERSION : message.protocolVersion && message.protocolVersion >= 2 ? LIVE_PROTOCOL_VERSION_V2 : 1;
    this.clientFeatures = message.clientFeatures ?? {};
    this.sessionMode = message.mode ?? "hands_free";
    this.turnController.setPushToTalk(this.sessionMode === "push_to_talk");
    this.conversationId = this.resolveConversation(message.conversationId);
    const conversation = this.store.getConversation(this.conversationId);
    this.roomMode = conversation?.kind === "group";
    this.diag("session.started", { protocolVersion: this.protocolVersion, conversationId: this.conversationId, roomMode: this.roomMode, dialogueMode: this.dialogueMode, sessionMode: this.sessionMode, audioConfig: this.audioConfig, sttProvider: this.stt.id, sttHealth: this.stt.healthCheck?.() ?? null, ttsEnabled: Boolean(this.tts), ttsProvider: this.tts?.id ?? null });
    try {
      this.store.createLiveSession({
        sessionId: this.sessionId,
        tenantId: this.user.tenantId,
        userId: this.user.id,
        conversationId: this.conversationId,
        transport: this.transport,
        protocolVersion: this.protocolVersion,
        state: {
          conversationId: this.conversationId,
          dialogueMode: this.dialogueMode,
          audioConfig: this.audioConfig,
          protocolVersion: this.protocolVersion,
          mode: this.sessionMode,
          roomMode: this.roomMode,
        },
        createdAt: this.now().toISOString(),
      });
    } catch {
      // Session persistence is best-effort; live voice still works without it.
    }
    this.sttSession = this.stt.createSession(
      {
        onPartial: (utteranceId, text) => {
          if (this.closed) return;
          if (this.firstPartialAt === null) this.firstPartialAt = this.now().getTime();
          this.diag("stt.partial", { utteranceId, textLength: text.length, textPreview: sanitizeString(text, 160) }, "debug");
          this.send({ type: "transcript.partial", utteranceId, text });
        },
        onFinal: (result) => {
          if (this.closed) return;
          this.diag("stt.final", {
            utteranceId: result.utteranceId,
            textLength: result.text.length,
            textPreview: sanitizeString(result.text, 200),
            confidence: result.confidence ?? null,
            language: result.language ?? null,
            model: result.model ?? null,
            audioMs: result.audioMs ?? null,
            durationMs: result.durationMs ?? null,
            rtf: result.audioMs && result.durationMs ? Number((result.durationMs / result.audioMs).toFixed(2)) : null,
          });
          void this.handleFinalTranscript(result);
        },
        onEndpoint: (utteranceId) => {
          if (this.closed) return;
          this.endpointAt = this.now().getTime();
          this.diag("stt.endpoint", { utteranceId });
          this.send({ type: "endpoint", utteranceId });
        },
        onError: (error) => {
          if (this.closed) return;
          this.diag("stt.error", { error }, "error");
          this.emitEvolutionFailure("stt.error", "stt_error", error.message, { retryable: true });
          this.send({ type: "error", code: "stt_error", message: error.message, retryable: true });
        },
      },
      {
        ...(process.env.GRIHA_STT_LANGUAGE?.trim() ? { language: process.env.GRIHA_STT_LANGUAGE.trim() } : {}),
      },
    );
    const initialVadConfig = {
      ...this.vadConfig,
      ...(this.vadConfig.endpointSilenceMs === undefined
        ? { endpointSilenceMs: this.turnController.endpointing.minDelay }
        : {}),
    };
    this.vad = new VadSegmenter(
      initialVadConfig,
      {
        onSpeechDetected: () => {
          if (this.speechActive) return;
          this.speechActive = true;
          const active = this.findActiveTurn();
          const now = this.now().getTime();
          this.clearDeferredTimer();
          if (!active) {
            this.resetTurnMetrics();
            this.speechStartAt = now;
          } else if (this.speechStartAt === null) {
            this.speechStartAt = now;
          }
          this.diag("vad.speech_started", { activeTurnId: active?.id ?? null, speakingTurnId: this.speakingTurnId, ttsDraining: this.ttsDraining, queueLength: this.ttsQueue.length, speechStartAt: this.speechStartAt, bargeInEnabled: this.turnController.interruption.config.enabled });
          this.send({ type: "vad.speech_started" });
          this.turnController.onSpeechStart(now, active?.id ?? this.speakingTurnId ?? undefined);
          this.bargeInRequested = Boolean(active) && this.turnController.interruption.config.enabled;
          if ((active || this.ttsDraining || this.ttsQueue.length > 0) && this.turnController.interruption.config.enabled) {
            this.interruptAt = now;
            const turnId = active?.id ?? this.speakingTurnId ?? undefined;
            this.markInterrupted(turnId);
            this.turnController.markInterrupted(turnId ?? null, now);
            this.stopTts("barge_in");
            this.send({ type: "bot.interrupted", ...(turnId ? { turnId } : {}), reason: "speech", generation: this.ttsGeneration });
            this.sendState("listening");
          }
        },
        onUtteranceStart: (utteranceId, firstFrame) => {
          if (!this.sttSession) return;
          this.sttSession.startUtterance(utteranceId);
          void this.sttSession.pushAudio(firstFrame);
        },
        onFrame: (_utteranceId, frame) => {
          void this.sttSession?.pushAudio(frame);
        },
        onPartial: () => {
          void this.sttSession?.partial();
        },
        onUtteranceEnd: (utteranceId) => {
          this.speechActive = false;
          this.diag("vad.speech_stopped", { utteranceId, speechStartAt: this.speechStartAt });
          this.send({ type: "vad.speech_stopped" });
          this.turnController.onSpeechEnd(this.now().getTime());
          void this.sttSession?.endUtterance(utteranceId).then((result) => {
            if (!result && !this.finalizedUtterances.has(utteranceId)) {
              this.send({ type: "endpoint", utteranceId });
              if (this.turnController.isDeferredPending()) this.scheduleDeferredEndpoint(this.turnController.options.endpointing.maxDelay);
            }
          }).catch((error: unknown) => {
            this.send({ type: "error", code: "stt_final_failed", message: error instanceof Error ? error.message : "stt_final_failed" });
          });
        },
        onUtteranceDropped: (utteranceId) => {
          this.speechActive = false;
          this.diag("vad.utterance_dropped", { utteranceId }, "debug");
          this.turnController.onSpeechEnd(this.now().getTime());
          if (this.turnController.isDeferredPending()) this.scheduleDeferredEndpoint(this.turnController.options.endpointing.maxDelay);
        },
      },
      () => this.now().getTime(),
    );
    this.normalizer = new PcmNormalizer(this.audioConfig.sampleRate, (frame) => {
      this.vad?.pushFrame(frame);
    });
    this.started = true;
    this.diag("session.ready", { protocolVersion: this.protocolVersion, conversationId: this.conversationId, roomMode: this.roomMode, transport: this.transport, audioConfig: this.audioConfig, features: { partial: this.stt.supportsPartial !== false, tts: Boolean(this.tts), binaryAudio: this.protocolVersion >= 2, reconnect: this.protocolVersion >= 3 } });
    this.send({
      type: "session.ready",
      sessionId: this.sessionId,
      protocolVersion: this.protocolVersion,
      audio: this.audioConfig,
      features: {
        partial: this.stt.supportsPartial !== false,
        tts: Boolean(this.tts),
        vad: true,
        binaryAudio: this.protocolVersion >= 2,
        bargeIn: true,
        turnModel: true,
        semanticTurn: true,
        reconnect: this.protocolVersion >= 3,
        addressedSpeech: true,
        echoMode: "full",
      },
    });
    this.sendState("listening");
  }

  private resolveConversation(requestedId?: string): string {
    if (requestedId) {
      const existing = this.store.getConversation(requestedId);
      if (existing && existing.tenantId === this.user.tenantId) {
        const members = this.store.listConversationMembers(existing.id);
        if (existing.userId === this.user.id || members.some((member) => member.userId === this.user.id)) {
          return existing.id;
        }
      }
    }
    const created = this.store.createConversation({
      tenantId: this.user.tenantId,
      userId: this.user.id,
      channel: "voice",
      title: "Голосовой диалог",
      createdBy: this.user.id,
    });
    return created.id;
  }

  private findActiveTurn(): Turn | undefined {
    if (!this.conversationId) return undefined;
    return this.store
      .listTurns(this.conversationId, 50)
      .find((turn) => turn.status === "queued" || turn.status === "running" || turn.status === "waiting_approval");
  }

  private async handleFinalTranscript(result: FinalTranscript): Promise<void> {
    if (this.closed || !this.conversationId) return;
    if (this.finalizedUtterances.has(result.utteranceId)) return;
    this.diag("turn.final_received", { utteranceId: result.utteranceId, rawTextLength: result.text.length });
    this.finalizedUtterances.add(result.utteranceId);
    const text = result.text.trim();
    if (!text) return;
    this.finalAt = this.now().getTime();
    this.send({
      type: "transcript.final",
      utteranceId: result.utteranceId,
      text,
      ...(result.language ? { language: result.language } : {}),
      ...(result.confidence !== undefined ? { confidence: result.confidence } : {}),
    });

    const active = this.findActiveTurn();
    if (active && STOP_PHRASE.test(text)) {
      this.diag("turn.decision", { utteranceId: result.utteranceId, action: "stop_phrase", activeTurnId: active.id });
      this.markInterrupted(active.id);
      this.store.cancelTurn(active.id);
      this.stopTts("turn_cancelled");
      this.send({ type: "turn.created", turnId: active.id, conversationId: this.conversationId, mode: "interrupt", queued: false });
      this.send({ type: "turn.cancelled", turnId: active.id, reason: "stop_phrase" });
      this.sendState("listening");
      this.emitMetrics();
      this.bargeInRequested = false;
      return;
    }

    const activeInterrupt = Boolean(active) && (this.bargeInRequested || Boolean(this.speakingTurnId) || this.ttsDraining);
    const decision = this.turnController.evaluateFinalTranscript({
      utteranceId: result.utteranceId,
      text,
      activeTurn: activeInterrupt,
      isRoom: this.roomMode,
      pushToTalk: this.pushToTalkLatched,
    });
    this.diag("turn.decision", {
      utteranceId: result.utteranceId,
      action: decision.action,
      reason: "reason" in decision ? decision.reason : undefined,
      activeTurnId: active?.id ?? null,
      activeInterrupt,
      roomMode: this.roomMode,
      pushToTalkLatched: this.pushToTalkLatched,
      bargeInRequested: this.bargeInRequested,
      textLength: text.length,
      textPreview: sanitizeString(text, 180),
      ...(decision.action === "defer" ? { completion: decision.completion.kind, deadlineMs: decision.deadlineMs } : {}),
    });
    if (decision.action === "stop") {
      if (active) {
        this.markInterrupted(active.id);
        this.store.cancelTurn(active.id);
        this.stopTts("turn_cancelled");
        this.send({ type: "turn.cancelled", turnId: active.id, reason: "stop_phrase" });
      }
      this.turnController.markSpeechConsumed();
      this.bargeInRequested = false;
      this.sendState("listening");
      this.emitMetrics();
      return;
    }
    if (decision.action === "backchannel") {
      if (decision.resumeFalseInterruption) this.resumeFalseInterruption(active?.id ?? this.speakingTurnId ?? undefined);
      else this.send({ type: "bot.false_interruption", ...(active?.id ? { turnId: active.id } : {}), resumed: false });
      if (this.turnController.isDeferredPending()) this.scheduleDeferredEndpoint(this.turnController.options.endpointing.maxDelay);
      this.turnController.markSpeechConsumed();
      this.bargeInRequested = false;
      this.sendState("listening");
      this.emitMetrics();
      return;
    }
    if (decision.action === "ignored") {
      this.send({ type: "turn.ignored", utteranceId: result.utteranceId, reason: decision.reason });
      if (this.pausedTts && this.pausedTts.items.length > 0) this.resumeFalseInterruption(active?.id ?? this.speakingTurnId ?? undefined);
      if (this.turnController.isDeferredPending()) this.scheduleDeferredEndpoint(this.turnController.options.endpointing.maxDelay);
      this.turnController.markSpeechConsumed();
      this.bargeInRequested = false;
      this.sendState("listening");
      this.emitMetrics();
      return;
    }
    if (decision.action === "interrupt") {
      if (active) {
        const steer = this.store.addSteering(active.id, this.user.id, decision.text);
        this.store.appendEvent(active.id, "steer.queued", { id: steer.id, text: decision.text });
        this.store.appendAudit({ tenantId: this.user.tenantId, userId: this.user.id, action: "turn.steered", targetType: "turn", targetId: active.id });
        this.send({ type: "turn.created", turnId: active.id, conversationId: this.conversationId, mode: "steer", queued: true });
        this.sendState("thinking", active.id);
      }
      this.turnController.markSpeechConsumed();
      this.bargeInRequested = false;
      this.pausedTts = null;
      return;
    }
    if (decision.action === "defer") {
      this.send({ type: "endpoint", utteranceId: result.utteranceId, decision: decision.completion.kind });
      this.scheduleDeferredEndpoint(decision.deadlineMs);
      this.turnController.markSpeechConsumed();
      this.bargeInRequested = false;
      this.sendState("listening");
      this.emitMetrics();
      return;
    }
    this.turnController.markSpeechConsumed();
    this.bargeInRequested = false;
    this.pushToTalkLatched = false;
    this.turnController.setPushToTalk(this.sessionMode === "push_to_talk");
    await this.commitFinalText(decision.utteranceId, decision.text);
  }

  private scheduleDeferredEndpoint(delayMs: number): void {
    this.clearDeferredTimer();
    this.deferredUtteranceId = null;
    this.diag("turn.deferred", { delayMs });
    this.deferredTimer = setTimeout(() => {
      this.deferredTimer = null;
      const flushed = this.turnController.flushDeferred(Number.MAX_SAFE_INTEGER);
      this.deferredUtteranceId = null;
      if (flushed && !this.closed) {
        this.diag("turn.deferred_flushed", { utteranceId: flushed.utteranceId, textLength: flushed.text.length });
        void this.commitFinalText(flushed.utteranceId, flushed.text);
      }
    }, Math.max(100, delayMs));
    this.deferredTimer.unref?.();
  }

  private clearDeferredTimer(): void {
    if (this.deferredTimer) {
      clearTimeout(this.deferredTimer);
      this.deferredTimer = null;
    }
    this.deferredUtteranceId = null;
  }

  private async commitFinalText(utteranceId: string, text: string): Promise<void> {
    if (this.closed || !this.conversationId) return;
    this.clearDeferredTimer();
    const active = this.findActiveTurn();
    const mode: "turn" | "queue" = active ? "queue" : "turn";
    const created = this.store.createTurn({
      conversationId: this.conversationId,
      userId: this.user.id,
      tenantId: this.user.tenantId,
      channel: "voice",
      idempotencyKey: `live:${this.sessionId}:${utteranceId}`,
      mode: this.dialogueMode,
    });
    this.diag("turn.commit", {
      utteranceId,
      turnId: created.turn.id,
      created: created.created,
      mode,
      activeTurnId: active?.id ?? null,
      conversationId: this.conversationId,
      textLength: text.length,
      textPreview: sanitizeString(text, 200),
    });
    if (created.created) {
      this.store.appendMessage({
        conversationId: this.conversationId,
        turnId: created.turn.id,
        role: "user",
        authorId: this.user.id,
        content: text,
        addressedToAi: true,
      });
      this.store.appendEvent(created.turn.id, "turn.queued", {
        conversationId: this.conversationId,
        mode,
        dialogueMode: this.dialogueMode,
      });
      this.store.appendAudit({ tenantId: this.user.tenantId, userId: this.user.id, action: "turn.created", targetType: "turn", targetId: created.turn.id, meta: { channel: "voice_live" } });
    }
    this.turnController.confirmSpeculation();
    this.send({ type: "turn.committed", turnId: created.turn.id, utteranceId, text });
    this.send({ type: "turn.created", turnId: created.turn.id, conversationId: this.conversationId, mode, queued: Boolean(active) });
    this.sendState("thinking", created.turn.id);
    this.send({ type: "assistant.filler", turnId: created.turn.id, text: this.fillerText });
    if (this.tts && process.env.GRIHA_LIVE_FILLER_TTS === "1") this.enqueueTts(created.turn.id, this.fillerText);
    this.pausedTts = null;
    this.watchTurn(created.turn.id);
  }

  private resumeFalseInterruption(turnId?: string): void {
    if (!this.pausedTts || this.pausedTts.items.length === 0) {
      this.send({ type: "bot.false_interruption", ...(turnId ? { turnId } : {}), resumed: false });
      return;
    }
    const snapshot = this.pausedTts;
    this.pausedTts = null;
    for (const item of snapshot.items) {
      const segmentId = `tts_${this.sessionId}_${++this.ttsSegmentCounter}`;
      this.ttsSegments.set(segmentId, { turnId: item.turnId, text: item.text });
      this.ttsQueue.push({ ...item, segmentId, generation: this.ttsGeneration });
    }
    this.send({ type: "bot.false_interruption", ...(turnId ? { turnId } : {}), resumed: true });
    this.sendState("speaking", snapshot.turnId ?? turnId);
    void this.drainTts();
  }

  private handleFalseInterruptionTimeout(turnId: string | null): void {
    if (this.closed) return;
    if (this.pausedTts && this.pausedTts.items.length > 0) {
      this.resumeFalseInterruption(turnId ?? undefined);
      return;
    }
    this.send({ type: "bot.false_interruption", ...(turnId ? { turnId } : {}), resumed: false });
  }

  private async handleApprovalDecision(approvalId: string, decision: "approve" | "reject"): Promise<void> {
    const approval = this.store.getApproval(approvalId);
    if (!approval || approval.tenantId !== this.user.tenantId || approval.userId !== this.user.id) {
      this.send({ type: "error", code: "approval_not_found", retryable: false });
      return;
    }
    if (approval.status !== "pending") {
      this.send({ type: "approval.updated", approvalId, status: approval.status });
      this.send({ type: "error", code: "approval_not_pending", retryable: false });
      return;
    }
    const updated = this.store.decideApproval(approvalId, this.user.tenantId, this.user.id, decision, undefined, this.user.id);
    if (!updated) {
      this.send({ type: "error", code: "approval_decide_failed", retryable: false });
      return;
    }
    this.store.appendAudit({
      tenantId: this.user.tenantId,
      userId: this.user.id,
      action: "approval.decide",
      targetType: "approval",
      targetId: approvalId,
      meta: { decision, channel: "voice_live" },
    });
    if (approval.turnId) {
      this.store.appendEvent(approval.turnId, "approval.resolved", {
        approvalId: approval.id,
        status: updated.status,
        decision,
      });
    }
    this.diag("approval.decided", { approvalId, decision, status: updated.status, turnId: approval.turnId });
    this.send({ type: "approval.updated", approvalId, status: updated.status, decidedBy: this.user.id });
    if (approval.turnId) this.sendState(decision === "approve" ? "thinking" : "listening", approval.turnId);
  }

  /** Reattach watchers for a turn that was already running before a process/session restore. */
  resumeActiveTurnWatcher(): void {
    const active = this.findActiveTurn();
    if (!active) return;
    this.watchTurn(active.id);
    if (active.status === "waiting_approval") this.sendState("waiting_approval", active.id);
    else this.sendState("thinking", active.id);
  }

  private watchTurn(turnId: string): void {
    if (this.watchers.has(turnId)) return;
    this.diag("turn.watch_start", { turnId });
    const watcher = this.runTurnWatcher(turnId)
      .catch((error: unknown) => {
        this.diag("turn.watch_error", { turnId, error }, "error");
        if (!this.closed) {
          this.send({ type: "error", code: "turn_watch_failed", message: error instanceof Error ? error.message : "turn_watch_failed" });
        }
      })
      .finally(() => {
        this.watchers.delete(turnId);
      });
    this.watchers.set(turnId, watcher);
  }

  private async runTurnWatcher(turnId: string): Promise<void> {
    let lastSeq = 0;
    let finalText = "";
    let ttsBuffer = "";
    let completedSent = false;
    while (!this.closed) {
      const turn = this.store.getTurn(turnId);
      if (!turn) return;
    const events = this.store.listEvents(turnId, lastSeq);
    for (const event of events) {
        lastSeq = event.seq;
        const eventType: string = event.type;
        if (event.type === "message.delta" && typeof event.payload.text === "string") {
          const text = event.payload.text;
          finalText += text;
          ttsBuffer += text;
          if (this.firstTokenAt === null) this.firstTokenAt = this.now().getTime();
          this.send({ type: "assistant.delta", turnId, text });
          const split = splitTtsChunks(ttsBuffer);
          ttsBuffer = split.rest;
          for (const chunk of split.chunks) this.enqueueTts(turnId, chunk);
          continue;
        }
        if (event.type === "message.completed") {
          if (typeof event.payload.content === "string" && !finalText) finalText = event.payload.content;
          if (typeof event.payload.messageId === "string" && typeof event.payload.content === "string") {
            this.assistantMessages.set(turnId, { messageId: event.payload.messageId, content: event.payload.content });
            if (this.interruptedTurns.has(turnId)) this.applySpokenTrim(turnId);
          }
          if (ttsBuffer.trim()) {
            this.enqueueTts(turnId, ttsBuffer.trim());
            ttsBuffer = "";
          }
          this.send({ type: "assistant.completed", turnId, text: finalText });
          completedSent = true;
          continue;
        }
        if (event.type === "tool.started") {
          const toolCallId = typeof event.payload.id === "string" ? event.payload.id : `tool_${event.seq}`;
          const name = typeof event.payload.name === "string" ? event.payload.name : "tool";
          const argsSummary = event.payload.argsSummary && typeof event.payload.argsSummary === "object" && !Array.isArray(event.payload.argsSummary)
            ? (event.payload.argsSummary as Record<string, unknown>)
            : undefined;
          this.turnController.onToolStarted(turnId, toolCallId);
          this.send({ type: "tool.started", turnId, toolCallId, name, ...(argsSummary ? { argsSummary } : {}) });
          this.sendState("thinking", turnId);
          continue;
        }
        if (eventType === "tool.progress" || eventType === "tool.progress.updated") {
          const toolCallId = typeof event.payload.id === "string" ? event.payload.id : undefined;
          const name = typeof event.payload.name === "string" ? event.payload.name : undefined;
          const status = typeof event.payload.status === "string" ? event.payload.status : "running";
          const detail = typeof event.payload.detail === "string" ? event.payload.detail : undefined;
          this.send({
            type: "tool.progress",
            turnId,
            ...(toolCallId ? { toolCallId } : {}),
            ...(name ? { name } : {}),
            status,
            ...(detail ? { detail } : {}),
          });
          continue;
        }
        if (event.type === "tool.finished") {
          const toolCallId = typeof event.payload.id === "string" ? event.payload.id : undefined;
          const name = typeof event.payload.name === "string" ? event.payload.name : undefined;
          this.turnController.onToolFinished(turnId, toolCallId ?? `tool_${event.seq}`);
          const ok = event.payload.ok === true;
          if (ok) {
            const artifactId = typeof event.payload.artifactId === "string" ? event.payload.artifactId : undefined;
            const summary = typeof event.payload.summary === "string" ? event.payload.summary : undefined;
            this.send({
              type: "tool.completed",
              turnId,
              ...(toolCallId ? { toolCallId } : {}),
              ...(name ? { name } : {}),
              ...(summary ? { summary } : {}),
              ...(artifactId ? { artifactId } : {}),
            });
            if (artifactId) {
              this.send({ type: "artifact.created", turnId, artifactId, ...(summary ? { summary } : {}) });
            }
          } else {
            const error = typeof event.payload.error === "string" ? event.payload.error : "tool_failed";
            this.send({ type: "tool.failed", turnId, ...(toolCallId ? { toolCallId } : {}), ...(name ? { name } : {}), error });
          }
          this.sendState("thinking", turnId);
          continue;
        }
        if (event.type === "approval.required") {
          const approvalId = typeof event.payload.approvalId === "string" ? event.payload.approvalId : "";
          const action = typeof event.payload.toolName === "string" ? event.payload.toolName : "tool";
          const risk = typeof event.payload.risk === "string" ? event.payload.risk : "medium";
          const approval = approvalId ? this.store.getApproval(approvalId) : null;
          this.turnController.onBackgroundWorkStarted(`approval:${turnId}:${approvalId}`);
          this.send({
            type: "approval.required",
            turnId,
            approvalId,
            action,
            reason: "Требуется подтверждение действия",
            risk,
            ...(approval?.expiresAt ? { expiresAt: approval.expiresAt } : {}),
          });
          this.sendState("waiting_approval", turnId);
          continue;
        }
        if (event.type === "approval.resolved" || event.type === "approval.expired") {
          const approvalId = typeof event.payload.approvalId === "string" ? event.payload.approvalId : "";
          const status = event.type === "approval.expired"
            ? "expired"
            : event.payload.status === "approved" || event.payload.status === "rejected" || event.payload.status === "consumed" || event.payload.status === "cancelled"
              ? event.payload.status
              : event.payload.decision === "approve" ? "approved" : "rejected";
          this.turnController.onBackgroundWorkFinished(`approval:${turnId}:${approvalId}`);
          this.send({ type: "approval.updated", approvalId, status });
          this.sendState("thinking", turnId);
          continue;
        }
        if (eventType === "artifact.created") {
          const artifactId = typeof event.payload.artifactId === "string" ? event.payload.artifactId : "";
          if (artifactId) {
            this.send({
              type: "artifact.created",
              turnId,
              artifactId,
              ...(typeof event.payload.kind === "string" ? { kind: event.payload.kind } : {}),
              ...(typeof event.payload.mime === "string" ? { mime: event.payload.mime } : {}),
              ...(typeof event.payload.summary === "string" ? { summary: event.payload.summary } : {}),
              ...(typeof event.payload.url === "string" ? { url: event.payload.url } : {}),
            });
          }
          continue;
        }
        if (event.type === "turn.failed") {
          const error = typeof event.payload.error === "string" ? event.payload.error : "turn_failed";
          this.send({ type: "error", code: "turn_failed", message: error, retryable: false });
          this.send({ type: "turn.completed", turnId, status: "failed" });
          this.stopTts("turn_cancelled");
          this.turnController.onAgentSpeechEnd(this.now().getTime());
          return;
        }
        if (event.type === "done") {
          if (ttsBuffer.trim()) this.enqueueTts(turnId, ttsBuffer.trim());
          if (!completedSent) {
            const content = typeof event.payload.content === "string" ? event.payload.content : finalText;
            this.send({ type: "assistant.completed", turnId, text: content });
          }
          const status = typeof event.payload.status === "string" ? event.payload.status : "completed";
          this.send({ type: "turn.completed", turnId, status });
          this.lastAssistantAt = this.now().getTime();
          this.assistantAskedQuestion = /\?\s*$/u.test(finalText);
          const ttsActive = Boolean(this.tts && process.env.GRIHA_LIVE_TTS !== "0" && (this.ttsDraining || this.ttsQueue.length > 0 || this.speakingTurnId));
          if (!ttsActive) {
            this.turnController.onAgentSpeechEnd(this.now().getTime(), this.assistantAskedQuestion);
            this.sendState("listening");
          }
          this.emitMetrics();
          return;
        }
      }
      if (turn.status === "completed" || turn.status === "failed" || turn.status === "cancelled" || turn.status === "interrupted") {
        if (!completedSent && finalText) this.send({ type: "assistant.completed", turnId, text: finalText });
        this.send({ type: "turn.completed", turnId, status: turn.status });
        if (!this.tts || process.env.GRIHA_LIVE_TTS === "0") this.sendState("listening");
        this.emitMetrics();
        return;
      }
      const wait = Promise.withResolvers<void>();
      let settled = false;
      let unsubscribe: (() => void) | null = null;
      const finish = (): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        unsubscribe?.();
        wait.resolve();
      };
      const timer = setTimeout(finish, 150);
      timer.unref?.();
      unsubscribe = this.store.onTurnEvent(turnId, finish);
      if (this.store.listEvents(turnId, lastSeq).length > 0) finish();
      await wait.promise;
    }
  }

  private enqueueTts(turnId: string, text: string): void {
    if (!this.tts || this.closed || process.env.GRIHA_LIVE_TTS === "0") {
      this.diag("tts.skipped", { turnId, ttsConfigured: Boolean(this.tts), disabled: process.env.GRIHA_LIVE_TTS === "0", textLength: text.length }, "warn");
      return;
    }
    const trimmed = text.trim();
    if (!trimmed) return;
    this.diag("tts.enqueue", { turnId, textLength: trimmed.length, textPreview: sanitizeString(trimmed, 120), queueLength: this.ttsQueue.length });
    const segmentId = `tts_${this.sessionId}_${++this.ttsSegmentCounter}`;
    const segmentText = trimmed.slice(0, 1000);
    this.ttsSegments.set(segmentId, { turnId, text: segmentText });
    this.ttsQueue.push({ turnId, text: segmentText, generation: this.ttsGeneration, segmentId });
    void this.drainTts();
  }

  private async drainTts(): Promise<void> {
    if (this.ttsDraining || !this.tts || this.closed) return;
    this.ttsDraining = true;
    let lastTurnId: string | undefined;
    let sentAny = false;
    try {
      while (this.ttsQueue.length > 0 && !this.closed) {
        const item = this.ttsQueue.shift()!;
        if (item.generation !== this.ttsGeneration) continue;
        this.currentTtsItem = item;
        lastTurnId = item.turnId;
        this.diag("tts.start", { turnId: item.turnId, segmentId: item.segmentId, generation: item.generation, textLength: item.text.length });
        try {
          const prefs = this.store.getVoiceSettings(this.user.id);
          const controller = new AbortController();
          this.ttsAbortController = controller;
          const request = {
            text: item.text,
            format: "mp3" as const,
            ...(prefs.voice ? { voice: prefs.voice } : {}),
            ...(prefs.speed !== undefined ? { speed: prefs.speed } : {}),
            signal: controller.signal,
          };
          const streaming = this.tts as Partial<StreamingTtsProvider>;
          const emit = (mime: string, audio: Buffer): void => {
            if (this.closed || item.generation !== this.ttsGeneration || controller.signal.aborted) return;
            if (!sentAny) {
              this.diag("tts.first_chunk", { turnId: item.turnId, segmentId: item.segmentId, mime, bytes: audio.length, generation: item.generation });
              this.turnController.onAgentSpeechStart(this.now().getTime());
            }
            sentAny = true;
            if (this.firstAudioAt === null) this.firstAudioAt = this.now().getTime();
            this.sendState("speaking", item.turnId);
            this.speakingTurnId = item.turnId;
            this.ttsSequence++;
            this.send({
              type: "tts.chunk",
              turnId: item.turnId,
              segmentId: item.segmentId,
              seq: this.ttsSequence,
              generation: item.generation,
              mime,
              audio: audio.toString("base64"),
              text: item.text,
            });
          };
          if (typeof streaming.synthesizeStream === "function") {
            for await (const chunk of streaming.synthesizeStream(request, controller.signal)) {
              emit(chunk.mime, chunk.audio);
              if (controller.signal.aborted) break;
            }
          } else {
            const result = await this.tts.synthesize(request);
            emit(result.mime, result.audio);
          }
          if (this.ttsAbortController === controller) this.ttsAbortController = null;
          if (this.currentTtsItem?.segmentId === item.segmentId) this.currentTtsItem = null;
        } catch (error) {
          if (this.currentTtsItem?.segmentId === item.segmentId) this.currentTtsItem = null;
          this.diag("tts.error", { turnId: item.turnId, segmentId: item.segmentId, error }, "error");
          if (!this.closed && item.generation === this.ttsGeneration && !(error instanceof Error && error.name === "AbortError")) {
            this.send({
              type: "error",
              code: "tts_failed",
              message: error instanceof Error ? error.message : "tts_failed",
              retryable: false,
            });
          }
        }
      }
    } finally {
      this.ttsDraining = false;
      if (this.ttsQueue.length > 0 && !this.closed) {
        void this.drainTts();
        return;
      }
      if (sentAny && !this.closed) {
        this.diag("tts.done", { lastTurnId: lastTurnId ?? null, generation: this.ttsGeneration });
        this.speakingTurnId = null;
        this.turnController.onAgentSpeechEnd(this.now().getTime(), this.assistantAskedQuestion);
        this.send({ type: "tts.done", ...(lastTurnId ? { turnId: lastTurnId } : {}), generation: this.ttsGeneration });
        this.sendState("listening");
        this.emitMetrics();
      }
    }
  }

  private stopTts(reason: "barge_in" | "turn_cancelled" | "session_closed"): void {
    this.diag("tts.stop", { reason, generation: this.ttsGeneration, queueLength: this.ttsQueue.length, hasCurrent: Boolean(this.currentTtsItem), hasPaused: Boolean(this.pausedTts) });
    if (reason === "barge_in") {
      const items: Array<{ turnId: string; text: string; generation: number; segmentId: string }> = [];
      if (this.currentTtsItem) items.push(this.currentTtsItem);
      items.push(...this.ttsQueue);
      if (items.length > 0) {
        this.pausedTts = {
          items,
          ...(this.currentTtsItem?.turnId ?? this.speakingTurnId ? { turnId: this.currentTtsItem?.turnId ?? this.speakingTurnId ?? undefined } : {}),
          at: this.now().getTime(),
        };
      }
    } else {
      this.pausedTts = null;
    }
    this.currentTtsItem = null;
    this.ttsGeneration++;
    this.ttsAbortController?.abort();
    this.ttsAbortController = null;
    this.ttsQueue = [];
    this.send({ type: "tts.stop", reason, generation: this.ttsGeneration });
  }

  async close(reason = "closed"): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.diag("session.close", { reason, transport: this.transport, started: this.started, eventSeq: this.eventSeq, reconnectCount: this.reconnectCount, activeTurnId: this.findActiveTurn()?.id ?? null });
    this.clearDeferredTimer();
    this.turnController.reset();
    this.stopTts("session_closed");
    await this.sttSession?.close().catch(() => undefined);
    this.normalizer?.reset();
    this.vad = null;
    try {
      this.store.updateLiveSession(this.sessionId, {
        status: "closed",
        closedAt: this.now().toISOString(),
        closeReason: reason,
        lastActivityAt: this.now().toISOString(),
      });
    } catch {
      // ignore persistence failures on shutdown
    }
    this.send({ type: "session.closed", reason, recoverable: false });
    const sink = this.closeSink;
    this.closeSink = undefined;
    this.attached = false;
    sink?.(reason);
  }
}
