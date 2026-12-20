import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { SttOptions, TranscribeResult } from "@griha/shared-types";

/** R-23: cap concurrent local STT processes (default 2, GRIHA_LOCAL_STT_CONCURRENCY). */
const sttSlots: { active: number; queue: Array<() => void> } = { active: 0, queue: [] };

function sttConcurrency(): number {
  const raw = Number(process.env.GRIHA_LOCAL_STT_CONCURRENCY ?? "");
  return Number.isFinite(raw) && raw > 0 ? Math.min(8, Math.floor(raw)) : 2;
}

async function withSttSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (sttSlots.active >= sttConcurrency()) {
    await new Promise<void>((resolve) => sttSlots.queue.push(resolve));
  }
  sttSlots.active++;
  try {
    return await fn();
  } finally {
    sttSlots.active--;
    const next = sttSlots.queue.shift();
    if (next) next();
  }
}

/**
 * Local voice transcription via a python3 script (faster-whisper bridge).
 * v1 backend: `python3 <script> <filePath>`, script prints a JSON
 * TranscribeResult to stdout. No hard dependency on pi.
 */
export async function transcribeVoice(
  filePath: string,
  options: SttOptions = {},
): Promise<TranscribeResult> {
  return withSttSlot(() => transcribeVoiceNow(filePath, options));
}

async function transcribeVoiceNow(
  filePath: string,
  options: SttOptions = {},
): Promise<TranscribeResult> {
  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  const repoRoot = path.resolve(moduleDir, "../../..");
  const explicit = options.scriptPath?.trim() || process.env.GRIHA_STT_SCRIPT?.trim();
  const explicitResolved = explicit
    ? path.isAbsolute(explicit)
      ? explicit
      : existsSync(path.resolve(repoRoot, explicit))
        ? path.resolve(repoRoot, explicit)
        : path.resolve(process.cwd(), explicit)
    : undefined;
  const script =
    explicitResolved ??
    [
      path.join(repoRoot, "apps", "agent", "scripts", "stt_local.py"),
      path.join(process.cwd(), "scripts", "stt_local.py"),
      path.join(process.cwd(), "apps", "agent", "scripts", "stt_local.py"),
      path.resolve(process.cwd(), "..", "agent", "scripts", "stt_local.py"),
    ].find((candidate) => existsSync(candidate)) ??
    path.join(repoRoot, "apps", "agent", "scripts", "stt_local.py");
  const python =
    options.pythonPath?.trim() || process.env.GRIHA_STT_PYTHON?.trim() || "python3";

  if (!existsSync(script)) {
    return { ok: false, text: "", error: `STT script not found: ${script}` };
  }
  if (!existsSync(filePath)) {
    return { ok: false, text: "", error: `Audio file not found: ${filePath}` };
  }

  return new Promise<TranscribeResult>((resolve) => {
    const args = [script, filePath];
    if (options.language) {
      args.push("--language", options.language);
    }
    const child = spawn(python, args, {
      timeout: options.timeoutMs,
    });

    let stdout = "";
    let stderr = "";

    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("error", (error) => {
      const hint =
        (error as NodeJS.ErrnoException).code === "ENOENT"
          ? ` (python не найден: ${python}; задай GRIHA_STT_PYTHON)`
          : "";
      resolve({ ok: false, text: "", error: `${error.message}${hint}` });
    });
    child.on("close", (code) => {
      if (code !== 0) {
        resolve({ ok: false, text: "", error: stderr.trim() || `STT exited with code ${code}` });
        return;
      }
      try {
        const parsed = JSON.parse(stdout.trim()) as TranscribeResult;
        resolve(parsed);
      } catch {
        resolve({ ok: false, text: "", error: "Invalid STT output" });
      }
    });
  });
}
