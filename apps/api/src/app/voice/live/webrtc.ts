import { randomUUID } from "node:crypto";
import { RTCPeerConnection, type RTCDataChannel, type RTCIceServer, type RTCPeerConnectionConfig } from "werift";
import { hasCapability, type DialogueMode, type User } from "@griha/secretary-core";
import type { SecretaryStore } from "@griha/secretary-data";
import type { TtsProvider } from "@griha/tts";
import type { SecretaryAppConfig } from "../../config.js";
import type { StreamingSttProvider } from "./streaming-stt.js";
import { LiveProtocolError, LIVE_SAMPLE_RATE, decodeLiveAudioFrame, parseLiveClientMessage, type LiveClientMessage, type LiveServerMessage } from "./protocol.js";
import { LiveVoiceSession } from "./live-session.js";
import { getLiveSessionRegistry, type LiveSessionRegistry } from "./session-registry.js";
import type { LiveDiagnostics } from "./diagnostics.js";
import type { EvolutionSink } from "@griha/core";

export interface WebRtcRuntimeDeps {
  store: SecretaryStore;
  config: SecretaryAppConfig;
  streamingStt?: StreamingSttProvider;
  tts?: TtsProvider;
  worker?: { isStarted(): boolean };
  liveDiagnostics?: LiveDiagnostics;
  evolutionSink?: EvolutionSink;
}

export interface WebRtcOfferInput {
  sdp: string;
  conversationId?: string;
  dialogueMode?: DialogueMode;
}

export interface WebRtcOfferResult {
  sessionId: string;
  sdp: string;
  type: "answer";
}

interface ActivePeer {
  id: string;
  userId: string;
  pc: RTCPeerConnection;
  dc: RTCDataChannel | null;
  session: LiveVoiceSession | null;
  sessionId: string;
  transportToken: number;
  createdAt: number;
  closed: boolean;
  cleanup: () => void;
}

function parseIceServers(raw: string | undefined): RTCIceServer[] {
  if (!raw?.trim()) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object" && !Array.isArray(item))
      .flatMap((item): RTCIceServer[] => {
        const urls = item.urls;
        const auth = {
          ...(typeof item.username === "string" ? { username: item.username } : {}),
          ...(typeof item.credential === "string" ? { credential: item.credential } : {}),
        };
        if (typeof urls === "string") return [{ urls, ...auth }];
        if (Array.isArray(urls)) {
          const cleaned = urls.filter((url): url is string => typeof url === "string" && url.length > 0);
          return cleaned.length > 0 ? [{ urls: cleaned, ...auth }] : [];
        }
        return [];
      });
  } catch {
    return [];
  }
}

export function defaultWebRtcIceServers(env: NodeJS.ProcessEnv = process.env): RTCIceServer[] {
  return parseIceServers(env.GRIHA_WEBRTC_ICE_SERVERS);
}

function maxNumber(name: string, fallback: number, min: number, max: number, env: NodeJS.ProcessEnv): number {
  const text = env[name];
  if (text === undefined || text.trim() === "") return fallback;
  const raw = Number(text);
  return Number.isFinite(raw) ? Math.min(max, Math.max(min, Math.trunc(raw))) : fallback;
}

export class WebRtcVoiceTransport {
  private readonly active = new Map<string, ActivePeer>();
  private readonly env: NodeJS.ProcessEnv;
  private readonly registry: LiveSessionRegistry;

  constructor(private readonly deps: WebRtcRuntimeDeps, env: NodeJS.ProcessEnv = process.env) {
    this.env = env;
    this.registry = getLiveSessionRegistry({
      store: deps.store,
      stt: deps.streamingStt!,
      ...(deps.tts ? { tts: deps.tts } : {}),
      ...(deps.liveDiagnostics ? { diagnostics: deps.liveDiagnostics } : {}),
      ...(deps.evolutionSink ? { evolutionSink: deps.evolutionSink } : {}),
    });
  }

  private canUse(user: User): void {
    if (!hasCapability(user.role, "voice")) throw new Error("capability_denied");
    if (!this.deps.config.realtimeVoice) throw new Error("realtime_voice_disabled");
    if (!this.deps.streamingStt || !(this.deps.streamingStt.healthCheck?.().ok ?? true)) throw new Error("streaming_stt_unavailable");
    if (this.deps.config.autoStartWorker && this.deps.worker && !this.deps.worker.isStarted()) throw new Error("worker_not_started");
    const maxSessions = maxNumber("GRIHA_LIVE_MAX_SESSIONS", 4, 1, 100, this.env);
    const maxPerUser = maxNumber("GRIHA_LIVE_MAX_SESSIONS_PER_USER", 2, 1, 20, this.env);
    const userCount = [...this.active.values()].filter((item) => !item.closed && item.userId === user.id).length;
    if (this.active.size >= maxSessions || userCount >= maxPerUser) throw new Error("too_many_sessions");
  }

