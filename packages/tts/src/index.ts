import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  defaultProviderUrlPolicy,
  validateProviderBaseUrl,
  type ProviderUrlPolicy,
} from "@griha/providers";

export interface TtsRequest {
  text: string;
  voice?: string;
  speed?: number;
  format?: "mp3" | "opus" | "wav";
  signal?: AbortSignal;
}

export interface TtsResult {
  audio: Buffer;
  mime: string;
}

export interface TtsHealth {
  ok: boolean;
  detail?: string;
}

export interface TtsProvider {
  readonly id: string;
  readonly defaultVoice?: string;
  healthCheck?(): TtsHealth;
  availableVoices?(): Promise<string[]> | string[];
  synthesize(req: TtsRequest): Promise<TtsResult>;
}

export interface TtsStreamChunk {
  audio: Buffer;
  mime: string;
  final?: boolean;
}

/** Optional streaming extension; providers without it use sentence-level fallback. */
export interface StreamingTtsProvider extends TtsProvider {
  synthesizeStream(req: TtsRequest, signal?: AbortSignal): AsyncIterable<TtsStreamChunk>;
}

function repoRoot(): string {
  const override = process.env.GRIHA_REPO_ROOT?.trim();
  if (override) return path.resolve(override);
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
}

export class TtsProviderError extends Error {
  readonly code: string;
  readonly status?: number;
  readonly retryable: boolean;

  constructor(code: string, options: { status?: number; retryable?: boolean; cause?: unknown } = {}) {
    super(code, { cause: options.cause });
    this.name = "TtsProviderError";
    this.code = code;
    this.status = options.status;
    this.retryable = options.retryable === true;
  }
}

/** Deterministic silent WAV (8 kHz mono 0.1s) for local dev/tests. */
export class MockTtsProvider implements StreamingTtsProvider {
  readonly id = "mock";
  readonly defaultVoice = "mock";

  healthCheck(): TtsHealth {
    return { ok: true, detail: "mock" };
  }

  availableVoices(): string[] {
    return ["mock"];
  }

  async *synthesizeStream(req: TtsRequest, signal?: AbortSignal): AsyncIterable<TtsStreamChunk> {
    if (signal?.aborted) return;
    const result = await this.synthesize(req);
    yield { audio: result.audio, mime: result.mime, final: true };
  }

  async synthesize(_req: TtsRequest): Promise<TtsResult> {
    const sampleRate = 8000;
    const samples = 800;
    const data = Buffer.alloc(samples * 2);
    const header = Buffer.alloc(44);
    header.write("RIFF", 0);
    header.writeUInt32LE(36 + data.length, 4);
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
    header.writeUInt32LE(data.length, 40);
    return { audio: Buffer.concat([header, data]), mime: "audio/wav" };
  }
}

/**
 * R-23: cap concurrent local Piper processes (default 2, GRIHA_LOCAL_TTS_CONCURRENCY)
 * so parallel requests do not saturate CPU.
 */
const ttsSlots: { active: number; queue: Array<() => void> } = { active: 0, queue: [] };

function ttsConcurrency(): number {
  const raw = Number(process.env.GRIHA_LOCAL_TTS_CONCURRENCY ?? "");
  return Number.isFinite(raw) && raw > 0 ? Math.min(8, Math.floor(raw)) : 2;
}

export async function withTtsSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (ttsSlots.active >= ttsConcurrency()) {
    await new Promise<void>((resolve) => ttsSlots.queue.push(resolve));
  }
  ttsSlots.active++;
  try {
    return await fn();
  } finally {
    ttsSlots.active--;
    const next = ttsSlots.queue.shift();
    if (next) next();
  }
}

/** Local Piper TTS adapter: stdin text -> WAV file. */
export class LocalTtsProvider implements TtsProvider {
  readonly id = "local";
  readonly defaultVoice = "piper";
  private readonly timeoutMs: number;
  private readonly piperBin: string;
  private readonly modelPath: string;
  private healthCache: { at: number; result: TtsHealth } | null = null;

