import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { SttProvider } from "@griha/stt";
import { LIVE_SAMPLE_RATE } from "./protocol.js";

export interface StreamingSttHealth {
  ok: boolean;
  detail?: string;
}

/** Live speech uses a separate, low-latency model override when configured. */
export function resolveLiveSttModel(env: NodeJS.ProcessEnv = process.env): string {
  return env.GRIHA_STT_LIVE_MODEL?.trim() || env.GRIHA_STT_MODEL?.trim() || "base";
}

function repoRoot(): string {
  const override = process.env.GRIHA_REPO_ROOT?.trim();
  if (override) return path.resolve(override);
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../../..");
}

/** Resolve relative config paths from the repository root, never from the API process cwd. */
export function resolveSttScriptPath(configured?: string): string {
  const raw = configured?.trim() || "apps/agent/scripts/stt_stream.py";
  return path.isAbsolute(raw) ? raw : path.resolve(repoRoot(), raw);
}

function resolveSttPython(raw?: string): string {
  const value = raw?.trim() || process.env.GRIHA_STT_PYTHON?.trim() || "python3";
  if (path.isAbsolute(value) || !/[\\/]/.test(value)) return value;
  return path.resolve(repoRoot(), value);
}

export interface FinalTranscript {
  utteranceId: string;
  text: string;
  language?: string;
  confidence?: number;
  startTime?: number;
  endTime?: number;
  model?: string;
  audioMs?: number;
  durationMs?: number;
}

export interface StreamingSttCallbacks {
  onPartial: (utteranceId: string, text: string) => void;
  onFinal: (result: FinalTranscript) => void;
  onEndpoint: (utteranceId: string) => void;
  onError: (error: Error) => void;
}

export interface StreamingSttSession {
  startUtterance(utteranceId: string): void;
  pushAudio(frame: Buffer): Promise<void> | void;
  partial(): Promise<void> | void;
  endUtterance(utteranceId?: string): Promise<FinalTranscript | null>;
  close(): Promise<void>;
}

export interface StreamingSttProvider {
  readonly id: string;
  readonly supportsPartial?: boolean;
  healthCheck?(): StreamingSttHealth;
  createSession(callbacks: StreamingSttCallbacks, options?: { language?: string }): StreamingSttSession;
}