  private finish(peer: ActivePeer, reason: string): void {
    if (peer.closed) return;
    peer.closed = true;
    peer.cleanup();
    this.deps.liveDiagnostics?.info("webrtc.peer_finish", { sessionId: peer.sessionId, userId: peer.userId, reason, sessionClosed: Boolean(peer.session?.isClosed()) }, peer.sessionId);
    if (peer.session && !peer.session.isClosed()) this.registry.detach(peer.session, peer.transportToken);
    try { peer.dc?.close(); } catch { /* ignore */ }
    void peer.pc.close().catch(() => undefined);
    this.active.delete(peer.id);
  }

  private attachDataChannel(peer: ActivePeer, channel: RTCDataChannel, user: User): void {
    peer.dc = channel;
    channel.binaryType = "nodebuffer";
    this.deps.liveDiagnostics?.info("webrtc.datachannel_attached", { sessionId: peer.sessionId, userId: user.id }, peer.sessionId);
    const maxBuffered = maxNumber("GRIHA_LIVE_MAX_OUTBOUND_BUFFERED_BYTES", 512 * 1024, 64 * 1024, 4 * 1024 * 1024, this.env);
    const queued: Array<string | Buffer> = [];
    let channelOpen = false;
    const send = (message: LiveServerMessage): void => {
      const text = JSON.stringify(message);
      if (peer.closed) return;
      if (!channelOpen || channel.readyState !== "open") {
        if (queued.length < 64) queued.push(text);
        return;
      }
      if (channel.bufferedAmount > maxBuffered) {
        this.deps.liveDiagnostics?.warn("webrtc.client_too_slow", { sessionId: peer.sessionId, bufferedAmount: channel.bufferedAmount, maxBuffered }, peer.sessionId);
        this.finish(peer, "client_too_slow");
        return;
      }
      try {
        channel.send(text);
      } catch (error) {
        this.deps.liveDiagnostics?.error("webrtc.send_failed", { sessionId: peer.sessionId, error }, peer.sessionId);
      }
    };
    let sessionTransportToken = 1;
    let session = this.registry.create({
      sessionId: peer.sessionId,
      user,
      send,
      transport: "webrtc",
      onClose: (reason) => this.finish(peer, reason),
    });
    peer.session = session;
    sessionTransportToken = session.getTransportToken();
    peer.transportToken = sessionTransportToken;
    const startTimer = setTimeout(() => {
      this.deps.liveDiagnostics?.warn("webrtc.start_timeout", { sessionId: session.getSessionId() }, session.getSessionId());
      if (!session.isClosed()) void session.close("start_timeout");
    }, 10_000);
    startTimer.unref?.();
    const previousCleanup = peer.cleanup;
    peer.cleanup = () => {
      previousCleanup();
      clearTimeout(startTimer);
    };
    const handleRaw = async (raw: string | Buffer): Promise<void> => {
      try {
        if (Buffer.isBuffer(raw)) {
          if (raw.length > 128 * 1024) {
            this.deps.liveDiagnostics?.warn("webrtc.binary_too_large", { sessionId: peer.sessionId, bytes: raw.length }, peer.sessionId);
            send({ type: "error", code: "message_too_large", retryable: false });
            return;
          }
          const frame = decodeLiveAudioFrame(raw);
          await session.handleMessage({ type: "audio.chunk", seq: frame.seq, pcm: frame.pcm.toString("base64"), sampleRate: LIVE_SAMPLE_RATE });
          return;
        }
        if (raw.length > 128 * 1024) {
          this.deps.liveDiagnostics?.warn("webrtc.text_too_large", { sessionId: peer.sessionId, bytes: raw.length }, peer.sessionId);
          send({ type: "error", code: "message_too_large", retryable: false });
          return;
        }
        let message: LiveClientMessage;
        try {
          message = parseLiveClientMessage(raw);
        } catch (error) {
          this.deps.liveDiagnostics?.warn("webrtc.message_invalid", { sessionId: peer.sessionId, bytes: raw.length, error }, peer.sessionId);
          throw error;
        }
        if (message.type === "session.start") clearTimeout(startTimer);
        if (message.type === "session.resume") {
          clearTimeout(startTimer);
          const resumed = await this.registry.resume({
            sessionId: message.sessionId,
            user,
            send,
            transport: "webrtc",
            lastSeq: message.lastSeq,
            onClose: (reason) => this.finish(peer, reason),
          });
          if ("error" in resumed) {
            this.deps.liveDiagnostics?.warn("webrtc.resume_failed", { sessionId: message.sessionId, error: resumed.error }, peer.sessionId);
            send({ type: "error", code: resumed.error, retryable: false });
            return;
          }
          this.deps.liveDiagnostics?.info("webrtc.resume_ok", { oldSessionId: session.getSessionId(), resumedSessionId: resumed.session.getSessionId(), replayed: resumed.replayed }, peer.sessionId);
          if (resumed.session !== session) {
            session.detachTransport(sessionTransportToken);
            const previous = session;
            session = resumed.session;
            peer.session = session;
            peer.transportToken = sessionTransportToken;
            void this.registry.close(previous.getSessionId(), "replaced_by_resume");
          }
          sessionTransportToken = session.getTransportToken();
          peer.transportToken = sessionTransportToken;
          return;
        }
        await session.handleMessage(message);
      } catch (error) {
        this.deps.liveDiagnostics?.warn("webrtc.message_error", { sessionId: peer.sessionId, error }, peer.sessionId);
        send({ type: "error", code: error instanceof LiveProtocolError ? error.code : "live_voice_error", message: error instanceof Error ? error.message : "live_voice_error", retryable: false });
      }
    };
    let chain = Promise.resolve();
    channel.onMessage.subscribe((raw) => {
      chain = chain.then(() => handleRaw(raw));
    });
    channel.stateChange.subscribe((state) => {
      this.deps.liveDiagnostics?.info("webrtc.datachannel_state", { sessionId: peer.sessionId, state }, peer.sessionId);
      if (state === "open") {
        channelOpen = true;
        while (queued.length > 0 && channel.readyState === "open") {
          const item = queued.shift()!;
          channel.send(item);
        }
      } else if (state === "closing" || state === "closed") {
        this.finish(peer, "datachannel_closed");
      }
    });
  }

