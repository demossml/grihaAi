import fs from "node:fs";
import path from "node:path";
import type { SecretaryStore } from "@griha/secretary-data";

/**
 * Remove voice files that have no DB row. Files are only deleted after a grace
 * period so a concurrent /transcribe request cannot lose its just-written file.
 */
export function cleanupOrphanVoiceFiles(input: {
  voiceDir: string;
  store: SecretaryStore;
  nowMs?: number;
  minAgeMs?: number;
}): number {
  const { voiceDir, store } = input;
  const nowMs = input.nowMs ?? Date.now();
  const configuredAge = Number(process.env.GRIHA_VOICE_ORPHAN_AGE_MS ?? 60 * 60_000);
  const minAgeMs = Math.max(0, input.minAgeMs ?? (Number.isFinite(configuredAge) && configuredAge > 0 ? configuredAge : 60 * 60_000));
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(voiceDir, { withFileTypes: true });
  } catch {
    return 0;
  }
  const referenced = new Set(store.listVoiceAssetPaths().map((entry) => path.resolve(entry)));
  let removed = 0;
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.startsWith("va_")) continue;
    const fullPath = path.resolve(voiceDir, entry.name);
    if (referenced.has(fullPath)) continue;
    try {
      const stat = fs.statSync(fullPath);
      if (nowMs - stat.mtimeMs < minAgeMs) continue;
      fs.rmSync(fullPath, { force: true });
      removed += 1;
    } catch {
      // Best-effort cleanup; a missing or locked file must not fail the worker tick.
    }
  }
  return removed;
}
