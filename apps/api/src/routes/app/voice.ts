import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { z } from "zod";
import type { SecretaryStore } from "@griha/secretary-data";
import type { TtsProvider } from "@griha/tts";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";
import type { SecretaryAppConfig } from "../../app/config.js";

export interface VoiceRoutesOptions {
  store: SecretaryStore;
  config: SecretaryAppConfig;
  transcribe?: (audio: Buffer, mime: string, opts: { language?: string }) => Promise<string>;
  tts?: TtsProvider;
}

export function createVoiceRoutes(options: VoiceRoutesOptions): Hono {
  const { store, config } = options;
  const app = new Hono();

  app.post("/transcribe", async (c) => {
    try {
      const user = appUser(c);
      const form = await c.req.formData();
      const file = form.get("audio");
      if (!file || typeof file === "string") throw new AppError(400, "audio_required");
      if (!options.transcribe) throw new AppError(503, "stt_not_configured", { hint: "Set STT provider or use browser speech recognition" });
      const mime = file.type || "audio/webm";
      if (!mime.startsWith("audio/") && !mime.startsWith("video/webm")) throw new AppError(415, "unsupported_audio_mime");
      const size = typeof file.size === "number" ? file.size : 0;
      if (size > config.maxAudioBytes) throw new AppError(413, "audio_too_large");
      const buf = Buffer.from(await file.arrayBuffer());
      if (buf.length === 0) throw new AppError(400, "audio_empty");
      if (buf.length > config.maxAudioBytes) throw new AppError(413, "audio_too_large");
      const dayStart = new Date();
      dayStart.setUTCHours(0, 0, 0, 0);
      const usedToday = store.voiceBytesSince(user.tenantId, user.id, dayStart.toISOString());
      if (usedToday + buf.length > config.voiceDailyBytes) {
        throw new AppError(429, "voice_daily_quota_exceeded", { limit: config.voiceDailyBytes, used: usedToday });
      }
      fs.mkdirSync(config.voiceDir, { recursive: true, mode: 0o700 });
      const ext = mime.includes("wav") ? "wav" : mime.includes("ogg") ? "ogg" : mime.includes("mp3") ? "mp3" : "webm";
      const assetId = `va_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
      const filePath = path.join(config.voiceDir, `${assetId}.${ext}`);
      fs.writeFileSync(filePath, buf, { mode: 0o600 });
      const expiresAt = new Date(Date.now() + 7 * 86_400_000).toISOString();
      let stored: { id: string };
      try {
        stored = store.createVoiceAsset({
          id: assetId,
          tenantId: user.tenantId,
          userId: user.id,
          kind: "input",
          mime,
          path: filePath,
          sizeBytes: buf.length,
          expiresAt,
        });
      } catch (error) {
        try { fs.unlinkSync(filePath); } catch { /* ignore cleanup */ }
        throw error;
      }
      const language = typeof form.get("language") === "string" ? String(form.get("language")) : undefined;
      let text: string;
      try {
        text = await options.transcribe(buf, mime, { ...(language ? { language } : {}) });
      } catch (error) {
        store.deleteVoiceAsset(stored.id);
        try { fs.unlinkSync(filePath); } catch { /* ignore cleanup */ }
        throw error;
      }
      return c.json({ ok: true, text, assetId: stored.id });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/tts", async (c) => {
    try {
      appUser(c);
      if (!options.tts) throw new AppError(503, "tts_not_configured");
      const parsed = z.object({ text: z.string().trim().min(1).max(4000), voice: z.string().optional(), format: z.enum(["mp3", "opus", "wav"]).optional() }).safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const result = await options.tts.synthesize({
        text: parsed.data.text,
        ...(parsed.data.voice ? { voice: parsed.data.voice } : {}),
        ...(parsed.data.format ? { format: parsed.data.format } : {}),
      });
      return new Response(new Uint8Array(result.audio), { headers: { "Content-Type": result.mime, "Cache-Control": "no-store" } });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/assets/:id", (c) => {
    try {
      const user = appUser(c);
      const asset = store.getVoiceAsset(c.req.param("id"));
      if (!asset || asset.tenantId !== user.tenantId || asset.userId !== user.id) throw new AppError(404, "asset_not_found");
      if (asset.expiresAt && Date.parse(asset.expiresAt) <= Date.now()) {
        store.deleteVoiceAsset(asset.id);
        try { fs.unlinkSync(asset.path); } catch { /* ignore cleanup */ }
        throw new AppError(410, "asset_expired");
      }
      const resolved = path.resolve(asset.path);
      const voiceRoot = path.resolve(config.voiceDir);
      if (!resolved.startsWith(`${voiceRoot}${path.sep}`)) throw new AppError(404, "asset_not_found");
      if (!fs.existsSync(resolved)) throw new AppError(404, "asset_not_found");
      return new Response(new Uint8Array(fs.readFileSync(resolved)), {
        headers: { "Content-Type": asset.mime, "Cache-Control": "private, max-age=300" },
      });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  return app;
}
