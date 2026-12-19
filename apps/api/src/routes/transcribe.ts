import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { getConfigDir } from "@griha/config";
import { transcribeVoice as defaultTranscribeVoice } from "@griha/stt";
import { requireAuth } from "../auth.js";
import type { CreateAppOptions } from "../types.js";

/**
 * POST /transcribe — HTTP wrapper over @griha/stt.transcribeVoice.
 * Body: `{ "filePath": "...", "language": "ru" }`.
 */
/** Directories from which /transcribe may read audio (GRIHA_TRANSCRIBE_ROOTS, colon-separated). */
export function allowedTranscribeRoots(env: NodeJS.ProcessEnv = process.env): string[] {
  const configured = (env.GRIHA_TRANSCRIBE_ROOTS ?? "").split(path.delimiter).map((entry) => entry.trim()).filter(Boolean);
  const roots = configured.length ? configured : [os.tmpdir(), "/tmp", path.join(getConfigDir(), "voice")];
  if (!configured.length) {
    const voiceDir = env.GRIHA_VOICE_DIR?.trim();
    if (voiceDir) roots.push(voiceDir);
  }
  const resolved = new Set<string>();
  for (const entry of roots) {
    const lexical = path.resolve(entry);
    resolved.add(lexical);
    try {
      resolved.add(fs.realpathSync(lexical));
    } catch {
      /* root may not exist yet */
    }
  }
  return [...resolved];
}

export function isAllowedTranscribePath(filePath: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const resolved = path.resolve(filePath);
  let real = resolved;
  try {
    real = fs.realpathSync(resolved);
  } catch {
    /* non-existent path: check the lexical path */
  }
  return allowedTranscribeRoots(env).some((root) => real === root || real.startsWith(`${root}${path.sep}`));
}

export function transcribe(
  transcribeFn: CreateAppOptions["transcribe"] = defaultTranscribeVoice,
  apiKey?: string,
): Hono {
  const app = new Hono();
  app.use("/", requireAuth(apiKey));

  app.post("/", async (c) => {
    const body = (await c.req.json().catch(() => null)) as
      | { filePath?: string; language?: string }
      | null;
    if (!body?.filePath) {
      return c.json({ ok: false, error: "filePath is required" }, 400);
    }
    // R-31: only files under explicitly allowed roots may be transcribed.
    if (!isAllowedTranscribePath(body.filePath)) {
      return c.json({ ok: false, error: "file_path_forbidden" }, 400);
    }
    const result = await transcribeFn!(body.filePath, { language: body.language });
    return c.json(result, result.ok ? 200 : 422);
  });

  return app;
}
