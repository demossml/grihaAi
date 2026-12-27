import { Hono } from "hono";
import { z } from "zod";
import { hasCapability } from "@griha/secretary-core";
import { appUser } from "../../app/auth/middleware.js";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { resolveLiveTransportConfig } from "../../app/voice/live/transport.js";
import { defaultWebRtcIceServers, WebRtcVoiceTransport, type WebRtcRuntimeDeps } from "../../app/voice/live/webrtc.js";
import { LIVE_PROTOCOL_VERSION } from "../../app/voice/live/protocol.js";

const OfferSchema = z.object({
  type: z.literal("offer"),
  sdp: z.string().min(20).max(200_000),
  conversationId: z.string().min(1).max(120).optional(),
  dialogueMode: z.enum(["auto", "chat", "agent"]).optional(),
});

export function createVoiceLiveRoutes(deps?: WebRtcRuntimeDeps): Hono {
  const app = new Hono();
  const webrtc = deps ? new WebRtcVoiceTransport(deps) : null;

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
