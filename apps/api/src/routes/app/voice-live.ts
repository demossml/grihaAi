import { Hono } from "hono";
import { z } from "zod";
import { hasCapability } from "@griha/secretary-core";
import { appUser } from "../../app/auth/middleware.js";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { resolveLiveTransportConfig } from "../../app/voice/live/transport.js";
import { defaultWebRtcIceServers, WebRtcVoiceTransport, type WebRtcRuntimeDeps } from "../../app/voice/live/webrtc.js";
import { LIVE_PROTOCOL_VERSION } from "../../app/voice/live/protocol.js";
import { sanitizeValue } from "../../app/voice/live/diagnostics.js";
import { randomUUID } from "node:crypto";

const OfferSchema = z.object({
  type: z.literal("offer"),
  sdp: z.string().min(20).max(200_000),
  conversationId: z.string().min(1).max(120).optional(),
  dialogueMode: z.enum(["auto", "chat", "agent"]).optional(),
});
const ClientDiagnosticsSchema = z.object({
  clientId: z.string().max(120).optional(),
  sessionId: z.string().max(120).optional(),
  reason: z.string().max(120).optional(),
  entries: z.array(z.object({
    ts: z.string().max(80).optional(),
    level: z.string().max(20).optional(),
    event: z.string().max(120).optional(),
    data: z.unknown().optional(),
  })).max(200),
});

export function createVoiceLiveRoutes(deps?: WebRtcRuntimeDeps): Hono {
  const app = new Hono();
  const webrtc = deps ? new WebRtcVoiceTransport(deps) : null;

  app.get("/diagnostics", (c) => {
    try {
      const user = appUser(c);
      if (!hasCapability(user.role, "voice")) throw new AppError(403, "capability_denied", { capability: "voice" });
      const limitRaw = Number(c.req.query("limit") ?? 200);
      const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(500, Math.floor(limitRaw))) : 200;
      const sttHealth = deps?.streamingStt?.healthCheck?.() ?? { ok: Boolean(deps?.streamingStt) };
      const ttsHealth = deps?.tts?.healthCheck?.() ?? { ok: Boolean(deps?.tts) };
      return c.json({
        ok: true,
        generatedAt: new Date().toISOString(),
        config: {
          realtimeVoice: Boolean(deps?.config.realtimeVoice),
          autoStartWorker: Boolean(deps?.config.autoStartWorker),
          workerStarted: Boolean(deps?.worker?.isStarted()),
          transport: resolveLiveTransportConfig(process.env).transport,
          allowedOriginsConfigured: (process.env.GRIHA_LIVE_ALLOWED_ORIGINS ?? "").split(",").filter((x) => x.trim()).length,
          diagnosticsLevel: process.env.GRIHA_LIVE_DIAG_LEVEL ?? "info",
          diagnosticsStdout: process.env.GRIHA_LIVE_DIAGNOSTICS !== "0",
        },
        health: {
          streamingStt: { present: Boolean(deps?.streamingStt), id: deps?.streamingStt?.id ?? null, health: sttHealth },
          tts: { present: Boolean(deps?.tts), id: deps?.tts?.id ?? null, health: ttsHealth },
          webrtcAvailable: Boolean(webrtc && deps?.streamingStt),
        },
        protocol: {
          version: LIVE_PROTOCOL_VERSION,
          features: { semanticTurn: true, reconnect: true, addressedSpeech: true, preemptiveGeneration: true },
        },
        recentCount: deps?.liveDiagnostics?.count() ?? 0,
        recent: deps?.liveDiagnostics?.snapshot(limit) ?? [],
      });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/client-diagnostics", async (c) => {
    try {
      const user = appUser(c);
      if (!hasCapability(user.role, "voice")) throw new AppError(403, "capability_denied", { capability: "voice" });
      const parsed = ClientDiagnosticsSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const recorded = deps?.liveDiagnostics?.recordClient(parsed.data.reason ?? "client", parsed.data.clientId, parsed.data.entries) ?? 0;
      const errorEntries = parsed.data.entries.filter((entry) => entry.level === "error" || entry.level === "warn");
      if (deps?.evolutionSink && errorEntries.length > 0) {
        const occurredAt = new Date().toISOString();
        deps.evolutionSink.emit({
          event_id: `evt_live_client_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
          schema_version: "2.0",
          occurred_at: occurredAt,
          timestamp: occurredAt,
          event_name: "runtime.exception",
          event_type: "runtime.exception",
          severity: errorEntries.some((entry) => entry.level === "error") ? "ERROR" : "WARNING",
          source: "grisha_pwa",
          service: "secretary-pwa",
          correlation: {
            trace_id: parsed.data.sessionId ?? parsed.data.clientId ?? "live-client",
            conversation_id: undefined,
          },
          attributes: {
            component: "voice.live.client",
            module: "voice.live",
            stage: parsed.data.reason ?? "client",
            error_code: errorEntries[0]?.event ?? "client_diagnostic_error",
            error_type: "client_diagnostic_error",
            fingerprint: `voice.live:client:${parsed.data.reason ?? "client"}:${errorEntries[0]?.event ?? "unknown"}`,
            sessionId: parsed.data.sessionId ?? null,
            clientId: parsed.data.clientId ?? null,
            errorEntries: errorEntries.length,
            recorded,
          },
          body: { reason: parsed.data.reason ?? "client", sessionId: parsed.data.sessionId ?? null, entries: sanitizeValue(errorEntries.slice(0, 10)) },
          privacy: { redacted: true, truncated: false, classification: "internal" },
        });
      }
      return c.json({ ok: true, recorded });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/capabilities", (c) => {
    try {
      appUser(c);
      return c.json({
        ok: true,
        protocolVersion: LIVE_PROTOCOL_VERSION,
        features: { semanticTurn: true, reconnect: true, addressedSpeech: true, preemptiveGeneration: true },
        transport: resolveLiveTransportConfig(process.env),
        iceServers: defaultWebRtcIceServers(process.env),
        webrtcAvailable: Boolean(webrtc && deps?.streamingStt),
      });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/webrtc/offer", async (c) => {
    try {
      const user = appUser(c);
      if (!hasCapability(user.role, "voice")) throw new AppError(403, "capability_denied", { capability: "voice" });
      if (!webrtc) throw new AppError(503, "webrtc_unavailable");
      const parsed = OfferSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      try {
        const answer = await webrtc.createOffer(user, {
          sdp: parsed.data.sdp,
          ...(parsed.data.conversationId ? { conversationId: parsed.data.conversationId } : {}),
          ...(parsed.data.dialogueMode ? { dialogueMode: parsed.data.dialogueMode } : {}),
        });
        return c.json({ ok: true, ...answer });
      } catch (error) {
        const message = error instanceof Error ? error.message : "webrtc_offer_failed";
        if (message === "capability_denied") throw new AppError(403, "capability_denied");
        if (message === "too_many_sessions") throw new AppError(429, "too_many_sessions");
        if (message === "realtime_voice_disabled" || message === "streaming_stt_unavailable" || message === "worker_not_started") throw new AppError(503, message);
        throw new AppError(502, "webrtc_offer_failed", { message });
      }
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  return app;
}
