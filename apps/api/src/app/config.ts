import fs from "node:fs";
import path from "node:path";
import { getConfigDir, loadConfig } from "@griha/config";
import { generateMasterKey, parseMasterKey } from "@griha/providers";

export interface SecretaryAppConfig {
  enabled: boolean;
  devMode: boolean;
  autoStartWorker: boolean;
  ownerTelegramId?: string;
  masterKey: Buffer;
  appBaseUrl: string;
  voiceDir: string;
  attachmentsDir: string;
  maxAttachmentBytes: number;
  attachmentUserQuotaBytes: number;
  maxAudioBytes: number;
 voiceDailyBytes: number;
  ttsDailyChars: number;
  continuousVoice: boolean;
  realtimeVoice: boolean;
  devToken?: string;
  ffmpegPath: string;
  ffprobePath: string;
  mediaTempDir: string;
  mediaConcurrency: number;
  mediaTranscodeTimeoutMs: number;
  voiceNotes: boolean;
  videoNotes: boolean;
  voiceNoteMaxSec: number;
  videoNoteMaxSec: number;
  voiceNoteMaxBytes: number;
  videoNoteMaxBytes: number;
  voiceNoteTranscribe: boolean;
  roomVoiceAutotranscribe: boolean;
  kernelMode: "off" | "shadow" | "enforce";
  toolRegistryMode: "legacy" | "dual" | "canonical";
  runGraphMode: "legacy" | "shadow" | "enforce";
  memoryV2Mode: "off" | "shadow" | "enforce";
  subagentKernelMode: "legacy" | "dual" | "canonical";
  browserWorker: "off" | "shadow" | "enforce";
  actionCenter: boolean;
}

export interface SecretaryConfigOverrides {
  enabled?: boolean;
  devMode?: boolean;
  autoStartWorker?: boolean;
  ownerTelegramId?: string;
  masterKey?: Buffer | string;
  appBaseUrl?: string;
  voiceDir?: string;
  attachmentsDir?: string;
  maxAttachmentBytes?: number;
  attachmentUserQuotaBytes?: number;
  maxAudioBytes?: number;
 voiceDailyBytes?: number;
  ttsDailyChars?: number;
  continuousVoice?: boolean;
  realtimeVoice?: boolean;
  devToken?: string;
  ffmpegPath?: string;
  ffprobePath?: string;
  mediaTempDir?: string;
  mediaConcurrency?: number;
  mediaTranscodeTimeoutMs?: number;
  voiceNotes?: boolean;
  videoNotes?: boolean;
  voiceNoteMaxSec?: number;
  videoNoteMaxSec?: number;
  voiceNoteMaxBytes?: number;
  videoNoteMaxBytes?: number;
  voiceNoteTranscribe?: boolean;
  roomVoiceAutotranscribe?: boolean;
  kernelMode?: "off" | "shadow" | "enforce";
  toolRegistryMode?: "legacy" | "dual" | "canonical";
  runGraphMode?: "legacy" | "shadow" | "enforce";
  memoryV2Mode?: "off" | "shadow" | "enforce";
  subagentKernelMode?: "legacy" | "dual" | "canonical";
  browserWorker?: "off" | "shadow" | "enforce";
  actionCenter?: boolean;
}

function parseMode<T extends string>(raw: string | undefined, allowed: readonly T[], fallback: T): T {
  const normalized = (raw ?? "").trim().toLowerCase();
  return (allowed as readonly string[]).includes(normalized) ? (normalized as T) : fallback;
}

function resolveOwner(): string | undefined {
  const cfg = loadConfig();
  if (cfg?.ownerUserId) return String(cfg.ownerUserId);
  const env = process.env.GRIHA_MINI_OWNER_IDS ?? process.env.GRIHA_OWNER_ID ?? "";
  const first = env.split(",").map((s) => s.trim()).find(Boolean);
  return first;
}

