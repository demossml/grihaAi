/**
 * Session tree (Pi-style): every entry has an id and a parent id; the branch that
 * ends at the current leaf is the active context. Fork/clone copy the selected
 * history into a new session; compact appends a summary entry WITHOUT deleting
 * the original entries.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

export interface SessionEntry {
  id: string;
  session_id: string;
  parent_id: string | null;
  role: "user" | "assistant" | "system" | "tool" | "summary";
  kind: string;
  payload: unknown;
  created_at: string;
}

export interface SessionMeta {
  id: string;
  root_id: string;
  label?: string;
  created_at: string;
  leaf_id: string | null;
}

export class SessionStore {
  constructor(private readonly dir: string) {
    mkdirSync(dir, { recursive: true });
  }

  private file(id: string): string {
    return join(this.dir, `${id}.jsonl`);
  }

  create(opts: { rootId?: string; label?: string } = {}): SessionMeta {
    const id = `s_${randomUUID().slice(0, 8)}`;
    const meta: SessionMeta = {
      id,
      root_id: opts.rootId ?? id,
      label: opts.label,
      created_at: new Date().toISOString(),
      leaf_id: null,
    };
    writeFileSync(this.file(id), JSON.stringify({ meta }) + "\n");
    return meta;
  }

  entries(sessionId: string): SessionEntry[] {
    if (!existsSync(this.file(sessionId))) return [];
    return readFileSync(this.file(sessionId), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as SessionEntry | { meta: SessionMeta })
      .filter((x): x is SessionEntry => !("meta" in x));
  }

  meta(sessionId: string): SessionMeta | null {
    if (!existsSync(this.file(sessionId))) return null;
    const lines = readFileSync(this.file(sessionId), "utf8").split("\n").filter(Boolean);
    const first = JSON.parse(lines[0]) as { meta: SessionMeta };
    return first.meta ?? null;
  }

  append(
    sessionId: string,
    entry: { role: SessionEntry["role"]; kind: string; payload: unknown; parentId?: string | null },
  ): SessionEntry {
    const list = this.entries(sessionId);
    const parentId =
      entry.parentId !== undefined ? entry.parentId : list.length ? list[list.length - 1].id : null;
    const e: SessionEntry = {
      id: `e_${randomUUID().slice(0, 8)}`,
      session_id: sessionId,
      parent_id: parentId,
      role: entry.role,
      kind: entry.kind,
      payload: entry.payload,
      created_at: new Date().toISOString(),
    };
    appendFileSync(this.file(sessionId), JSON.stringify(e) + "\n");
    return e;
  }

  /** Path from a leaf to the root — this is the model context. */
  branch(sessionId: string, leafId?: string | null): SessionEntry[] {
    const byId = new Map(this.entries(sessionId).map((e) => [e.id, e]));
    let cur = leafId !== undefined ? leafId : lastLeaf(this.entries(sessionId));
    const out: SessionEntry[] = [];
    const seen = new Set<string>();
    while (cur && byId.has(cur) && !seen.has(cur)) {
      seen.add(cur);
      const e = byId.get(cur)!;
      out.push(e);
      cur = e.parent_id;
    }
    return out.reverse();
  }

  /** Fork: new session file containing the branch up to (and including) fromEntryId. */
  fork(sessionId: string, fromEntryId?: string | null, label?: string): SessionMeta {
    const path = this.branch(sessionId, fromEntryId ?? undefined);
    const parentMeta = this.meta(sessionId);
    const meta = this.create({ rootId: parentMeta?.root_id, label });
    let parent: string | null = null;
    for (const e of path) {
      const copy: SessionEntry = { ...e, id: `e_${randomUUID().slice(0, 8)}`, session_id: meta.id, parent_id: parent };
      appendFileSync(this.file(meta.id), JSON.stringify(copy) + "\n");
      parent = copy.id;
    }
    return { ...meta, leaf_id: parent };
  }

  clone(sessionId: string, label?: string): SessionMeta {
    const f = this.meta(sessionId);
    return this.fork(sessionId, f?.leaf_id ?? null, label);
  }

  /** Compact: append a summary entry; the original entries stay in the tree. */
  compact(sessionId: string, summary: string): SessionEntry {
    return this.append(sessionId, { role: "summary", kind: "compaction", payload: { summary } });
  }

  /** W7-1: auto-compaction when the session grows past the limits. */
  autoCompact(sessionId: string, opts: { maxEntries?: number; maxChars?: number } = {}): { compacted: boolean; dropped: number } {
    const maxEntries = opts.maxEntries ?? 200;
    const maxChars = opts.maxChars ?? 60_000;
    const list = this.entries(sessionId);
    const totalChars = list.reduce((acc, e) => acc + JSON.stringify(e.payload ?? "").length, 0);
    const overEntries = list.length > maxEntries;
    const overChars = totalChars > maxChars;
    if (!overEntries && !overChars) return { compacted: false, dropped: 0 };
    const dropped = Math.max(0, list.length - 20);
    this.compact(sessionId, `Automatic compaction: ${dropped} earlier entries collapsed (${totalChars} chars).`);
    return { compacted: true, dropped };
  }

  /** W7-2: human-readable markdown export. */
  exportMarkdown(sessionId: string): { markdown: string } {
    const meta = this.meta(sessionId);
    const list = this.entries(sessionId);
    const lines = [`# Session ${sessionId}${meta?.label ? ` — ${meta.label}` : ""}`, ""];
    for (const e of list) {
      const text = typeof e.payload === "string" ? e.payload : JSON.stringify(e.payload);
      lines.push(`### ${e.role} · ${e.kind} · ${e.created_at}`, "", text, "");
    }
    return { markdown: lines.join("\n") };
  }

  exportJsonl(sessionId: string): string {
    return existsSync(this.file(sessionId)) ? readFileSync(this.file(sessionId), "utf8") : "";
  }

  list(): string[] {
    return readdirSync(this.dir)
      .filter((f) => f.endsWith(".jsonl"))
      .map((f) => f.replace(/\.jsonl$/, ""));
  }
}

function lastLeaf(entries: SessionEntry[]): string | null {
  if (!entries.length) return null;
  return entries[entries.length - 1].id;
}