export function pcm16ToWav(pcm: Buffer, sampleRate = LIVE_SAMPLE_RATE): Buffer {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

/** Deterministic streaming provider for tests and local development. */
export class MockStreamingSttProvider implements StreamingSttProvider {
  readonly id = "mock-streaming";
  readonly supportsPartial = true;
  healthCheck(): StreamingSttHealth {
    return { ok: true, detail: "mock_streaming" };
  }

  constructor(
    private readonly finalText = "тестовое голосовое сообщение",
    private readonly partialText = "тестовое",
  ) {}

  createSession(callbacks: StreamingSttCallbacks): StreamingSttSession {
    let utteranceId = "";
    let bytes = 0;
    let partialSent = false;
    return {
      startUtterance: (id: string) => {
        utteranceId = id;
        bytes = 0;
        partialSent = false;
      },
      pushAudio: (frame: Buffer) => {
        bytes += frame.length;
      },
      partial: () => {
        if (!utteranceId || bytes === 0 || partialSent) return;
        partialSent = true;
        callbacks.onPartial(utteranceId, this.partialText);
      },
      endUtterance: async (explicitId?: string) => {
        if (!utteranceId) return null;
        const current = explicitId ?? utteranceId;
        if (utteranceId === current) utteranceId = "";
        const result: FinalTranscript = {
          utteranceId: current,
          text: bytes > 0 ? this.finalText : "",
          language: "ru",
          confidence: 0.9,
        };
        if (result.text) callbacks.onFinal(result);
        callbacks.onEndpoint(current);
        return result;
      },
      close: async () => {
        utteranceId = "";
        bytes = 0;
      },
    };
  }
}

/** Wraps an existing non-streaming SttProvider: one call per completed utterance, never per audio packet. */
export class BufferedStreamingSttProvider implements StreamingSttProvider {
  readonly id: string;
  readonly supportsPartial = false;
  healthCheck(): StreamingSttHealth {
    return { ok: true, detail: "buffered_fallback" };
  }

  constructor(private readonly provider: SttProvider) {
    this.id = `buffered-${provider.id}`;
  }

  createSession(callbacks: StreamingSttCallbacks, options: { language?: string } = {}): StreamingSttSession {
    let utteranceId = "";
    let chunks: Buffer[] = [];
    return {
      startUtterance: (id: string) => {
        utteranceId = id;
        chunks = [];
      },
      pushAudio: (frame: Buffer) => {
        if (utteranceId) chunks.push(Buffer.from(frame));
      },
      partial: () => {
        // The buffered provider has no incremental decoder; final arrives at endpoint.
      },
      endUtterance: async (explicitId?: string) => {
        if (!utteranceId) return null;
        const current = explicitId ?? utteranceId;
        const pcm = Buffer.concat(chunks);
        if (utteranceId === current) utteranceId = "";
        chunks = [];
        if (pcm.length === 0) {
          callbacks.onEndpoint(current);
          return null;
        }
        try {
          const result = await this.provider.transcribe({
            audio: pcm16ToWav(pcm),
            mime: "audio/wav",
            ...(options.language ? { language: options.language } : {}),
          });
          const final: FinalTranscript = {
            utteranceId: current,
            text: result.text.trim(),
            ...(result.language ? { language: result.language } : {}),
            ...(result.durationMs !== undefined ? { durationMs: result.durationMs } : {}),
          };
          if (final.text) callbacks.onFinal(final);
          callbacks.onEndpoint(current);
          return final;
        } catch (error) {
          callbacks.onError(error instanceof Error ? error : new Error("stt_failed"));
          callbacks.onEndpoint(current);
          return null;
        }
      },
      close: async () => {
        utteranceId = "";
        chunks = [];
      },
    };
  }
}

interface PendingFinal {
  resolve: (result: FinalTranscript | null) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

/**
 * Long-lived faster-whisper worker: the model is loaded once per session, and the
 * Python process receives JSONL commands over stdin/stdout instead of spawning per packet.
 */
export class LocalStreamingSttProvider implements StreamingSttProvider {
  readonly id = "local-streaming";
  readonly supportsPartial = true;
  private readonly scriptPath: string;
  private readonly pythonPath: string;
  private healthCache: { at: number; result: StreamingSttHealth } | null = null;

  constructor(
    private readonly opts: {
      scriptPath?: string;
      pythonPath?: string;
      model?: string;
      language?: string;
      timeoutMs?: number;
    } = {},
  ) {
    this.scriptPath = resolveSttScriptPath(opts.scriptPath);
    this.pythonPath = resolveSttPython(opts.pythonPath);
  }

  healthCheck(): StreamingSttHealth {
    const now = Date.now();
    if (this.healthCache && now - this.healthCache.at < 30_000) return this.healthCache.result;
    let result: StreamingSttHealth;
    if (!fs.existsSync(this.scriptPath)) {
      result = { ok: false, detail: `stt_stream_script_missing:${this.scriptPath}` };
    } else {
      const check = spawnSync(this.pythonPath, ["-c", "import faster_whisper"], {
        timeout: 5000,
        encoding: "utf8",
      });
      if (check.error) {
        result = { ok: false, detail: `stt_python_unavailable:${check.error.message}` };
      } else if (check.status !== 0) {
        const tail = `${check.stderr ?? ""}${check.stdout ?? ""}`.trim().split(/\r?\n/).filter(Boolean).at(-1);
        result = { ok: false, detail: `stt_dependency_missing:${(tail ?? `exit_${check.status}`).slice(0, 240)}` };
      } else {
        result = { ok: true, detail: "local_streaming_ready" };
      }
    }
    this.healthCache = { at: now, result };
    return result;
  }

  createSession(callbacks: StreamingSttCallbacks, options: { language?: string } = {}): StreamingSttSession {
    const script = this.scriptPath;
    const python = this.pythonPath;
    const model = this.opts.model ?? resolveLiveSttModel();
    const language = options.language ?? this.opts.language ?? process.env.GRIHA_STT_LANGUAGE;
    const timeoutMs = this.opts.timeoutMs ?? 60_000;
    const args = [script, "--model", model, ...(language ? ["--language", language] : [])];
    let child: ChildProcessWithoutNullStreams;
    try {
      child = spawn(python, args, { stdio: ["pipe", "pipe", "pipe"] });
    } catch (error) {
      callbacks.onError(error instanceof Error ? error : new Error("stt_stream_spawn_failed"));
      return {
        startUtterance: () => {},
        pushAudio: () => {},
        partial: () => {},
        endUtterance: async () => null,
        close: async () => {},
      };
    }

    let currentUtteranceId = "";
    const pendingFinals = new Map<string, PendingFinal>();
    const seenFinalIds = new Set<string>();
    let partialInFlight = false;
    let lastPartialSentAt = 0;
    let closed = false;
    let failureReported = false;
    let stdoutBuffer = "";
    let stderrTail = "";
    const ready = Promise.withResolvers<void>();
    const readyTimer = setTimeout(() => ready.reject(new Error("stt_stream_start_timeout")), Math.min(timeoutMs, 15_000));
    readyTimer.unref?.();
    void ready.promise.catch(() => undefined);

    const settlePending = (utteranceId: string | undefined, result: FinalTranscript | null, error?: Error): void => {
      if (!utteranceId) return;
      const pending = pendingFinals.get(utteranceId);
      if (!pending) return;
      pendingFinals.delete(utteranceId);
      clearTimeout(pending.timer);
      if (error) pending.reject(error);
      else pending.resolve(result);
    };

    const failChild = (error: Error): void => {
      if (closed) return;
      closed = true;
      ready.reject(error);
      if (!failureReported) {
        failureReported = true;
        callbacks.onError(error);
      }
      for (const [id] of [...pendingFinals]) settlePending(id, null, error);
    };

    child.stdin.on("error", (error: Error) => {
      failChild(new Error(`stt_stream_stdin_error: ${error.message}`));
    });
    child.stdout.on("error", (error: Error) => {
      failChild(new Error(`stt_stream_stdout_error: ${error.message}`));
    });
    child.stderr.on("error", (error: Error) => {
      failChild(new Error(`stt_stream_stderr_error: ${error.message}`));
    });

    child.stdout.on("data", (chunk: Buffer | string) => {
      stdoutBuffer += String(chunk);
      let newlineIndex = stdoutBuffer.indexOf("\n");
      while (newlineIndex >= 0) {
        const line = stdoutBuffer.slice(0, newlineIndex).trim();
        stdoutBuffer = stdoutBuffer.slice(newlineIndex + 1);
        newlineIndex = stdoutBuffer.indexOf("\n");
        if (!line) continue;
        let event: unknown;
        try {
          event = JSON.parse(line);
        } catch {
          continue;
        }
        if (!event || typeof event !== "object") continue;
        const record = event as Record<string, unknown>;
        if (record.type === "ready") {
          ready.resolve();
          continue;
        }
        if (record.type === "partial") {
          partialInFlight = false;
          if (typeof record.text === "string") {
            const id = typeof record.utteranceId === "string" ? record.utteranceId : currentUtteranceId;
            if (id && record.text.trim()) callbacks.onPartial(id, record.text.trim());
          }
          continue;
        }
        if (record.type === "final") {
          partialInFlight = false;
          const id = typeof record.utteranceId === "string" ? record.utteranceId : currentUtteranceId;
          if (seenFinalIds.has(id)) {
            settlePending(id, null);
            continue;
          }
          seenFinalIds.add(id);
          const text = typeof record.text === "string" ? record.text.trim() : "";
          const result: FinalTranscript = {
            utteranceId: id,
            text,
            ...(typeof record.language === "string" ? { language: record.language } : {}),
            ...(typeof record.confidence === "number" ? { confidence: record.confidence } : {}),
            ...(typeof record.model === "string" ? { model: record.model } : {}),
            ...(typeof record.audioMs === "number" ? { audioMs: record.audioMs } : {}),
            ...(typeof record.durationMs === "number" ? { durationMs: record.durationMs } : {}),
          };
          if (text) callbacks.onFinal(result);
          callbacks.onEndpoint(id);
          settlePending(id, result);
          continue;
        }
        if (record.type === "error") {
          partialInFlight = false;
          const error = new Error(typeof record.error === "string" ? record.error : "stt_stream_error");
          ready.reject(error);
          callbacks.onError(error);
          settlePending(typeof record.utteranceId === "string" ? record.utteranceId : undefined, null, error);
        }
      }
    });
    child.stderr.on("data", (chunk: Buffer | string) => {
      stderrTail = `${stderrTail}${String(chunk)}`.slice(-1000);
    });
    child.on("error", (error) => {
      const wrapped = new Error(`stt_stream_spawn_failed: ${error.message}`);
      ready.reject(wrapped);
      callbacks.onError(wrapped);
      for (const [id] of [...pendingFinals]) settlePending(id, null, wrapped);
    });
    child.on("close", (code) => {
      if (closed) return;
      closed = true;
      const error = new Error(stderrTail.trim() || `stt_stream_exited_${code ?? 0}`);
      ready.reject(error);
      if (!failureReported) {
        failureReported = true;
        callbacks.onError(error);
      }
      for (const [id] of [...pendingFinals]) settlePending(id, null, error);
    });

    const send = (payload: Record<string, unknown>): void => {
      if (closed || child.stdin.destroyed || child.stdin.writableEnded || !child.stdin.writable) return;
      try {
        child.stdin.write(`${JSON.stringify(payload)}\n`, (error) => {
          if (error) failChild(new Error(`stt_stream_stdin_error: ${error.message}`));
        });
      } catch (error) {
        failChild(new Error(`stt_stream_stdin_error: ${error instanceof Error ? error.message : "write_failed"}`));
      }
    };

    return {
      startUtterance: (utteranceId: string) => {
        currentUtteranceId = utteranceId;
        send({ type: "start", utteranceId });
      },
      pushAudio: (frame: Buffer) => {
        if (!currentUtteranceId) return;
        send({ type: "audio", utteranceId: currentUtteranceId, pcm: frame.toString("base64") });
      },
      partial: async () => {
        if (!currentUtteranceId || partialInFlight) return;
        const now = Date.now();
        if (now - lastPartialSentAt < 750) return;
        await ready.promise.catch(() => undefined);
        if (!currentUtteranceId || partialInFlight) return;
        partialInFlight = true;
        lastPartialSentAt = now;
        send({ type: "partial", utteranceId: currentUtteranceId });
      },
      endUtterance: async (explicitId?: string) => {
        const utteranceId = explicitId ?? currentUtteranceId;
        if (!utteranceId) return null;
        if (currentUtteranceId === utteranceId) currentUtteranceId = "";
        try {
          await ready.promise;
        } catch (error) {
          callbacks.onError(error instanceof Error ? error : new Error("stt_stream_not_ready"));
          callbacks.onEndpoint(utteranceId);
          return null;
        }
        if (seenFinalIds.has(utteranceId)) return null;
        const deferred = Promise.withResolvers<FinalTranscript | null>();
        const timer = setTimeout(() => {
          const pending = pendingFinals.get(utteranceId);
          if (pending?.timer === timer) {
            pendingFinals.delete(utteranceId);
            const error = new Error("stt_stream_final_timeout");
            callbacks.onError(error);
            callbacks.onEndpoint(utteranceId);
            deferred.reject(error);
          }
        }, timeoutMs);
        timer.unref?.();
        pendingFinals.set(utteranceId, { resolve: deferred.resolve, reject: deferred.reject, timer });
        send({ type: "end", utteranceId });
        return deferred.promise.catch(() => null);
      },
      close: async () => {
        if (closed) return;
        closed = true;
        for (const [id] of [...pendingFinals]) settlePending(id, null, new Error("stt_stream_closed"));
        try {
          child.stdin.end();
        } catch {
          // ignore
        }
        setTimeout(() => {
          if (!child.killed && child.exitCode === null) child.kill("SIGTERM");
        }, 500).unref?.();
      },
    };
  }
}

export function createStreamingSttProviderFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  existing?: SttProvider,
): StreamingSttProvider | undefined {
  const provider = (env.GRIHA_STT_PROVIDER ?? "").trim().toLowerCase();
  if (provider === "mock") {
    return new MockStreamingSttProvider(env.GRIHA_STT_MOCK_TEXT?.trim() || undefined);
  }
  if (provider === "local") {
    const configuredScript = env.GRIHA_STT_STREAM_SCRIPT?.trim();
    const legacyScript = env.GRIHA_STT_SCRIPT?.trim();
    let scriptPath: string;
    if (configuredScript) {
      scriptPath = resolveSttScriptPath(configuredScript);
    } else if (legacyScript) {
      const legacyResolved = resolveSttScriptPath(legacyScript);
      const sibling = path.join(path.dirname(legacyResolved), "stt_stream.py");
      scriptPath = path.basename(legacyResolved) === "stt_stream.py" || !fs.existsSync(sibling) ? legacyResolved : sibling;
    } else {
      scriptPath = resolveSttScriptPath();
    }
    if (!fs.existsSync(scriptPath) && existing) {
      return new BufferedStreamingSttProvider(existing);
    }
    return new LocalStreamingSttProvider({
      scriptPath,
      ...(env.GRIHA_STT_PYTHON?.trim() ? { pythonPath: env.GRIHA_STT_PYTHON.trim() } : {}),
      model: resolveLiveSttModel(env),
      ...(env.GRIHA_STT_LANGUAGE?.trim() ? { language: env.GRIHA_STT_LANGUAGE.trim() } : {}),
      ...(Number(env.GRIHA_STT_TIMEOUT_MS) > 0 ? { timeoutMs: Math.floor(Number(env.GRIHA_STT_TIMEOUT_MS)) } : {}),
    });
  }
  if (existing) return new BufferedStreamingSttProvider(existing);
  return undefined;
}
