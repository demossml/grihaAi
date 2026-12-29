import fs from "node:fs";
import path from "node:path";
import { defaultObsDir, obsFileDayMs } from "./jsonl-sink.js";
import type { ObsEvent } from "./types.js";

export interface QueryFilter {
  event?: string;
  component?: string;
  chatId?: string;
  correlationId?: string;
  /** машинный код ошибки/логики (exact match). */
  code?: string;
  /** префикс имени события (event.startsWith). */
  eventPrefix?: string;
  /** окно в минутах (default 60). */
  sinceMinutes?: number;
  /** default 50, max 200. */
  limit?: number;
}

const DAY_MS = 86_400_000;

/**
 * EVR-03: список файлов, которые могут содержать события окна [now - sinceMinutes, now].
 * Имя файла — дата в UTC, поэтому файл дня D покрывает [D, D+1) и его можно отсечь
 * ДО чтения. Неизвестные имена не отсекаются.
 */
export function listObsEventFiles(dir: string, sinceMinutes: number, nowMs: number = Date.now()): string[] {
  let names: string[];
  try {
    names = fs.readdirSync(dir).filter((f) => f.startsWith("events-") && f.endsWith(".jsonl"));
  } catch {
    return [];
  }
  const sinceMs = nowMs - sinceMinutes * 60_000;
  return names
    .filter((f) => {
      const dayMs = obsFileDayMs(f);
      if (dayMs === null) return true;
      return dayMs + DAY_MS > sinceMs;
    })
    .sort()
    .reverse(); // свежие файлы первыми
}

export function readObsEvents(opts: { dir?: string; filter?: QueryFilter }): ObsEvent[] {
  const dir = opts.dir ?? defaultObsDir();
  const filter = opts.filter ?? {};
  const sinceMinutes = filter.sinceMinutes ?? 60;
  const limit = Math.min(Math.max(filter.limit ?? 50, 1), 200);
  const sinceTs = Date.now() - sinceMinutes * 60_000;

  const events: ObsEvent[] = [];
  for (const f of listObsEventFiles(dir, sinceMinutes)) {
    let raw: string;
    try {
      raw = fs.readFileSync(path.join(dir, f), "utf8");
    } catch {
      continue;
    }
    for (const line of raw.split("\n")) {
      const t = line.trim();
      if (!t) continue;
      let e: ObsEvent;
      try {
        e = JSON.parse(t) as ObsEvent;
      } catch {
        continue; // битая строка
      }
      if (filter.event !== undefined && e.event !== filter.event) continue;
      if (filter.eventPrefix !== undefined && !e.event.startsWith(filter.eventPrefix)) continue;
      if (filter.component !== undefined && e.component !== filter.component) continue;
      if (filter.chatId !== undefined && e.chatId !== filter.chatId) continue;
      if (filter.correlationId !== undefined && e.correlationId !== filter.correlationId) continue;
      if (filter.code !== undefined && e.code !== filter.code) continue;
      if (e.ts) {
        const ts = Date.parse(e.ts);
        if (Number.isFinite(ts) && ts < sinceTs) continue;
      }
      events.push(e);
    }
  }
  events.sort((a, b) => (a.ts < b.ts ? 1 : a.ts > b.ts ? -1 : 0));
  return events.slice(0, limit);
}

export function summarizeObsEvents(events: ObsEvent[]): {
  total: number;
  byEvent: Record<string, number>;
  byComponent: Record<string, number>;
  lastErrors: Array<{ ts: string; event: string; component: string; data?: unknown }>;
} {
  const byEvent: Record<string, number> = {};
  const byComponent: Record<string, number> = {};
  const lastErrors: Array<{ ts: string; event: string; component: string; data?: unknown }> = [];
  for (const e of events) {
    byEvent[e.event] = (byEvent[e.event] ?? 0) + 1;
    byComponent[e.component] = (byComponent[e.component] ?? 0) + 1;
    if (e.level === "error" || e.ok === false) {
      lastErrors.push({ ts: e.ts, event: e.event, component: e.component, data: e.data });
    }
  }
  return {
    total: events.length,
    byEvent,
    byComponent,
    lastErrors: lastErrors.slice(0, 10),
  };
}
