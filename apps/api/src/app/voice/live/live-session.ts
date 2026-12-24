import type { DialogueMode, Turn, User } from "@griha/secretary-core";
import type { SecretaryStore } from "@griha/secretary-data";
import type { TtsProvider } from "@griha/tts";
import {
  LIVE_SAMPLE_RATE,
  LiveProtocolError,
  parseLiveAudioConfig,
  type LiveAudioConfig,
  type LiveClientMessage,
  type LiveServerMessage,
} from "./protocol.js";
import { PcmNormalizer, VadSegmenter, type VadConfig } from "./audio.js";
import type { FinalTranscript, StreamingSttProvider, StreamingSttSession } from "./streaming-stt.js";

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
}

const STOP_PHRASE = /^(стоп|остановись|отмена|хватит|stop|cancel)\b/i;

function splitSentences(input: string): { sentences: string[]; rest: string } {
  const sentences: string[] = [];
  let rest = input;
  while (rest.length > 0) {
    const match = /[.!?…](?:\s+|$)/.exec(rest);
    if (!match || match.index === undefined) break;
    const end = match.index + 1;
    const sentence = rest.slice(0, end).trim();
    if (sentence) sentences.push(sentence);
    rest = rest.slice(match[0].length);
  }
  return { sentences, rest };
}

export class LiveVoiceSession {
  private readonly store: SecretaryStore;
  private readonly user: User;
  private readonly sessionId: string;
  private readonly stt: StreamingSttProvider;
  private readonly tts?: TtsProvider;
  private readonly send: (message: LiveServerMessage) => void;
  private readonly onClose?: (reason: string) => void;
  private readonly vadConfig: Partial<VadConfig>;
  private readonly now: () => Date;
  private readonly fillerText: string;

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

  private readonly watchers = new Map<string, Promise<void>>();
  private ttsQueue: Array<{ turnId: string; text: string; generation: number }> = [];
  private ttsDraining = false;
  private ttsGeneration = 0;
  private ttsSequence = 0;

  constructor(options: LiveVoiceSessionOptions) {
    this.sessionId = options.sessionId;
    this.store = options.store;
    this.user = options.user;
    this.stt = options.stt;
    this.tts = options.tts;
    this.send = options.send;
    this.onClose = options.onClose;
    this.vadConfig = options.vad ?? {};
    this.now = options.now ?? (() => new Date());
    this.fillerText = process.env.GRIHA_LIVE_FILLER_TEXT?.trim() || "Слушаю, думаю...";
  }

  isClosed(): boolean {
    return this.closed;
  }