  constructor(
    private readonly opts: {
      piperBin?: string;
      modelPath: string;
      timeoutMs?: number;
    },
  ) {
    if (!opts.modelPath) throw new TtsProviderError("tts_piper_model_required", { retryable: false });
    this.timeoutMs = opts.timeoutMs ?? 60_000;
    const bin = opts.piperBin?.trim() || "piper";
    this.piperBin = path.isAbsolute(bin) || !/[\\/]/.test(bin) ? bin : path.resolve(repoRoot(), bin);
    this.modelPath = path.isAbsolute(opts.modelPath) ? opts.modelPath : path.resolve(repoRoot(), opts.modelPath);
  }

  healthCheck(): TtsHealth {
    const now = Date.now();
    if (this.healthCache && now - this.healthCache.at < 30_000) return this.healthCache.result;
    let result: TtsHealth;
    if (!fs.existsSync(this.modelPath)) {
      result = { ok: false, detail: `tts_piper_model_missing:${this.modelPath}` };
    } else if (path.isAbsolute(this.piperBin) && !fs.existsSync(this.piperBin)) {
      result = { ok: false, detail: `tts_piper_bin_missing:${this.piperBin}` };
    } else {
      const check = spawnSync(this.piperBin, ["--help"], { timeout: 3000, stdio: "ignore" });
      if (check.error) result = { ok: false, detail: `tts_piper_unavailable:${check.error.message}` };
      else result = { ok: true, detail: "local_tts_ready" };
    }
    this.healthCache = { at: now, result };
    return result;
  }

  async synthesize(req: TtsRequest): Promise<TtsResult> {
    return withTtsSlot(() => this.synthesizeNow(req));
  }

  private async synthesizeNow(req: TtsRequest): Promise<TtsResult> {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griha-tts-"));
    const outPath = path.join(dir, `${randomUUID()}.wav`);
    try {
      const { promise, resolve, reject } = Promise.withResolvers<void>();
      const child = spawn(this.piperBin, ["--model", this.modelPath, "--output_file", outPath], {
        stdio: ["pipe", "ignore", "pipe"],
      });
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          child.kill("SIGKILL");
          reject(new TtsProviderError("tts_piper_timeout", { retryable: true }));
        }
      }, this.timeoutMs);
      let stderr = "";
      child.stderr?.on("data", (chunk: Buffer | string) => {
        if (stderr.length < 1000) stderr += String(chunk);
      });
      child.on("error", (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const notFound = typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
        reject(new TtsProviderError(notFound ? "tts_piper_not_found" : "tts_piper_failed", { retryable: false, cause: error }));
      });
      child.on("close", (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (code === 0) resolve();
        else reject(new TtsProviderError("tts_piper_failed", { retryable: false, cause: new Error(stderr || `exit_${code}`) }));
      });
      child.stdin?.end(req.text.slice(0, 4000));
      await promise;
      const audio = fs.readFileSync(outPath);
      if (audio.length === 0) throw new TtsProviderError("tts_empty_audio", { retryable: false });
      return { audio, mime: "audio/wav" };
    } catch (error) {
      if (error instanceof TtsProviderError) throw error;
      throw new TtsProviderError("tts_piper_failed", { retryable: false, cause: error });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
}

/** OpenAI-compatible /audio/speech adapter. */
export class OpenAiCompatibleTtsProvider implements TtsProvider {
  readonly id = "openai-compatible";
  readonly defaultVoice: string;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly voices: string[];

  constructor(
    private readonly opts: {
      baseUrl: string;
      apiKey: string;
      model?: string;
      voice?: string;
      voices?: string[];
      timeoutMs?: number;
      fetchImpl?: typeof fetch;
      policy?: ProviderUrlPolicy;
    },
  ) {
    this.defaultVoice = opts.voice ?? "alloy";
    this.voices = opts.voices && opts.voices.length > 0 ? [...opts.voices] : [];
    this.baseUrl = validateProviderBaseUrl(
      opts.baseUrl,
      opts.policy ?? defaultProviderUrlPolicy(),
    );
    this.timeoutMs = opts.timeoutMs ?? 60_000;
  }

  availableVoices(): string[] {
    return [...this.voices];
  }

