import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { z } from "zod";
import type { SecretaryStore } from "@griha/secretary-data";
import { SttProviderError, type SttProvider } from "@griha/stt";
import { TtsProviderError, type TtsProvider } from "@griha/tts";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";
import type { SecretaryAppConfig } from "../../app/config.js";

export interface VoiceRoutesOptions {
  store: SecretaryStore;
  config: SecretaryAppConfig;
  transcribe?: (audio: Buffer, mime: string, opts: { language?: string }) => Promise<string>;
  stt?: SttProvider;
  tts?: TtsProvider;
}

export function createVoiceRoutes(options: VoiceRoutesOptions): Hono {
  const { store, config } = options;
  const app = new Hono();

  const voicesFor = async (): Promise<string[]> => {
    if (!options.tts?.availableVoices) return [];
    try {
      return await options.tts.availableVoices();
    } catch {
      return [];
    }
  };

  app.get("/tts/health", async (c) => {
    try {
      appUser(c);
      const health = options.tts?.healthCheck?.() ?? { ok: Boolean(options.tts) };
      const voices = await voicesFor();
      return c.json({
        ok: health.ok,
        providerId: options.tts?.id ?? null,
        available: health.ok,
        ...(health.detail ? { detail: health.detail } : {}),
        ...(options.tts?.defaultVoice ? { defaultVoice: options.tts.defaultVoice } : {}),
        voices,
      });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/settings", async (c) => {
    try {
      const user = appUser(c);
      const settings = store.getVoiceSettings(user.id);
      const voices = await voicesFor();
      return c.json({
        ok: true,
        settings: {
          ...(settings.voice ? { voice: settings.voice } : {}),
          ...(settings.speed !== undefined ? { speed: settings.speed } : {}),
        },
        providerId: options.tts?.id ?? null,
        defaultVoice: options.tts?.defaultVoice ?? null,
        voices,
      });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.patch("/settings", async (c) => {
    try {
      const user = appUser(c);
      const parsed = z
        .object({
          voice: z.string().trim().max(80).optional(),
          speed: z.number().finite().min(0.5).max(2).optional(),
        })
        .safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const voices = await voicesFor();
      if (parsed.data.voice && voices.length > 0 && !voices.includes(parsed.data.voice)) {
        throw new AppError(400, "tts_voice_unknown");
      }
      const updated = store.setVoiceSettings(user.id, {
        ...(parsed.data.voice !== undefined ? { voice: parsed.data.voice } : {}),
        ...(parsed.data.speed !== undefined ? { speed: parsed.data.speed } : {}),
      });
      store.appendAudit({
        tenantId: user.tenantId,
        userId: user.id,
        action: "voice.settings.update",
        targetType: "user",
        targetId: user.id,
        meta: { ...(updated.voice ? { voice: updated.voice } : {}), ...(updated.speed !== undefined ? { speed: updated.speed } : {}) },
      });
      return c.json({ ok: true, settings: updated });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/transcribe", async (c) => {
    try {
      const user = appUser(c);
      const form = await c.req.formData();
      const file = form.get("audio");
    if (!file || typeof file === "string") throw new AppError(400, "audio_required");
    if (!options.transcribe && !options.stt) {
      throw new AppError(503, "stt_not_configured", {
        hint: "Set GRIHA_STT_BASE_URL/API_KEY or GRIHA_STT_PROVIDER=local/mock",
      });
    }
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
      const ext = mime.includes("wav") ? "wav" : mime.includes("ogg") ? "ogg" : mime.includes("mp3") ? "mp3" : mime.includes("mp4") || mime.includes("m4a") ? "m4a" : "webm";
      const assetId = `va_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
      const filePath = path.join(config.voiceDir, `${assetId}.${ext}`);
      // R-24: async write — file I/O must not block the event loop.
      await fs.promises.writeFile(filePath, buf, { mode: 0o600 });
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
      const startedAt = Date.now();
      let text: string;
      try {
        if (options.transcribe) {
          text = await options.transcribe(buf, mime, { ...(language ? { language } : {}) });
        } else {
          const result = await options.stt!.transcribe({
            audio: buf,
            mime,
            ...(language ? { language } : {}),
          });
          text = result.text;
        }
      } catch (error) {
        store.deleteVoiceAsset(stored.id);
        try { fs.unlinkSync(filePath); } catch { /* ignore cleanup */ }
        if (error instanceof SttProviderError) {
          throw new AppError(error.status && error.status >= 400 && error.status < 500 ? error.status : 502, error.code, {
            retryable: error.retryable,
          });
        }
        throw error;
      }
      const latencyMs = Date.now() - startedAt;
      store.appendAudit({
        tenantId: user.tenantId,
        userId: user.id,
        action: "voice.transcribe",
        targetType: "voice_asset",
        targetId: stored.id,
        meta: { latencyMs, sizeBytes: buf.length, mime },
      });
      return c.json({ ok: true, text, assetId: stored.id, latencyMs });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/tts", async (c) => {
    try {
      const user = appUser(c);
      if (!options.tts) throw new AppError(503, "tts_not_configured");
      const parsed = z.object({
        text: z.string().trim().min(1).max(4000),
        voice: z.string().optional(),
        speed: z.number().finite().min(0.5).max(2).optional(),
        format: z.enum(["mp3", "opus", "wav"]).optional(),
      }).safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const userSettings = store.getVoiceSettings(user.id);
      const requestedVoice = parsed.data.voice ?? userSettings.voice;
      const requestedSpeed = parsed.data.speed ?? userSettings.speed;
      const availableVoices = await voicesFor();
      const voiceUnsupported = Boolean(requestedVoice && availableVoices.length > 0 && !availableVoices.includes(requestedVoice));
      const effectiveVoice = voiceUnsupported ? undefined : requestedVoice;
      // R-23: daily TTS character quota (GRIHA_TTS_DAILY_CHARS, default 20 000 chars/day).
      const chars = parsed.data.text.length;
      const usedCharsToday = store.ttsCharsToday(user.tenantId, user.id);
      if (config.ttsDailyChars > 0 && usedCharsToday + chars > config.ttsDailyChars) {
        throw new AppError(429, "tts_daily_quota_exceeded", { limit: config.ttsDailyChars, used: usedCharsToday });
      }
      const startedAt = Date.now();
      const result = await options.tts.synthesize({
        text: parsed.data.text,
        ...(effectiveVoice ? { voice: effectiveVoice } : {}),
        ...(requestedSpeed !== undefined ? { speed: requestedSpeed } : {}),
        ...(parsed.data.format ? { format: parsed.data.format } : {}),
      });
      if (voiceUnsupported) {
        store.appendAudit({
          tenantId: user.tenantId,
          userId: user.id,
          action: "voice.tts.fallback",
          targetType: "tts",
          targetId: options.tts.id,
          meta: { requestedVoice, fallbackVoice: options.tts.defaultVoice ?? null },
        });
      }
      const latencyMs = Date.now() - startedAt;
      store.recordTtsChars(user.tenantId, user.id, chars);
      store.appendAudit({
        tenantId: user.tenantId,
        userId: user.id,
        action: "voice.tts",
        targetType: "tts",
        targetId: options.tts.id,
        meta: { latencyMs, chars, mime: result.mime, ...(effectiveVoice ? { voice: effectiveVoice } : {}), ...(requestedSpeed !== undefined ? { speed: requestedSpeed } : {}) },
      });
      return new Response(new Uint8Array(result.audio), {
        headers: {
          "Content-Type": result.mime,
          "Cache-Control": "no-store",
          "X-Voice-Latency-Ms": String(latencyMs),
        },
      });
    } catch (error) {
      if (error instanceof TtsProviderError) {
        return appErrorResponse(
          new AppError(error.status && error.status >= 400 && error.status < 500 ? error.status : 502, error.code, {
            retryable: error.retryable,
          }),
        );
      }
      return appErrorResponse(error);
    }
  });

  app.get("/assets/:id", async (c) => {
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
      const audio = await fs.promises.readFile(resolved).catch(() => null);
      if (!audio) throw new AppError(404, "asset_not_found");
      return new Response(new Uint8Array(audio), {
        headers: { "Content-Type": asset.mime, "Cache-Control": "private, max-age=300" },
      });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  return app;
}