  async handleMessage(message: LiveClientMessage): Promise<void> {
    if (this.closed && message.type !== "session.stop") return;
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
          if (result.frames > 0 && this.normalizedFrames % 25 < result.frames) {
            this.send({
              type: "audio.normalized",
              seq: message.seq,
              frames: this.normalizedFrames,
              bytes: this.normalizedBytes,
              sampleRate: LIVE_SAMPLE_RATE,
              channels: 1,
              format: "pcm_s16le",
            });
          }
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
      case "barge_in":
        this.stopTts("barge_in");
        return;
      case "session.stop":
        await this.close("client_stop");
        return;
      case "ping":
        this.send({ type: "pong" });
        return;
    }
  }

  async startSession(message: Extract<LiveClientMessage, { type: "session.start" }>): Promise<void> {
    if (this.closed) return;
    if (this.started) {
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
    this.conversationId = this.resolveConversation(message.conversationId);
    this.sttSession = this.stt.createSession(
      {
        onPartial: (utteranceId, text) => {
          if (this.closed) return;
          this.send({ type: "transcript.partial", utteranceId, text });
        },
        onFinal: (result) => {
          if (this.closed) return;
          void this.handleFinalTranscript(result);
        },
        onEndpoint: (utteranceId) => {
          if (this.closed) return;
          this.send({ type: "endpoint", utteranceId });
        },
        onError: (error) => {
          if (this.closed) return;
          this.send({ type: "error", code: "stt_error", message: error.message, retryable: true });
        },
      },
      {
        ...(process.env.GRIHA_STT_LANGUAGE?.trim() ? { language: process.env.GRIHA_STT_LANGUAGE.trim() } : {}),
      },
    );
    this.vad = new VadSegmenter(
      this.vadConfig,
      {
        onSpeechDetected: () => {
          const active = this.findActiveTurn();
          this.bargeInRequested = Boolean(active);
          if (active || this.ttsDraining || this.ttsQueue.length > 0) this.stopTts("barge_in");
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
          void this.sttSession?.endUtterance().then((result) => {
            if (!result && !this.finalizedUtterances.has(utteranceId)) {
              this.send({ type: "endpoint", utteranceId });
            }
          }).catch((error: unknown) => {
            this.send({ type: "error", code: "stt_final_failed", message: error instanceof Error ? error.message : "stt_final_failed" });
          });
        },
      },
      () => this.now().getTime(),
    );
    this.normalizer = new PcmNormalizer(this.audioConfig.sampleRate, (frame) => {
      this.vad?.pushFrame(frame);
    });
    this.started = true;
    this.send({
      type: "session.ready",
      sessionId: this.sessionId,
      protocolVersion: 1,
      audio: this.audioConfig,
      features: { partial: this.stt.supportsPartial !== false, tts: Boolean(this.tts), vad: true },
    });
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
    this.finalizedUtterances.add(result.utteranceId);
    const text = result.text.trim();
    if (!text) return;
    this.send({
      type: "transcript.final",
      utteranceId: result.utteranceId,
      text,
      ...(result.language ? { language: result.language } : {}),
      ...(result.confidence !== undefined ? { confidence: result.confidence } : {}),
    });

    const active = this.findActiveTurn();
    if (active && STOP_PHRASE.test(text)) {
      this.store.cancelTurn(active.id);
      this.stopTts("turn_cancelled");
      this.send({ type: "turn.created", turnId: active.id, conversationId: this.conversationId, mode: "interrupt", queued: false });
      this.bargeInRequested = false;
      return;
    }

    if (active && this.bargeInRequested) {
      const steer = this.store.addSteering(active.id, this.user.id, text);
      this.store.appendEvent(active.id, "steer.queued", { id: steer.id, text });
      this.store.appendAudit({ tenantId: this.user.tenantId, userId: this.user.id, action: "turn.steered", targetType: "turn", targetId: active.id });
      this.send({ type: "turn.created", turnId: active.id, conversationId: this.conversationId, mode: "steer", queued: true });
      this.bargeInRequested = false;
      return;
    }

    const mode: "turn" | "queue" = active ? "queue" : "turn";
    const created = this.store.createTurn({
      conversationId: this.conversationId,
      userId: this.user.id,
      tenantId: this.user.tenantId,
      channel: "voice",
      idempotencyKey: `live:${this.sessionId}:${result.utteranceId}`,
      mode: this.dialogueMode,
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
    this.send({
      type: "turn.created",
      turnId: created.turn.id,
      conversationId: this.conversationId,
      mode,
      queued: Boolean(active),
    });
    this.send({ type: "assistant.filler", turnId: created.turn.id, text: this.fillerText });
    if (this.tts && process.env.GRIHA_LIVE_FILLER_TTS !== "0") {
      this.enqueueTts(created.turn.id, this.fillerText);
    }
    this.bargeInRequested = false;
    this.watchTurn(created.turn.id);
  }

  private watchTurn(turnId: string): void {
    if (this.watchers.has(turnId)) return;
    const watcher = this.runTurnWatcher(turnId)
      .catch((error: unknown) => {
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
        if (event.type === "message.delta" && typeof event.payload.text === "string") {
          const text = event.payload.text;
          finalText += text;
          ttsBuffer += text;
          this.send({ type: "assistant.delta", turnId, text });
          const split = splitSentences(ttsBuffer);
          ttsBuffer = split.rest;
          for (const sentence of split.sentences) this.enqueueTts(turnId, sentence);
          continue;
        }
        if (event.type === "message.completed") {
          if (typeof event.payload.content === "string" && !finalText) finalText = event.payload.content;
          if (ttsBuffer.trim()) {
            this.enqueueTts(turnId, ttsBuffer.trim());
            ttsBuffer = "";
          }
          this.send({ type: "assistant.completed", turnId, text: finalText });
          completedSent = true;
          continue;
        }
        if (event.type === "turn.failed") {
          const error = typeof event.payload.error === "string" ? event.payload.error : "turn_failed";
          this.send({ type: "error", code: "turn_failed", message: error, retryable: false });
          this.stopTts("turn_cancelled");
          return;
        }
        if (event.type === "approval.required") {
          this.send({ type: "error", code: "approval_required", message: "Требуется подтверждение в PWA", retryable: false });
          continue;
        }
        if (event.type === "done") {
          if (ttsBuffer.trim()) this.enqueueTts(turnId, ttsBuffer.trim());
          if (!completedSent) {
            const content = typeof event.payload.content === "string" ? event.payload.content : finalText;
            this.send({ type: "assistant.completed", turnId, text: content });
          }
          return;
        }
      }
      if (turn.status === "completed" || turn.status === "failed" || turn.status === "cancelled" || turn.status === "interrupted") {
        if (!completedSent && finalText) this.send({ type: "assistant.completed", turnId, text: finalText });
        return;
      }
      const tick = Promise.withResolvers<void>();
      setTimeout(tick.resolve, 60);
      await tick.promise;
    }
  }

  private enqueueTts(turnId: string, text: string): void {
    if (!this.tts || this.closed || process.env.GRIHA_LIVE_TTS === "0") return;
    const trimmed = text.trim();
    if (!trimmed) return;
    this.ttsQueue.push({ turnId, text: trimmed.slice(0, 1000), generation: this.ttsGeneration });
    void this.drainTts();
  }

  private async drainTts(): Promise<void> {
    if (this.ttsDraining || !this.tts || this.closed) return;
    this.ttsDraining = true;
    try {
      while (this.ttsQueue.length > 0 && !this.closed) {
        const item = this.ttsQueue.shift()!;
        if (item.generation !== this.ttsGeneration) continue;
        try {
          const prefs = this.store.getVoiceSettings(this.user.id);
          const result = await this.tts.synthesize({
            text: item.text,
            format: "mp3",
            ...(prefs.voice ? { voice: prefs.voice } : {}),
            ...(prefs.speed !== undefined ? { speed: prefs.speed } : {}),
          });
          if (this.closed || item.generation !== this.ttsGeneration) continue;
          this.ttsSequence++;
          this.send({
            type: "tts.chunk",
            turnId: item.turnId,
            segmentId: `tts_${this.sessionId}_${this.ttsSequence}`,
            seq: this.ttsSequence,
            mime: result.mime,
            audio: result.audio.toString("base64"),
          });
        } catch (error) {
          if (!this.closed && item.generation === this.ttsGeneration) {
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
      if (this.ttsQueue.length > 0 && !this.closed) void this.drainTts();
    }
  }

  private stopTts(reason: "barge_in" | "turn_cancelled" | "session_closed"): void {
    this.ttsGeneration++;
    this.ttsQueue = [];
    this.send({ type: "tts.stop", reason });
  }

  async close(reason = "closed"): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.stopTts("session_closed");
    await this.sttSession?.close().catch(() => undefined);
    this.normalizer?.reset();
    this.vad = null;
    this.send({ type: "session.closed", reason });
    this.onClose?.(reason);
  }
}
