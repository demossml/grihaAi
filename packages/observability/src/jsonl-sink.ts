import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import type { ObsEvent, ObsSink } from "./types.js";

export function defaultObsDir(): string {
  if (process.env.GRIHA_OBS_DIR) return process.env.GRIHA_OBS_DIR;
  // V4-25: приоритет GRISH_AI_HOME над deprecated GRIHA_HOME. Если заданы обе
  // переменные с разными значениями, предупреждаем — старые установки могут
  // ожидать путь из GRIHA_HOME, но новый контракт (префикс GRISH_) сохраняется.
  if (process.env.GRISH_AI_HOME && process.env.GRIHA_HOME && process.env.GRISH_AI_HOME !== process.env.GRIHA_HOME) {
    console.warn("[observability] both GRISH_AI_HOME and GRIHA_HOME are set; using GRISH_AI_HOME (GRIHA_HOME is deprecated)");
  }
  if (process.env.GRISH_AI_HOME) return path.join(process.env.GRISH_AI_HOME, ".grish-ai", "obs");
  if (process.env.GRIHA_HOME) return path.join(process.env.GRIHA_HOME, "obs"); // deprecated alias
  return path.join(os.homedir(), ".grish-ai", "obs");
}

const DAY_MS = 86_400_000;

/** Дата файла `events-YYYY-MM-DD.jsonl` в мс UTC-полуночи; null — имя не по шаблону. */
export function obsFileDayMs(fileName: string): number | null {
  const match = /^events-(\d{4})-(\d{2})-(\d{2})\.jsonl$/.exec(fileName);
  if (!match) return null;
  const ts = Date.parse(`${match[1]}-${match[2]}-${match[3]}T00:00:00.000Z`);
  return Number.isFinite(ts) ? ts : null;
}

/** EVR-03: сколько дней хранить JSONL-события (GRIHA_OBS_RETENTION_DAYS, default 14). */
export function obsRetentionDays(env: NodeJS.ProcessEnv = process.env): number {
  const raw = Number(env.GRIHA_OBS_RETENTION_DAYS?.trim());
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 14;
}

/** EVR-03: удалить файлы `events-*.jsonl` старше ретенции. Возвращает имена удалённых. */
export function pruneObsFiles(dir: string, retentionDays: number = obsRetentionDays(), nowMs: number = Date.now()): string[] {
  const removed: string[] = [];
  const cutoffMs = nowMs - retentionDays * DAY_MS;
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return removed;
  }
  for (const name of names) {
    const dayMs = obsFileDayMs(name);
    if (dayMs === null || dayMs >= cutoffMs) continue;
    try {
      fs.unlinkSync(path.join(dir, name));
      removed.push(name);
    } catch {
      // файл уже удалён/нет прав — не наша проблема
    }
  }
  return removed;
}

export function createJsonlSink(opts?: { dir?: string }): ObsSink {
  const dir = opts?.dir ?? defaultObsDir();
  let dirReady = false;
  const ensureDir = (): boolean => {
    if (dirReady) return true;
    try {
      fs.mkdirSync(dir, { recursive: true });
      dirReady = true;
      return true;
    } catch {
      return false; // EVR-02: отложенный mkdir сообщает об ошибке через false, а не через throw
    }
  };
  let pruned = false;
  return {
    write(event: ObsEvent) {
      if (!ensureDir()) return;
      if (!pruned) {
        pruned = true;
        pruneObsFiles(dir); // EVR-03: ретенция один раз на жизнь sink (при старте процесса)
      }
      const day = event.ts.slice(0, 10); // YYYY-MM-DD
      const file = path.join(dir, `events-${day}.jsonl`);
      try {
        fs.appendFileSync(file, JSON.stringify(event) + "\n", "utf8");
      } catch {
        // EVR-02: полный диск/права — no-op, ломать caller нельзя
      }
    },
  };
}