  async createOffer(user: User, input: WebRtcOfferInput): Promise<WebRtcOfferResult> {
    this.deps.liveDiagnostics?.info("webrtc.offer_received", { userId: user.id, role: user.role, hasConversationId: Boolean(input.conversationId), sdpLength: input.sdp.length, activePeers: this.active.size, sttHealth: this.deps.streamingStt?.healthCheck?.() ?? null, workerStarted: this.deps.worker?.isStarted() ?? null });
    this.canUse(user);
    if (input.conversationId) {
      const conversation = this.deps.store.getConversation(input.conversationId);
      if (!conversation || conversation.tenantId !== user.tenantId || !this.deps.store.canAccessConversation(input.conversationId, user.tenantId, user.id)) {
        throw new Error("conversation_not_found");
      }
    }
    const sessionId = `lv_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const config: RTCPeerConnectionConfig = {
      iceServers: defaultWebRtcIceServers(this.env),
      iceUseIpv4: true,
      iceUseIpv6: true,
    };
    const pc = new RTCPeerConnection(config);
    const peer: ActivePeer = {
      id: sessionId,
      userId: user.id,
      pc,
      dc: null,
      session: null,
      sessionId,
      transportToken: 1,
      createdAt: Date.now(),
      closed: false,
      cleanup: () => undefined,
    };
    const connectTimer = setTimeout(() => this.finish(peer, "peer_connect_timeout"), maxNumber("GRIHA_WEBRTC_CONNECT_TIMEOUT_MS", 15_000, 1000, 60_000, this.env));
    connectTimer.unref?.();
    peer.cleanup = () => clearTimeout(connectTimer);
    this.active.set(sessionId, peer);
    this.deps.liveDiagnostics?.info("webrtc.peer_created", { sessionId, userId: user.id, iceServers: config.iceServers?.length ?? 0 }, sessionId);
    pc.onDataChannel.subscribe((channel) => {
      this.attachDataChannel(peer, channel, user);
    });
    const pcGone = (): void => this.finish(peer, "peer_connection_closed");
    pc.connectionStateChange.subscribe((state) => {
      if (state === "failed" || state === "closed" || state === "disconnected") pcGone();
    });
    try {
      await pc.setRemoteDescription({ type: "offer", sdp: input.sdp });
      const answer = await pc.createAnswer();
      const gathered = Promise.withResolvers<void>();
      let gatherTimer: NodeJS.Timeout | undefined;
      pc.iceGatheringStateChange.subscribe((state) => {
        if (state === "complete") gathered.resolve();
      });
      await pc.setLocalDescription(answer);
      if (pc.iceGatheringState === "complete") gathered.resolve();
      else {
        gatherTimer = setTimeout(gathered.resolve, maxNumber("GRIHA_WEBRTC_ICE_GATHER_TIMEOUT_MS", 2500, 100, 10_000, this.env));
        gatherTimer.unref?.();
        await gathered.promise;
      }
      clearTimeout(gatherTimer);
      gatherTimer = undefined;
      const sdp = pc.localDescription?.sdp;
      if (!sdp) throw new Error("webrtc_answer_missing");
      this.deps.liveDiagnostics?.info("webrtc.answer_ready", { sessionId, sdpLength: sdp.length, iceGatheringState: pc.iceGatheringState, connectionState: pc.connectionState }, sessionId);
      return { sessionId, sdp, type: "answer" };
    } catch (error) {
      this.deps.liveDiagnostics?.error("webrtc.offer_failed", { sessionId, error }, sessionId);
      this.finish(peer, "offer_failed");
      throw error;
    }
  }

  closeAll(): void {
    for (const peer of [...this.active.values()]) this.finish(peer, "server_closed");
  }

  activeCount(): number {
    return this.active.size;
  }
}
