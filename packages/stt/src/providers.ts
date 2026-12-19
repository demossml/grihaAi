import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import {
  defaultProviderUrlPolicy,
  validateProviderBaseUrl,
  type ProviderUrlPolicy,
} from "@griha/providers";
import { transcribeVoice } from "./local.js";

export interface SttInput {
  audio: Buffer;
  mime: string;
  fileName?: string;
  language?: string;
  signal?: AbortSignal;
}

export interface SttResult {
  text: string;
  language?: string;
  durationMs?: number;
}

export interface SttProvider {
  readonly id: string;
  transcribe(input: SttInput): Promise<SttResult>;
}

export class SttProviderError extends Error {
  readonly code: string;
  readonly status?: number;
  readonly retryable: boolean;

  constructor(code: string, options: { status?: number; retryable?: boolean; cause?: unknown } = {}) {
    super(code, { cause: options.cause });
    this.name = "SttProviderError";
    this.code = code;
    this.status = options.status;
    this.retryable = options.retryable === true;
  }
}

function extensionForMime(mime: string): string {
  if (mime.includes("wav")) return "wav";
  if (mime.includes("ogg")) return "ogg";
  if (mime.includes("mp3")) return "mp3";
  if (mime.includes("mp4") || mime.includes("m4a")) return "m4a";
  return "webm";
}

/** OpenAI-compatible `/audio/transcriptions` adapter (Whisper-compatible providers). */
export class OpenAiCompatibleSttProvider implements SttProvider {
  readonly id = "openai-compatible";
  private readonly baseUrl: string;
  private readonly timeoutMs: number;

  constructor(
    private readonly opts: {
      baseUrl: string;
      apiKey: string;
      model?: string;
      timeoutMs?: number;
      fetchImpl?: typeof fetch;
      policy?: ProviderUrlPolicy;
    },
  ) {
    this.baseUrl = validateProviderBaseUrl(
      opts.baseUrl,
      opts.policy ?? defaultProviderUrlPolicy(),
    );
    this.timeoutMs = opts.timeoutMs ?? 60_000;
  }

  async transcribe(input: SttInput): Promise<SttResult> {
    const fetchImpl = this.opts.fetchImpl ?? fetch;
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.timeoutMs);
    const onAbort = () => controller.abort();
    if (input.signal) {
      if (input.signal.aborted) controller.abort();
      else input.signal.addEventListener("abort", onAbort, { once: true });
    }
    try {
      const form = new FormData();
      const fileName = input.fileName ?? `audio.${extensionForMime(input.mime)}`;
      form.append("file", new Blob([new Uint8Array(input.audio)], { type: input.mime }), fileName);
      form.append("model", this.opts.model?.trim() || "whisper-1");
      if (input.language) form.append("language", input.language);
      let res: Response;
      try {
        res = await fetchImpl(`${this.baseUrl}/audio/transcriptions`, {
          method: "POST",
          headers: this.opts.apiKey ? { Authorization: `Bearer ${this.opts.apiKey}` } : {},
          body: form,
          signal: controller.signal,
          redirect: "manual",
        });
      } catch (error) {
        if (timedOut) throw new SttProviderError("stt_timeout", { retryable: true, cause: error });
        if (input.signal?.aborted) throw new SttProviderError("stt_cancelled", { retryable: false, cause: error });
        throw new SttProviderError("stt_network_error", { retryable: true, cause: error });
      }
      if (!res.ok) {
        await res.text().catch(() => "");
        const status = res.status;
        throw new SttProviderError(`stt_http_${status}`, {
          status,
          retryable: status === 429 || status >= 500,
        });
      }
      let parsed: unknown;
      try {
        parsed = await res.json();
      } catch (error) {
        throw new SttProviderError("stt_invalid_response", { retryable: false, cause: error });
      }
      if (!parsed || typeof parsed !== "object" || !("text" in parsed) || typeof parsed.text !== "string") {
        throw new SttProviderError("stt_invalid_response", { retryable: false });
      }
      const language = "language" in parsed && typeof parsed.language === "string" ? parsed.language : input.language;
      const durationMs =
        "duration" in parsed && typeof parsed.duration === "number" && parsed.duration >= 0
          ? Math.round(parsed.duration * 1000)
          : undefined;
      return {
        text: parsed.text.trim(),
        ...(language ? { language } : {}),
        ...(durationMs !== undefined ? { durationMs } : {}),
      };
    } finally {
      clearTimeout(timer);
      input.signal?.removeEventListener("abort", onAbort);
    }
  }
}

