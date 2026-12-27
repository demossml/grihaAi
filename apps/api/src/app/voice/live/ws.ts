import { randomUUID } from "node:crypto";
import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer } from "ws";
import { hasCapability, type User } from "@griha/secretary-core";
import type { SecretaryRuntime } from "../../index.js";
import { APP_SESSION_COOKIE } from "../../auth/middleware.js";
import { LiveProtocolError, decodeLiveAudioFrame, parseLiveClientMessage, LIVE_SAMPLE_RATE, type LiveServerMessage } from "./protocol.js";
import { LiveVoiceSession } from "./live-session.js";
import { getLiveSessionRegistry } from "./session-registry.js";

export interface LiveVoiceWebSocketOptions {
  paths?: string[];
  maxSessionsPerUser?: number;
  maxSessions?: number;
}

const DEFAULT_PATHS = ["/api/app/voice/live", "/pult/api/app/voice/live"];

function parseCookies(header: string | undefined): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!header) return cookies;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index <= 0) continue;
    const key = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    try {
      cookies[key] = decodeURIComponent(value);
    } catch {
      cookies[key] = value;
    }
  }
  return cookies;
}

function originAllowed(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  const allowed = (process.env.GRIHA_LIVE_ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  if (allowed.includes(origin)) return true;
  try {
    const originUrl = new URL(origin);
    const host = req.headers.host ?? "";
    if (originUrl.host === host) return true;
    if (process.env.GRIHA_LIVE_TRUST_PROXY === "1") {
      const forwarded = req.headers["x-forwarded-host"];
      const first = Array.isArray(forwarded) ? forwarded[0] : forwarded;
      if (first && first.split(",")[0]?.trim() === originUrl.host) return true;
    }
    return false;
  } catch {
    return false;
  }
}

function rejectUpgrade(socket: Duplex, status: number, message: string): void {
  try {
    socket.write(`HTTP/1.1 ${status} ${message}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  } catch {
    // ignore
  }
  socket.destroy();
}

/**
 * Attaches the authenticated live-voice WebSocket ingress to an HTTP server.
 * The path sits behind the same cookie session as /api/app; the feature is gated
 * by GRIHA_SECRETARY_REALTIME=1 and streaming STT availability.
 */
export function attachLiveVoiceWebSocket(
  server: Server,
  runtime: SecretaryRuntime,
  options: LiveVoiceWebSocketOptions = {},
): WebSocketServer {
  const paths = new Set(options.paths ?? DEFAULT_PATHS);
  const maxSessionsPerUser = Math.max(1, options.maxSessionsPerUser ?? (Number(process.env.GRIHA_LIVE_MAX_SESSIONS_PER_USER ?? 2) || 2));
  const maxSessions = Math.max(1, options.maxSessions ?? (Number(process.env.GRIHA_LIVE_MAX_SESSIONS ?? 4) || 4));
  const activeByUser = new Map<string, Set<string>>();
  const activeSessions = new Set<string>();
  const registry = getLiveSessionRegistry({
    store: runtime.store,
    stt: runtime.streamingStt!,
    ...(runtime.tts ? { tts: runtime.tts } : {}),
  });
  const wss = new WebSocketServer({ noServer: true, maxPayload: 128 * 1024 });

  server.on("upgrade", (req, socket, head) => {
    let url: URL;
    try {
      url = new URL(req.url ?? "/", "http://localhost");
    } catch {
      rejectUpgrade(socket, 400, "Bad Request");
      return;
    }
    if (!paths.has(url.pathname)) return;
    if (!runtime.config.realtimeVoice) {
      rejectUpgrade(socket, 404, "Not Found");
      return;
    }
    if (!runtime.streamingStt || !(runtime.streamingStt.healthCheck?.().ok ?? true)) {
      rejectUpgrade(socket, 503, "Service Unavailable");
      return;
    }
    if (runtime.config.autoStartWorker && !runtime.worker.isStarted()) {
      rejectUpgrade(socket, 503, "Service Unavailable");
      return;
    }
    if (!originAllowed(req)) {
      rejectUpgrade(socket, 403, "Forbidden");
      return;
    }
    const cookies = parseCookies(req.headers.cookie);
    const token = cookies[APP_SESSION_COOKIE];
    const found = token ? runtime.store.getSession(token) : null;
    if (!found) {
      rejectUpgrade(socket, 401, "Unauthorized");
      return;
    }
    if (!hasCapability(found.user.role, "voice")) {
      rejectUpgrade(socket, 403, "Forbidden");
      return;
    }
    if (activeSessions.size >= maxSessions) {
      rejectUpgrade(socket, 429, "Too Many Requests");
      return;
    }
    const sessions = activeByUser.get(found.user.id) ?? new Set<string>();
    if (sessions.size >= maxSessionsPerUser) {
      rejectUpgrade(socket, 429, "Too Many Requests");
      return;
    }
    const sessionId = `lv_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
    sessions.add(sessionId);
    activeSessions.add(sessionId);
    activeByUser.set(found.user.id, sessions);

    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit("connection", ws, req, sessionId, found.user);
      ws.on("close", () => {
        activeSessions.delete(sessionId);
        const current = activeByUser.get(found.user.id);
        current?.delete(sessionId);
        if (current && current.size === 0) activeByUser.delete(found.user.id);
      });
    });
  });

  wss.on("connection", (ws: WebSocket, _req: IncomingMessage, sessionId: string, user: User) => {
    let closing = false;
    let lastPongAt = Date.now();
    const maxBufferedBytes = (() => {
      const raw = Number(process.env.GRIHA_LIVE_MAX_OUTBOUND_BUFFERED_BYTES ?? "");
      return Number.isFinite(raw) && raw > 0 ? Math.max(64 * 1024, Math.floor(raw)) : 512 * 1024;
    })();
    const send = (message: LiveServerMessage): void => {
      if (ws.readyState !== WebSocket.OPEN) return;
      if (ws.bufferedAmount > maxBufferedBytes) {
        if (!closing) {
          closing = true;
          try {
            ws.close(1013, "client_too_slow");
          } catch {
            // ignore
          }
        }
        return;
      }
      ws.send(JSON.stringify(message));
    };
    let sessionTransportToken = 1;
    let session: LiveVoiceSession = registry.create({
      sessionId,
      user,
      send,
      transport: "ws",
      onClose: (reason) => {
        if (closing) return;
        closing = true;
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) ws.close(1000, reason.slice(0, 120));
      },
    });
    sessionTransportToken = session.getTransportToken();
    const startTimer = setTimeout(() => {
      if (!session.isClosed()) void session.close("start_timeout");
    }, 10_000);
    startTimer.unref?.();

    const heartbeat = setInterval(() => {
      if (ws.readyState !== WebSocket.OPEN) return;
      if (Date.now() - lastPongAt > 30_000) {
        void session.close("heartbeat_timeout");
        try {
          ws.close(1001, "heartbeat_timeout");
        } catch {
          // ignore
        }
        return;
      }
      send({ type: "ping" });
    }, 15_000);
    heartbeat.unref?.();

    const maxSessionRaw = Number(process.env.GRIHA_LIVE_MAX_SESSION_MS ?? "");
    const maxSessionMs = Number.isFinite(maxSessionRaw) && maxSessionRaw > 0 ? Math.floor(maxSessionRaw) : 30 * 60_000;
    const maxSessionTimer = setTimeout(() => {
      if (!session.isClosed()) void session.close("session_time_limit");
    }, maxSessionMs);
    maxSessionTimer.unref?.();

    const handleRaw = async (raw: WebSocket.RawData, isBinary: boolean): Promise<void> => {
      try {
        if (isBinary) {
          const buffer = Array.isArray(raw) ? Buffer.concat(raw) : Buffer.isBuffer(raw) ? raw : Buffer.from(raw as ArrayBuffer);
          if (buffer.length > 128 * 1024) {
            send({ type: "error", code: "message_too_large", retryable: false });
            return;
          }
          const frame = decodeLiveAudioFrame(buffer);
          await session.handleMessage({
            type: "audio.chunk",
            seq: frame.seq,
            pcm: frame.pcm.toString("base64"),
            sampleRate: LIVE_SAMPLE_RATE,
          });
          return;
        }
        const text = typeof raw === "string" ? raw : Buffer.isBuffer(raw) ? raw.toString("utf8") : String(raw);
        if (text.length > 128 * 1024) {
          send({ type: "error", code: "message_too_large", retryable: false });
          return;
        }
        const message = parseLiveClientMessage(text);
        if (message.type === "session.start") clearTimeout(startTimer);
        if (message.type === "pong") {
          lastPongAt = Date.now();
          return;
        }
        if (message.type === "session.resume") {
          clearTimeout(startTimer);
          const resumed = await registry.resume({
            sessionId: message.sessionId,
            user,
            send,
            transport: "ws",
            lastSeq: message.lastSeq,
            onClose: (reason) => {
              if (closing) return;
              closing = true;
              if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) ws.close(1000, reason.slice(0, 120));
            },
          });
          if ("error" in resumed) {
            send({ type: "error", code: resumed.error, retryable: false });
            return;
          }
          if (resumed.session !== session) {
            session.detachTransport(sessionTransportToken);
            const previous = session;
            session = resumed.session;
            void registry.close(previous.getSessionId(), "replaced_by_resume");
          }
          sessionTransportToken = session.getTransportToken();
          return;
        }
        await session.handleMessage(message);
      } catch (error) {
        send({
          type: "error",
          code: error instanceof LiveProtocolError ? error.code : "live_voice_error",
          message: error instanceof Error ? error.message : "live_voice_error",
          retryable: false,
        });
      }
    };

    let chain = Promise.resolve();
    ws.on("message", (raw, isBinary) => {
      chain = chain.then(() => handleRaw(raw, isBinary));
    });
    const cleanup = (reason: string): void => {
      clearTimeout(startTimer);
      clearInterval(heartbeat);
      clearTimeout(maxSessionTimer);
      if (!session.isClosed()) {
        if (reason === "socket_closed" || reason === "socket_error") registry.detach(session, sessionTransportToken);
        else void registry.close(session.getSessionId(), reason);
      }
    };
    ws.on("close", () => cleanup("socket_closed"));
    ws.on("error", () => cleanup("socket_error"));
  });

  return wss;
}
