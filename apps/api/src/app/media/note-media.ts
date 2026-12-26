import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { AttachmentRecord, NoteType, TranscriptStatus } from "@griha/secretary-core";
import type { SecretaryStore } from "@griha/secretary-data";
import type { SttProvider } from "@griha/stt";
import type { SecretaryAppConfig } from "../config.js";

const availabilityCache = new Map<string, boolean>();
const MAX_STDOUT_BYTES = 48 * 1024 * 1024;
const WAVEFORM_BARS = 64;

export class NoteMediaError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
  }
}

export function commandAvailable(command: string): boolean {
  const cached = availabilityCache.get(command);
  if (cached !== undefined) return cached;
  const result = spawnSync(command, ["-version"], { stdio: "ignore", timeout: 5_000 });
  const ok = result.status === 0;
  availabilityCache.set(command, ok);
  return ok;
}

function runCommand(command: string, args: string[], timeoutMs: number, maxStdout = MAX_STDOUT_BYTES): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let settled = false;
    const finish = (error?: Error): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(Buffer.concat(stdout));
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(new NoteMediaError("media_transcode_timeout"));
    }, timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => {
      stdoutBytes += chunk.length;
      if (stdoutBytes > maxStdout) {
        child.kill("SIGKILL");
        finish(new NoteMediaError("media_output_too_large"));
        return;
      }
      stdout.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderrBytes < 64 * 1024) stderr.push(chunk);
      stderrBytes += chunk.length;
    });
    child.on("error", () => finish(new NoteMediaError("media_tool_failed")));
    child.on("close", (code) => {
      if (code === 0) finish();
      else finish(new NoteMediaError("media_tool_failed"));
    });
  });
}

export interface MediaProbe {
  durationSec: number;
  hasAudio: boolean;
  hasVideo: boolean;
  width?: number;
  height?: number;
}

export interface NoteMediaOptions {
  store: SecretaryStore;
  config: SecretaryAppConfig;
  transcribe?: (audio: Buffer, mime: string, opts: { language?: string }) => Promise<string>;
  stt?: SttProvider;
  now?: () => Date;
}

export interface NoteTranscriptResult {
  status: TranscriptStatus;
  transcript?: string;
  record: AttachmentRecord | null;
}

function canonicalExt(kind: NoteType): string {
  return kind === "video_note" ? ".mp4" : ".m4a";
}

function canonicalMime(kind: NoteType): string {
  return kind === "video_note" ? "video/mp4" : "audio/mp4";
}

function noteMaxSec(config: SecretaryAppConfig, kind: NoteType): number {
  return kind === "video_note" ? config.videoNoteMaxSec : config.voiceNoteMaxSec;
}

export class NoteMediaService {
  private readonly options: NoteMediaOptions;
  private readonly queue: string[] = [];
  private readonly queued = new Set<string>();
  private active = 0;
  private idleWaiters: Array<() => void> = [];
  readonly available: boolean;

  constructor(options: NoteMediaOptions) {
    this.options = options;
    this.available = commandAvailable(options.config.ffmpegPath) && commandAvailable(options.config.ffprobePath);
  }

  canUpload(kind: NoteType): boolean {
    if (!this.available) return false;
    return kind === "video_note" ? this.options.config.videoNotes : this.options.config.voiceNotes;
  }

  shouldTranscribeRoomRoot(): boolean {
    return this.options.config.roomVoiceAutotranscribe;
  }

  enqueue(attachmentId: string): void {
    if (!this.available || this.queued.has(attachmentId)) return;
    this.queued.add(attachmentId);
    this.queue.push(attachmentId);
    void this.pump();
  }

  async recover(): Promise<void> {
    if (!this.available) return;
    for (const record of this.options.store.listPendingMediaNotes()) {
      this.enqueue(record.id);
    }
  }

  waitForIdle(): Promise<void> {
    if (this.active === 0 && this.queue.length === 0) return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }

  private resolveIdle(): void {
    if (this.active > 0 || this.queue.length > 0) return;
    const waiters = this.idleWaiters.splice(0);
    for (const resolve of waiters) resolve();
  }

  private async pump(): Promise<void> {
    if (!this.available) return;
    const concurrency = Math.max(1, this.options.config.mediaConcurrency);
    while (this.active < concurrency && this.queue.length > 0) {
      const id = this.queue.shift()!;
      this.queued.delete(id);
      this.active += 1;
      void this.processAttachment(id)
        .catch(() => undefined)
        .finally(() => {
          this.active -= 1;
          void this.pump();
          this.resolveIdle();
        });
    }
  }