/** Local faster-whisper bridge via `transcribeVoice`. */
export class LocalSttProvider implements SttProvider {
  readonly id = "local";

  constructor(
    private readonly opts: {
      scriptPath?: string;
      pythonPath?: string;
      timeoutMs?: number;
    } = {},
  ) {}

  async transcribe(input: SttInput): Promise<SttResult> {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griha-stt-"));
    const file = path.join(dir, `${randomUUID()}.${extensionForMime(input.mime)}`);
    try {
      fs.writeFileSync(file, input.audio, { mode: 0o600 });
      const result = await transcribeVoice(file, {
        ...(this.opts.scriptPath ? { scriptPath: this.opts.scriptPath } : {}),
        ...(this.opts.pythonPath ? { pythonPath: this.opts.pythonPath } : {}),
        ...(input.language ? { language: input.language } : {}),
        ...(this.opts.timeoutMs ? { timeoutMs: this.opts.timeoutMs } : {}),
      });
      if (!result.ok) throw new SttProviderError("stt_local_failed", { retryable: false });
      return {
        text: result.text.trim(),
        ...(result.language ? { language: result.language } : {}),
        ...(result.durationMs !== undefined ? { durationMs: result.durationMs } : {}),
      };
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
}

/** Deterministic provider for local dev and tests. */
export class MockSttProvider implements SttProvider {
  readonly id = "mock";

  constructor(private readonly text = "тестовое голосовое сообщение") {}

  async transcribe(): Promise<SttResult> {
    return { text: this.text };
  }
}

export function createSttProviderFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl?: typeof fetch,
): SttProvider | undefined {
  const provider = (env.GRIHA_STT_PROVIDER ?? "").trim().toLowerCase();
  if (provider === "mock") return new MockSttProvider(env.GRIHA_STT_MOCK_TEXT?.trim() || undefined);
  if (provider === "local") {
    return new LocalSttProvider({
      ...(env.GRIHA_STT_SCRIPT?.trim() ? { scriptPath: env.GRIHA_STT_SCRIPT.trim() } : {}),
      ...(env.GRIHA_STT_PYTHON?.trim() ? { pythonPath: env.GRIHA_STT_PYTHON.trim() } : {}),
      timeoutMs: Number.isFinite(Number(env.GRIHA_STT_TIMEOUT_MS)) && Number(env.GRIHA_STT_TIMEOUT_MS) > 0 ? Math.floor(Number(env.GRIHA_STT_TIMEOUT_MS)) : 120_000,
    });
  }
  const baseUrl = env.GRIHA_STT_BASE_URL?.trim();
  if (!baseUrl) {
    if (provider && provider !== "openai" && provider !== "openai_compatible") {
      throw new SttProviderError("stt_provider_unknown", { retryable: false });
    }
    return undefined;
  }
  return new OpenAiCompatibleSttProvider({
    baseUrl,
    apiKey: env.GRIHA_STT_API_KEY?.trim() ?? "",
    model: env.GRIHA_STT_MODEL?.trim() || "whisper-1",
    timeoutMs: Number.isFinite(Number(env.GRIHA_STT_TIMEOUT_MS)) && Number(env.GRIHA_STT_TIMEOUT_MS) > 0 ? Math.floor(Number(env.GRIHA_STT_TIMEOUT_MS)) : 60_000,
    ...(fetchImpl ? { fetchImpl } : {}),
    policy: defaultProviderUrlPolicy(env),
  });
}