function resolveMasterKey(override?: Buffer | string): Buffer {
  if (Buffer.isBuffer(override)) return override;
  if (typeof override === "string" && override.trim()) return parseMasterKey(override);
  const envKey = process.env.GRIHA_MASTER_KEY?.trim();
  if (envKey) return parseMasterKey(envKey);
  const file = path.join(getConfigDir(), "master.key");
  if (fs.existsSync(file)) {
    return parseMasterKey(fs.readFileSync(file, "utf8"));
  }
  const key = generateMasterKey();
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, key, { encoding: "utf8", mode: 0o600 });
  return parseMasterKey(key);
}

export function resolveSecretaryConfig(overrides: SecretaryConfigOverrides = {}): SecretaryAppConfig {
  const dir = getConfigDir();
  const enabled = overrides.enabled ?? process.env.GRIHA_SECRETARY_PWA === "1";
  const devMode = overrides.devMode ?? process.env.GRIHA_SECRETARY_DEV === "1";
  // dev-вход открывает owner-сессию без пароля: он недопустим ни в production,
  // ни в боевом PWA-режиме (GRIHA_SECRETARY_PWA=1), даже если NODE_ENV не задан.
  if (devMode && (process.env.NODE_ENV === "production" || process.env.GRIHA_SECRETARY_PWA === "1")) {
    throw new Error("GRIHA_SECRETARY_DEV is forbidden when NODE_ENV=production or GRIHA_SECRETARY_PWA=1");
  }
  const autoStartWorker = overrides.autoStartWorker ?? process.env.GRIHA_SECRETARY_WORKER === "1";
  return {
    enabled,
    devMode,
    autoStartWorker,
    ...(overrides.ownerTelegramId ?? resolveOwner() ? { ownerTelegramId: overrides.ownerTelegramId ?? resolveOwner() } : {}),
    masterKey: resolveMasterKey(overrides.masterKey),
    appBaseUrl: (overrides.appBaseUrl ?? process.env.GRIHA_APP_URL ?? "").replace(/\/+$/, ""),
    voiceDir: overrides.voiceDir ?? process.env.GRIHA_VOICE_DIR ?? path.join(dir, "voice"),
    attachmentsDir: overrides.attachmentsDir ?? process.env.GRIHA_ATTACHMENT_DIR ?? path.join(dir, "attachments"),
    maxAttachmentBytes: overrides.maxAttachmentBytes ?? Number(process.env.GRIHA_MAX_ATTACHMENT_BYTES ?? 20 * 1024 * 1024),
    attachmentUserQuotaBytes: (() => {
      const raw = overrides.attachmentUserQuotaBytes ?? Number(process.env.GRIHA_ATTACHMENT_USER_QUOTA_BYTES ?? 1024 * 1024 * 1024);
      return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 0;
    })(),
    maxAudioBytes: overrides.maxAudioBytes ?? 25 * 1024 * 1024,
    voiceDailyBytes: overrides.voiceDailyBytes ?? Number(process.env.GRIHA_VOICE_DAILY_BYTES ?? 50 * 1024 * 1024),
    ttsDailyChars: overrides.ttsDailyChars ?? (Number(process.env.GRIHA_TTS_DAILY_CHARS ?? "") > 0 ? Math.floor(Number(process.env.GRIHA_TTS_DAILY_CHARS)) : 20_000),
    continuousVoice: overrides.continuousVoice ?? process.env.GRIHA_CONTINUOUS_VOICE === "1",
    realtimeVoice: overrides.realtimeVoice ?? process.env.GRIHA_SECRETARY_REALTIME === "1",
    ffmpegPath: overrides.ffmpegPath ?? process.env.GRIHA_FFMPEG_PATH ?? "ffmpeg",
    ffprobePath: overrides.ffprobePath ?? process.env.GRIHA_FFPROBE_PATH ?? "ffprobe",
    mediaTempDir: overrides.mediaTempDir ?? process.env.GRIHA_MEDIA_TMP_DIR ?? path.join(dir, "media-tmp"),
    mediaConcurrency: Math.max(1, Math.floor(overrides.mediaConcurrency ?? (Number(process.env.GRIHA_MEDIA_WORKER_CONCURRENCY ?? "") > 0 ? Number(process.env.GRIHA_MEDIA_WORKER_CONCURRENCY) : 1))),
    mediaTranscodeTimeoutMs: Math.max(5_000, Math.floor(overrides.mediaTranscodeTimeoutMs ?? (Number(process.env.GRIHA_MEDIA_TRANSCODE_TIMEOUT_MS ?? "") > 0 ? Number(process.env.GRIHA_MEDIA_TRANSCODE_TIMEOUT_MS) : 120_000))),
    voiceNotes: overrides.voiceNotes ?? process.env.GRIHA_VOICE_NOTES !== "0",
    videoNotes: overrides.videoNotes ?? process.env.GRIHA_VIDEO_NOTES === "1",
    voiceNoteMaxSec: Math.max(1, Math.floor(overrides.voiceNoteMaxSec ?? (Number(process.env.GRIHA_VOICE_NOTE_MAX_SEC ?? "") > 0 ? Number(process.env.GRIHA_VOICE_NOTE_MAX_SEC) : 60))),
    videoNoteMaxSec: Math.max(1, Math.floor(overrides.videoNoteMaxSec ?? (Number(process.env.GRIHA_VIDEO_NOTE_MAX_SEC ?? "") > 0 ? Number(process.env.GRIHA_VIDEO_NOTE_MAX_SEC) : 60))),
    voiceNoteMaxBytes: Math.max(1024, Math.floor(overrides.voiceNoteMaxBytes ?? (Number(process.env.GRIHA_VOICE_NOTE_MAX_BYTES ?? "") > 0 ? Number(process.env.GRIHA_VOICE_NOTE_MAX_BYTES) : 15 * 1024 * 1024))),
    videoNoteMaxBytes: Math.max(1024, Math.floor(overrides.videoNoteMaxBytes ?? (Number(process.env.GRIHA_VIDEO_NOTE_MAX_BYTES ?? "") > 0 ? Number(process.env.GRIHA_VIDEO_NOTE_MAX_BYTES) : 20 * 1024 * 1024))),
    voiceNoteTranscribe: overrides.voiceNoteTranscribe ?? process.env.GRIHA_VOICE_NOTE_TRANSCRIBE !== "0",
    roomVoiceAutotranscribe: overrides.roomVoiceAutotranscribe ?? process.env.GRIHA_ROOM_VOICE_AUTOTRANSCRIBE === "1",
    kernelMode: overrides.kernelMode ?? parseMode(process.env.GRIHA_KERNEL_MODE, ["off", "shadow", "enforce"], "shadow"),
    toolRegistryMode: overrides.toolRegistryMode ?? parseMode(process.env.GRIHA_TOOL_REGISTRY_MODE, ["legacy", "dual", "canonical"], "dual"),
    runGraphMode: overrides.runGraphMode ?? parseMode(process.env.GRIHA_RUN_GRAPH_MODE, ["legacy", "shadow", "enforce"], "enforce"),
    memoryV2Mode: overrides.memoryV2Mode ?? parseMode(process.env.GRIHA_MEMORY_V2_MODE, ["off", "shadow", "enforce"], "shadow"),
    subagentKernelMode: overrides.subagentKernelMode ?? parseMode(process.env.GRIHA_SUBAGENT_KERNEL_MODE, ["legacy", "dual", "canonical"], "dual"),
    browserWorker: overrides.browserWorker ?? parseMode(process.env.GRIHA_BROWSER_WORKER, ["off", "shadow", "enforce"], "off"),
    actionCenter: overrides.actionCenter ?? process.env.GRIHA_ACTION_CENTER !== "0",
    ...(overrides.devToken ?? process.env.GRIHA_SECRETARY_DEV_TOKEN ? { devToken: overrides.devToken ?? process.env.GRIHA_SECRETARY_DEV_TOKEN } : {}),
  };
}