  async waitForReady(attachmentId: string, timeoutMs = 30_000): Promise<AttachmentRecord | null> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const record = this.options.store.getAttachment(attachmentId);
      if (!record) return null;
      if (!record.noteType) return record;
      if (record.processingStatus === "ready" || record.processingStatus === "failed") return record;
      if (Date.now() >= deadline) return record;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  async transcribeAttachment(attachmentId: string): Promise<NoteTranscriptResult> {
    const record = await this.waitForReady(attachmentId);
    if (!record) return { status: "failed", record: null };
    if (!record.noteType) throw new NoteMediaError("not_a_note");
    if (record.processingStatus === "failed") {
      const updated = this.options.store.updateAttachment(record.id, { transcriptStatus: "failed" });
      return { status: "failed", record: updated };
    }
    if (record.transcriptStatus === "ready" && record.transcript) {
      return { status: "ready", transcript: record.transcript, record };
    }
    const transcribe = this.options.transcribe
      ?? (this.options.stt
        ? async (audio: Buffer, mime: string, opts: { language?: string }) => {
            const result = await this.options.stt!.transcribe({ audio, mime, ...(opts.language ? { language: opts.language } : {}) });
            return result.text;
          }
        : undefined);
    if (!this.options.config.voiceNoteTranscribe || !transcribe) {
      const updated = this.options.store.updateAttachment(record.id, { transcriptStatus: "disabled" });
      this.emitUpdated(updated);
      return { status: "disabled", record: updated };
    }
    const pending = this.options.store.updateAttachment(record.id, { transcriptStatus: "pending", transcript: null });
    this.emitUpdated(pending);
    let extractedPath: string | null = null;
    try {
      let audio: Buffer;
      let mime: string;
      if (record.mime.startsWith("audio/")) {
        audio = await fs.promises.readFile(record.path);
        mime = record.mime;
      } else {
        extractedPath = await this.extractAudioForStt(record);
        audio = await fs.promises.readFile(extractedPath);
        mime = "audio/mp4";
      }
      const text = (await transcribe(audio, mime, {})).trim().slice(0, 20_000);
      const updated = this.options.store.updateAttachment(record.id, { transcriptStatus: "ready", transcript: text });
      this.emitUpdated(updated);
      this.options.store.appendAudit({
        tenantId: record.tenantId,
        userId: record.userId,
        action: "media.note.transcribe",
        targetType: "attachment",
        targetId: record.id,
        meta: { noteType: record.noteType, chars: text.length },
      });
      return { status: "ready", transcript: text, record: updated };
    } catch {
      const updated = this.options.store.updateAttachment(record.id, { transcriptStatus: "failed" });
      this.emitUpdated(updated);
      return { status: "failed", record: updated };
    } finally {
      if (extractedPath) fs.rmSync(extractedPath, { force: true });
    }
  }

  async prepareForAi(attachmentId: string): Promise<NoteTranscriptResult> {
    return this.transcribeAttachment(attachmentId);
  }

