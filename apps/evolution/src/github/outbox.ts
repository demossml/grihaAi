/**
 * Phase E — outbox for failed GitHub pushes: persisted as JSONL, drained on the
 * next tick. Entries keep the branch, title, body and files to (re)send.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export interface OutboxEntry {
  id: string;
  branch: string;
  title: string;
  body: string;
  files: Record<string, string>;
  created_at: string;
  attempts: number;
}

export class Outbox {
  constructor(private readonly file: string) {
    mkdirSync(dirname(file), { recursive: true });
  }

  private read(): OutboxEntry[] {
    if (!existsSync(this.file)) return [];
    return readFileSync(this.file, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as OutboxEntry);
  }

  private write(entries: OutboxEntry[]): void {
    writeFileSync(this.file, entries.map((e) => JSON.stringify(e)).join("\n") + (entries.length ? "\n" : ""), "utf8");
  }

  add(entry: Omit<OutboxEntry, "id" | "created_at" | "attempts">): OutboxEntry {
    const full: OutboxEntry = {
      ...entry,
      id: `ob_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
      created_at: new Date().toISOString(),
      attempts: 0,
    };
    appendFileSync(this.file, JSON.stringify(full) + "\n", "utf8");
    return full;
  }

  list(): OutboxEntry[] {
    return this.read();
  }

  async drain(handler: (entry: OutboxEntry) => Promise<void>): Promise<{ sent: number; failed: number }> {
    const entries = this.read();
    const remaining: OutboxEntry[] = [];
    let sent = 0;
    let failed = 0;
    for (const e of entries) {
      try {
        await handler(e);
        sent += 1;
      } catch {
        failed += 1;
        remaining.push({ ...e, attempts: e.attempts + 1 });
      }
    }
    this.write(remaining);
    return { sent, failed };
  }
}
