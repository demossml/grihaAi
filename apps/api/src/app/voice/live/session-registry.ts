import type { User } from "@griha/secretary-core";
import type { SecretaryStore } from "@griha/secretary-data";
import type { TtsProvider } from "@griha/tts";
import type { LiveServerMessage } from "./protocol.js";
import type { StreamingSttProvider } from "./streaming-stt.js";
import { LiveVoiceSession } from "./live-session.js";
import type { LiveDiagnostics } from "./diagnostics.js";
import type { EvolutionSink } from "@griha/core";

export interface LiveSessionRegistryDeps {
  readonly store: SecretaryStore;
  readonly stt: StreamingSttProvider;
  readonly tts?: TtsProvider;
  readonly diagnostics?: LiveDiagnostics;
  readonly evolutionSink?: EvolutionSink;
  readonly now?: () => Date;
}

interface SessionEntry {
  session: LiveVoiceSession;
  user: User;
  transport: "ws" | "webrtc";
  detachTimer: ReturnType<typeof setTimeout> | null;
}

export interface ResumeSessionResult {
  readonly session: LiveVoiceSession;
  readonly replayed: number;
}

const REGISTRIES = new WeakMap<SecretaryStore, LiveSessionRegistry>();

export function getLiveSessionRegistry(deps: LiveSessionRegistryDeps): LiveSessionRegistry {
  const existing = REGISTRIES.get(deps.store);
  if (existing) return existing;
  const created = new LiveSessionRegistry(deps);
  REGISTRIES.set(deps.store, created);
  return created;
}

export class LiveSessionRegistry {
  private readonly entries = new Map<string, SessionEntry>();
  private readonly store: SecretaryStore;
  private readonly stt: StreamingSttProvider;
  private readonly tts?: TtsProvider;
  private readonly diagnostics?: LiveDiagnostics;
  private readonly evolutionSink?: EvolutionSink;
  private readonly now: () => Date;

  constructor(deps: LiveSessionRegistryDeps) {
    this.store = deps.store;
    this.stt = deps.stt;
    this.tts = deps.tts;
    this.diagnostics = deps.diagnostics;
    this.evolutionSink = deps.evolutionSink;
    this.now = deps.now ?? (() => new Date());
  }

  create(input: {
    sessionId: string;
    user: User;
    send: (message: LiveServerMessage) => void;
    onClose?: (reason: string) => void;
    transport: "ws" | "webrtc";
    initialEventSeq?: number;
  }): LiveVoiceSession {
    const session = new LiveVoiceSession({
      sessionId: input.sessionId,
      store: this.store,
      user: input.user,
      stt: this.stt,
      ...(this.tts ? { tts: this.tts } : {}),
      ...(this.diagnostics ? { diagnostics: this.diagnostics } : {}),
      ...(this.evolutionSink ? { evolutionSink: this.evolutionSink } : {}),
      send: input.send,
      transport: input.transport,
      ...(input.initialEventSeq !== undefined ? { initialEventSeq: input.initialEventSeq } : {}),
      onClose: (reason) => {
        this.entries.delete(input.sessionId);
        input.onClose?.(reason);
      },
    });
    const entry: SessionEntry = { session, user: input.user, transport: input.transport, detachTimer: null };
    this.entries.set(input.sessionId, entry);
    return session;
  }