  async processAttachment(attachmentId: string): Promise<void> {
    const store = this.options.store;
    const config = this.options.config;
    const initial = store.getAttachment(attachmentId);
    if (!initial?.noteType || initial.status === "deleted") return;
    if (initial.processingStatus === "ready") return;
    const kind = initial.noteType;
    const processing = store.updateAttachment(initial.id, { processingStatus: "processing", processingError: null });
    this.emitUpdated(processing);
    let workPath: string | null = null;
    let posterTemp: string | null = null;
    try {
      if (!this.available) throw new NoteMediaError("media_tools_unavailable");
      const probe = await this.probe(initial.path);
      const maxSec = noteMaxSec(config, kind);
      if (!Number.isFinite(probe.durationSec) || probe.durationSec <= 0) throw new NoteMediaError("media_probe_failed");
      if (probe.durationSec > maxSec + 0.5) throw new NoteMediaError("note_duration_exceeded");
      if (kind === "voice_note" && !probe.hasAudio) throw new NoteMediaError("unsupported_media_mime");
      if (kind === "video_note" && !probe.hasVideo) throw new NoteMediaError("unsupported_media_mime");
      if (probe.width && probe.width > 4096) throw new NoteMediaError("media_resolution_too_large");
      if (probe.height && probe.height > 4096) throw new NoteMediaError("media_resolution_too_large");
      await fs.promises.mkdir(config.attachmentsDir, { recursive: true, mode: 0o700 });
      await fs.promises.mkdir(config.mediaTempDir, { recursive: true, mode: 0o700 });
      const ext = canonicalExt(kind);
      const finalPath = path.join(config.attachmentsDir, `${initial.id}${ext}`);
      workPath = path.join(config.mediaTempDir, `${initial.id}.work${ext}`);
      const timeoutMs = config.mediaTranscodeTimeoutMs;
      if (kind === "voice_note") {
        await runCommand(
          config.ffmpegPath,
          [
            "-y", "-hide_banner", "-loglevel", "error", "-nostdin",
            "-i", initial.path,
            "-vn", "-ac", "1", "-ar", "24000",
            "-c:a", "aac", "-b:a", "48k",
            "-t", String(maxSec),
            "-movflags", "+faststart", "-map_metadata", "-1",
            workPath,
          ],
          timeoutMs,
          1024,
        );
      } else {
        await runCommand(
          config.ffmpegPath,
          [
            "-y", "-hide_banner", "-loglevel", "error", "-nostdin",
            "-i", initial.path,
            "-t", String(maxSec),
            "-vf", "scale=480:480:force_original_aspect_ratio=increase,crop=480:480,fps=25",
            "-c:v", "libx264", "-preset", "veryfast", "-crf", "28", "-maxrate", "900k", "-bufsize", "1800k",
            "-pix_fmt", "yuv420p",
            "-c:a", "aac", "-b:a", "64k", "-ar", "44100", "-ac", "1",
            "-movflags", "+faststart", "-map_metadata", "-1",
            workPath,
          ],
          timeoutMs,
          1024,
        );
        const posterPath = `${finalPath}.thumb.jpg`;
        posterTemp = path.join(config.mediaTempDir, `${initial.id}.thumb.jpg`);
        try {
          await runCommand(
            config.ffmpegPath,
            [
              "-y", "-hide_banner", "-loglevel", "error", "-nostdin",
              "-ss", probe.durationSec > 0.5 ? "0.5" : "0",
              "-i", workPath,
              "-frames:v", "1",
              "-vf", "scale=320:320:force_original_aspect_ratio=increase,crop=320:320",
              "-q:v", "4",
              posterTemp,
            ],
            timeoutMs,
            1024,
          );
          await fs.promises.rename(posterTemp, posterPath);
        } catch {
          fs.rmSync(posterTemp, { force: true });
          posterTemp = null;
        }
      }
      let waveform: number[] = [];
      try {
        if (kind === "voice_note" || probe.hasAudio) {
          waveform = await this.extractWaveform(workPath, timeoutMs);
        }
      } catch {
        waveform = [];
      }
      const stat = await fs.promises.stat(workPath);
      await fs.promises.rename(workPath, finalPath);
      workPath = null;
      if (initial.path !== finalPath) fs.rmSync(initial.path, { force: true });
      const updated = store.updateAttachment(initial.id, {
        path: finalPath,
        mime: canonicalMime(kind),
        sizeBytes: stat.size,
        durationMs: Math.round(probe.durationSec * 1000),
        ...(kind === "video_note" ? { width: 480, height: 480 } : {}),
        waveform,
        processingStatus: "ready",
        processingError: null,
      });
      this.emitUpdated(updated);
      store.appendAudit({
        tenantId: initial.tenantId,
        userId: initial.userId,
        action: "media.note.process",
        targetType: "attachment",
        targetId: initial.id,
        meta: { noteType: kind, durationMs: Math.round(probe.durationSec * 1000), sizeBytes: stat.size, bars: waveform.length },
      });
    } catch (error) {
      if (workPath) fs.rmSync(workPath, { force: true });
      if (posterTemp) fs.rmSync(posterTemp, { force: true });
      const code = error instanceof NoteMediaError ? error.code : "media_processing_failed";
      const failed = store.updateAttachment(initial.id, { processingStatus: "failed", processingError: code });
      this.emitUpdated(failed);
    }
  }

  private emitUpdated(record: AttachmentRecord | null): void {
    if (!record?.conversationId) return;
    const store = this.options.store;
    store.appendConversationEvent(record.conversationId, "attachment.updated", {
      conversationId: record.conversationId,
      attachmentId: record.id,
      messageId: record.messageId ?? null,
      processingStatus: record.processingStatus ?? "ready",
      transcriptStatus: record.transcriptStatus ?? "none",
      durationMs: record.durationMs ?? 0,
    });
  }

