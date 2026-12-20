import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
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

export interface SttHealth {
  ok: boolean;
  detail?: string;
}

export interface SttProvider {
  readonly id: string;
  healthCheck?(): SttHealth;
  transcribe(input: SttInput): Promise<SttResult>;
}

function repoRoot(): string {
  const override = process.env.GRIHA_REPO_ROOT?.trim();
  if (override) return path.resolve(override);
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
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
interface WarmSttPending {
  resolve: (value: SttResult) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

interface WarmSttProcess {
  child: ChildProcessWithoutNullStreams;
  buffer: string;
  nextId: number;
  pending: Map<number, WarmSttPending>;
}

export class LocalSttProvider implements SttProvider {
  readonly id = "local";
  private readonly scriptPath: string;
  private readonly pythonPath: string;
  private healthCache: { at: number; result: SttHealth } | null = null;
  private warm: WarmSttProcess | null = null;
  private warmDisabled = false;

  constructor(
    private readonly opts: {
      scriptPath?: string;
      pythonPath?: string;
      timeoutMs?: number;
    } = {},
  ) {
    const script = opts.scriptPath?.trim() || "apps/agent/scripts/stt_local.py";
    this.scriptPath = path.isAbsolute(script) ? script : path.resolve(repoRoot(), script);
    const python = opts.pythonPath?.trim() || process.env.GRIHA_STT_PYTHON?.trim() || "python3";
    this.pythonPath = path.isAbsolute(python) || !/[\\/]/.test(python) ? python : path.resolve(repoRoot(), python);
  }

  healthCheck(): SttHealth {
    const now = Date.now();
    if (this.healthCache && now - this.healthCache.at < 30_000) return this.healthCache.result;
    let result: SttHealth;
    if (!fs.existsSync(this.scriptPath)) {
      result = { ok: false, detail: `stt_script_missing:${this.scriptPath}` };
    } else {
      const check = spawnSync(this.pythonPath, ["-c", "import faster_whisper"], { timeout: 5000, encoding: "utf8" });
      if (check.error) result = { ok: false, detail: `stt_python_unavailable:${check.error.message}` };
      else if (check.status !== 0) {
        const tail = `${check.stderr ?? ""}${check.stdout ?? ""}`.trim().split(/\r?\n/).filter(Boolean).at(-1);
        result = { ok: false, detail: `stt_dependency_missing:${(tail ?? `exit_${check.status}`).slice(0, 240)}` };
      } else result = { ok: true, detail: "local_stt_ready" };
    }
    this.healthCache = { at: now, result };
    return result;
  }

  private startWarm(): WarmSttProcess {
    const child = spawn(this.pythonPath, [this.scriptPath, "--serve"], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    const state: WarmSttProcess = { child, buffer: "", nextId: 1, pending: new Map() };
    this.warm = state;
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      state.buffer += chunk;
      let newline = state.buffer.indexOf("\n");
      while (newline >= 0) {
        const line = state.buffer.slice(0, newline).trim();
        state.buffer = state.buffer.slice(newline + 1);
        if (line) this.handleWarmLine(state, line);
        newline = state.buffer.indexOf("\n");
      }
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", () => {
      // faster-whisper may log diagnostics to stderr; keep stdout for JSON only.
    });
    const failAll = (error: Error) => {
      for (const pending of state.pending.values()) {
        clearTimeout(pending.timer);
        pending.reject(error);
      }
      state.pending.clear();
      if (this.warm === state) this.warm = null;
    };
    child.on("error", (error) => failAll(error instanceof Error ? error : new Error("stt_worker_error")));
    child.on("exit", (code) => {
      failAll(new SttProviderError(code === 0 ? "stt_local_exited" : "stt_local_failed", { retryable: false }));
    });
    return state;
  }

  private handleWarmLine(state: WarmSttProcess, line: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      return;
    }
    if (!parsed || typeof parsed !== "object" || !("id" in parsed)) return;
    const id = Number(parsed.id);
    const pending = state.pending.get(id);
    if (!pending) return;
    state.pending.delete(id);
    clearTimeout(pending.timer);
    const record = parsed as Record<string, unknown>;
    if (record.ok === true) {
      const text = typeof record.text === "string" ? record.text.trim() : "";
      pending.resolve({
        text,
        ...(typeof record.language === "string" ? { language: record.language } : {}),
        ...(typeof record.durationMs === "number" ? { durationMs: record.durationMs } : {}),
      });
      return;
    }
    pending.reject(new SttProviderError("stt_local_failed", { retryable: false }));
  }

  private requestWarm(filePath: string, language: string | undefined): Promise<SttResult> {
    const state = this.warm ?? this.startWarm();
    const id = state.nextId++;
    const timeoutMs = this.opts.timeoutMs ?? 120_000;
    return new Promise<SttResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        state.pending.delete(id);
        reject(new SttProviderError("stt_local_timeout", { retryable: true }));
        try {
          state.child.kill();
        } catch {
          /* ignore */
        }
        if (this.warm === state) this.warm = null;
      }, timeoutMs);
      state.pending.set(id, { resolve, reject, timer });
      const payload = JSON.stringify({ id, file_path: filePath, ...(language ? { language } : {}) }) + "\n";
      try {
        state.child.stdin.write(payload, (error) => {
          if (!error) return;
          const pending = state.pending.get(id);
          if (!pending) return;
          state.pending.delete(id);
          clearTimeout(pending.timer);
          pending.reject(error instanceof Error ? error : new Error("stt_stdin_error"));
        });
      } catch (error) {
        const pending = state.pending.get(id);
        if (pending) {
          state.pending.delete(id);
          clearTimeout(pending.timer);
          pending.reject(error instanceof Error ? error : new Error("stt_stdin_error"));
        }
      }
    });
  }

  close(): void {
    if (!this.warm) return;
    const child = this.warm.child;
    this.warm = null;
    try {
      child.kill();
    } catch {
      /* ignore */
    }
  }

  async transcribe(input: SttInput): Promise<SttResult> {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griha-stt-"));
    const file = path.join(dir, `${randomUUID()}.${extensionForMime(input.mime)}`);
    try {
      fs.writeFileSync(file, input.audio, { mode: 0o600 });
      if (!this.warmDisabled) {
        try {
          return await this.requestWarm(file, input.language);
        } catch {
          this.warmDisabled = true;
        }
      }
      const result = await transcribeVoice(file, {
        scriptPath: this.scriptPath,
        pythonPath: this.pythonPath,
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

  healthCheck(): SttHealth {
    return { ok: true, detail: "mock" };
  }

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