  async synthesize(req: TtsRequest): Promise<TtsResult> {
    const fetchImpl = this.opts.fetchImpl ?? fetch;
    const format = req.format ?? "mp3";
    const requestedVoice = req.voice?.trim();
    const voice = requestedVoice && (this.voices.length === 0 || this.voices.includes(requestedVoice))
      ? requestedVoice
      : this.opts.voice ?? "alloy";
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.timeoutMs);
    const onAbort = () => controller.abort();
    if (req.signal) {
      if (req.signal.aborted) controller.abort();
      else req.signal.addEventListener("abort", onAbort, { once: true });
    }
    try {
      let res: Response;
      try {
        res = await fetchImpl(`${this.baseUrl}/audio/speech`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(this.opts.apiKey ? { Authorization: `Bearer ${this.opts.apiKey}` } : {}),
          },
          body: JSON.stringify({
            model: this.opts.model ?? "tts-1",
            input: req.text.slice(0, 4000),
            voice,
            ...(req.speed !== undefined ? { speed: req.speed } : {}),
            response_format: format,
          }),
          signal: controller.signal,
          redirect: "manual",
        });
      } catch (error) {
        if (timedOut) throw new TtsProviderError("tts_timeout", { retryable: true, cause: error });
        if (req.signal?.aborted) throw new TtsProviderError("tts_cancelled", { retryable: false, cause: error });
        throw new TtsProviderError("tts_network_error", { retryable: true, cause: error });
      }
      if (!res.ok) {
        await res.text().catch(() => "");
        const status = res.status;
        throw new TtsProviderError(`tts_http_${status}`, {
          status,
          retryable: status === 429 || status >= 500,
        });
      }
      let audio: Buffer;
      try {
        audio = Buffer.from(await res.arrayBuffer());
      } catch (error) {
        if (timedOut) throw new TtsProviderError("tts_timeout", { retryable: true, cause: error });
        throw new TtsProviderError("tts_invalid_response", { retryable: false, cause: error });
      }
      if (audio.length === 0) throw new TtsProviderError("tts_empty_audio", { retryable: false });
      return {
        audio,
        mime: format === "mp3" ? "audio/mpeg" : format === "opus" ? "audio/opus" : "audio/wav",
      };
    } finally {
      clearTimeout(timer);
      req.signal?.removeEventListener("abort", onAbort);
    }
  }
}

export function createTtsProviderFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl?: typeof fetch,
): TtsProvider | undefined {
  const provider = (env.GRIHA_TTS_PROVIDER ?? "").trim().toLowerCase();
  if (provider === "mock") return new MockTtsProvider();
  if (provider === "local") {
    const modelPath = env.GRIHA_PIPER_MODEL?.trim();
    if (!modelPath) throw new TtsProviderError("tts_piper_model_required", { retryable: false });
    const timeoutRaw = Number(env.GRIHA_PIPER_TIMEOUT_MS ?? env.GRIHA_TTS_TIMEOUT_MS);
    return new LocalTtsProvider({
      piperBin: env.GRIHA_PIPER_BIN?.trim() || "piper",
      modelPath,
      timeoutMs: Number.isFinite(timeoutRaw) && timeoutRaw > 0 ? Math.floor(timeoutRaw) : 60_000,
    });
  }
  const baseUrl = env.GRIHA_TTS_BASE_URL?.trim();
  if (!baseUrl) {
    if (provider && provider !== "openai" && provider !== "openai_compatible") {
      throw new TtsProviderError("tts_provider_unknown", { retryable: false });
    }
    return undefined;
  }
  const timeoutRaw = Number(env.GRIHA_TTS_TIMEOUT_MS);
  const voices = (env.GRIHA_TTS_VOICES ?? "alloy,echo,fable,onyx,nova,shimmer,ash,coral,sage")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  return new OpenAiCompatibleTtsProvider({
    baseUrl,
    apiKey: env.GRIHA_TTS_API_KEY?.trim() ?? "",
    model: env.GRIHA_TTS_MODEL?.trim() || "tts-1",
    voices,
    ...(env.GRIHA_TTS_VOICE?.trim() ? { voice: env.GRIHA_TTS_VOICE.trim() } : {}),
    timeoutMs: Number.isFinite(timeoutRaw) && timeoutRaw > 0 ? Math.floor(timeoutRaw) : 60_000,
    ...(fetchImpl ? { fetchImpl } : {}),
    policy: defaultProviderUrlPolicy(env),
  });
}