  async probe(filePath: string): Promise<MediaProbe> {
    const config = this.options.config;
    const stdout = await runCommand(
      config.ffprobePath,
      ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", filePath],
      Math.min(config.mediaTranscodeTimeoutMs, 30_000),
      8 * 1024 * 1024,
    );
    let parsed: {
      format?: { duration?: string | number };
      streams?: Array<{ codec_type?: string; width?: number; height?: number; duration?: string | number }>;
    };
    try {
      parsed = JSON.parse(stdout.toString("utf8")) as typeof parsed;
    } catch {
      throw new NoteMediaError("media_probe_failed");
    }
    const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
    const video = streams.find((stream) => stream.codec_type === "video");
    const audio = streams.find((stream) => stream.codec_type === "audio");
    let durationSec = Number(parsed.format?.duration ?? 0);
    if (!Number.isFinite(durationSec) || durationSec <= 0) {
      const streamDurations = streams.map((stream) => Number(stream.duration ?? 0)).filter((value) => Number.isFinite(value) && value > 0);
      durationSec = streamDurations.length > 0 ? Math.max(...streamDurations) : 0;
    }
    if (!Number.isFinite(durationSec) || durationSec <= 0) {
      durationSec = await this.measureDurationWithFfmpeg(filePath);
    }
    return {
      durationSec: Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 0,
      hasAudio: Boolean(audio),
      hasVideo: Boolean(video),
      ...(typeof video?.width === "number" && video.width > 0 ? { width: video.width } : {}),
      ...(typeof video?.height === "number" && video.height > 0 ? { height: video.height } : {}),
    };
  }

  private measureDurationWithFfmpeg(filePath: string): Promise<number> {
    const ffmpegPath = this.options.config.ffmpegPath;
    const timeoutMs = Math.min(this.options.config.mediaTranscodeTimeoutMs, 30_000);
    return new Promise<number>((resolve) => {
      const child = spawn(ffmpegPath, ["-hide_banner", "-i", filePath, "-f", "null", "-"], { stdio: ["ignore", "ignore", "pipe"] });
      let stderr = "";
      let settled = false;
      const finish = (): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const matches = [...stderr.matchAll(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/g)];
        if (matches.length === 0) {
          resolve(0);
          return;
        }
        const last = matches[matches.length - 1]!;
        resolve(Number(last[1]) * 3600 + Number(last[2]) * 60 + Number(last[3]));
      };
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        finish();
      }, timeoutMs);
      child.stderr.on("data", (chunk: Buffer) => {
        if (stderr.length < 200_000) stderr += chunk.toString("utf8");
      });
      child.on("error", finish);
      child.on("close", finish);
    });
  }

  private async extractWaveform(filePath: string, timeoutMs: number): Promise<number[]> {
    const pcm = await runCommand(
      this.options.config.ffmpegPath,
      ["-v", "error", "-nostdin", "-i", filePath, "-vn", "-ac", "1", "-ar", "8000", "-f", "s16le", "pipe:1"],
      timeoutMs,
      16 * 1024 * 1024,
    );
    const samples = Math.floor(pcm.length / 2);
    if (samples <= 0) return [];
    const bars = Math.min(WAVEFORM_BARS, Math.max(8, samples));
    const barSamples = Math.max(1, Math.floor(samples / bars));
    const values: number[] = [];
    for (let bar = 0; bar < bars; bar += 1) {
      const start = bar * barSamples;
      const end = bar === bars - 1 ? samples : Math.min(samples, start + barSamples);
      let sum = 0;
      let count = 0;
      for (let i = start; i < end; i += 1) {
        const sample = pcm.readInt16LE(i * 2) / 32768;
        sum += sample * sample;
        count += 1;
      }
      values.push(count > 0 ? Math.sqrt(sum / count) : 0);
    }
    const peak = Math.max(...values, 0);
    if (!Number.isFinite(peak) || peak <= 0) return values.map(() => 0);
    return values.map((value) => Math.max(1, Math.min(100, Math.round((value / peak) * 100))));
  }

  private async extractAudioForStt(record: AttachmentRecord): Promise<string> {
    const config = this.options.config;
    await fs.promises.mkdir(config.mediaTempDir, { recursive: true, mode: 0o700 });
    const out = path.join(config.mediaTempDir, `${record.id}.stt.m4a`);
    await runCommand(
      config.ffmpegPath,
      ["-y", "-hide_banner", "-loglevel", "error", "-nostdin", "-i", record.path, "-vn", "-ac", "1", "-ar", "16000", "-c:a", "aac", "-b:a", "32k", out],
      Math.min(config.mediaTranscodeTimeoutMs, 30_000),
      1024,
    );
    return out;
  }
}