  async resume(input: {
    sessionId: string;
    user: User;
    send: (message: LiveServerMessage) => void;
    onClose?: (reason: string) => void;
    transport: "ws" | "webrtc";
    lastSeq: number;
  }): Promise<ResumeSessionResult | { readonly error: "session_not_found" | "session_forbidden" | "session_expired" }> {
    const existing = this.entries.get(input.sessionId);
    if (existing) {
      if (existing.user.tenantId !== input.user.tenantId || existing.user.id !== input.user.id) {
        return { error: "session_forbidden" };
      }
      if (existing.session.isClosed()) {
        this.entries.delete(input.sessionId);
        return { error: "session_expired" };
      }
      if (existing.detachTimer) {
        clearTimeout(existing.detachTimer);
        existing.detachTimer = null;
      }
      const replayed = existing.session.attachTransport(input.send, (reason) => {
        this.entries.delete(input.sessionId);
        input.onClose?.(reason);
      }, input.lastSeq);
      return { session: existing.session, replayed };
    }

    const row = this.store.getLiveSession(input.sessionId);
    if (!row) return { error: "session_not_found" };
    if (String(row.tenant_id) !== input.user.tenantId || String(row.user_id) !== input.user.id) {
      return { error: "session_forbidden" };
    }
    if (String(row.status) !== "active") return { error: "session_expired" };
    const maxAgeRaw = Number(process.env.GRIHA_LIVE_SESSION_RESUME_MAX_AGE_MS ?? "");
    const maxAgeMs = Number.isFinite(maxAgeRaw) && maxAgeRaw > 0 ? maxAgeRaw : 10 * 60_000;
    const lastActivity = Date.parse(String(row.last_activity_at ?? row.created_at ?? ""));
    if (Number.isFinite(lastActivity) && this.now().getTime() - lastActivity > maxAgeMs) {
      this.store.updateLiveSession(input.sessionId, { status: "expired", closeReason: "resume_expired", closedAt: this.now().toISOString() });
      return { error: "session_expired" };
    }

    let state: Record<string, unknown> = {};
    try {
      state = JSON.parse(String(row.state_json ?? "{}")) as Record<string, unknown>;
    } catch {
      state = {};
    }
    let maxSeq = 0;
    try {
      maxSeq = this.store.maxLiveSessionEventSeq(input.sessionId);
    } catch {
      maxSeq = 0;
    }
    const session = this.create({
      sessionId: input.sessionId,
      user: input.user,
      send: input.send,
      transport: input.transport,
      initialEventSeq: maxSeq,
      ...(input.onClose ? { onClose: input.onClose } : {}),
    });
    // Do not emit reconstructed events to the sink until the resume replay is assembled.
    session.detachTransport();
    try {
      const audio = state.audioConfig && typeof state.audioConfig === "object" && !Array.isArray(state.audioConfig)
        ? (state.audioConfig as { format: "pcm_s16le"; sampleRate: number; channels: 1; frameMs: number })
        : undefined;
      const mode = state.mode === "push_to_talk" || state.mode === "addressed" || state.mode === "hands_free" ? state.mode : "hands_free";
      const dialogueMode = state.dialogueMode === "chat" || state.dialogueMode === "agent" ? state.dialogueMode : "auto";
      await session.startSession({
        type: "session.start",
        protocolVersion: Number(state.protocolVersion ?? row.protocol_version ?? 3),
        ...(typeof state.conversationId === "string" ? { conversationId: state.conversationId } : {}),
        dialogueMode,
        mode,
        ...(audio ? { audio } : {}),
      });
    } catch {
      this.entries.delete(input.sessionId);
      await session.close("resume_failed");
      return { error: "session_expired" };
    }
    const replayed = session.attachTransport(input.send, (reason) => {
      this.entries.delete(input.sessionId);
      input.onClose?.(reason);
    }, input.lastSeq);
    session.resumeActiveTurnWatcher();
    return { session, replayed };
  }

  detach(session: LiveVoiceSession, expectedToken?: number): void {
    const entry = this.entries.get(session.getSessionId());
    if (!entry || entry.session !== session || session.isClosed()) return;
    if (!session.detachTransport(expectedToken)) return;
    if (entry.detachTimer) clearTimeout(entry.detachTimer);
    const graceRaw = Number(process.env.GRIHA_LIVE_SESSION_GRACE_MS ?? "");
    const graceMs = Number.isFinite(graceRaw) && graceRaw >= 0 ? Math.floor(graceRaw) : 30_000;
    entry.detachTimer = setTimeout(() => {
      entry.detachTimer = null;
      if (!session.isAttached() && !session.isClosed()) {
        this.entries.delete(session.getSessionId());
        void session.close("session_grace_expired");
      }
    }, graceMs);
    entry.detachTimer.unref?.();
  }

  async close(sessionId: string, reason: string): Promise<void> {
    const entry = this.entries.get(sessionId);
    if (!entry) return;
    if (entry.detachTimer) clearTimeout(entry.detachTimer);
    entry.detachTimer = null;
    this.entries.delete(sessionId);
    await entry.session.close(reason);
  }

  get(sessionId: string): LiveVoiceSession | undefined {
    return this.entries.get(sessionId)?.session;
  }

  activeCount(): number {
    return this.entries.size;
  }

  closeAll(reason = "server_closed"): void {
    for (const [id, entry] of [...this.entries.entries()]) {
      if (entry.detachTimer) clearTimeout(entry.detachTimer);
      this.entries.delete(id);
      void entry.session.close(reason);
    }
  }

  /** Periodic cleanup for expired live_sessions/live_session_events rows. */
  cleanupExpired(retentionMs = 24 * 60 * 60_000): number {
    const cutoff = new Date(this.now().getTime() - retentionMs).toISOString();
    return this.store.deleteExpiredLiveSessions(cutoff);
  }
}
