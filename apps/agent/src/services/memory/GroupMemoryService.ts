/**
 * Stage 4 group memory / decision ledger.
 *
 * Stored in ~/.grish-ai/group-memory.sqlite (override: GRISH_AI_GROUP_MEMORY_DB).
 * Deterministic extraction only: no LLM dependency, every item keeps source
 * message provenance, and the same (chat, kind, message, text) is idempotent.
 */
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import type Database from "better-sqlite3";
import { getConfigDir } from "@griha/config";
import type {
  TelegramGroupCatchUp,
  TelegramMemoryItem,
  TelegramMemoryItemKind,
  TelegramMemoryItemStatus,
  TelegramMemoryMode,
  TelegramMemorySettings,
} from "@griha/shared-types";
import { openSqlite, runMigrations } from "../../runtime/storage/sqlite.js";

export const GROUP_MEMORY_DB_FILE = "group-memory.sqlite";

export function getGroupMemoryDbPath(): string {
  return process.env.GRISH_AI_GROUP_MEMORY_DB || path.join(getConfigDir(), GROUP_MEMORY_DB_FILE);
}

const MIGRATIONS = [
  {
    id: "001_group_memory_core",
    up(db: Database.Database) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS group_memory_settings (
          chat_id TEXT PRIMARY KEY,
          mode TEXT NOT NULL DEFAULT 'decisions_only'
            CHECK(mode IN ('off','decisions_only','full')),
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS group_memory_items (
          id TEXT PRIMARY KEY,
          chat_id TEXT NOT NULL,
          thread_id TEXT,
          kind TEXT NOT NULL,
          text TEXT NOT NULL,
          status TEXT NOT NULL,
          owner TEXT,
          due_at TEXT,
          confidence REAL NOT NULL DEFAULT 0.7,
          source_message_ids_json TEXT NOT NULL DEFAULT '[]',
          dedupe_key TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          UNIQUE(chat_id, dedupe_key)
        );

        CREATE INDEX IF NOT EXISTS idx_group_memory_chat_kind
          ON group_memory_items(chat_id, kind, status, updated_at);
        CREATE INDEX IF NOT EXISTS idx_group_memory_due
          ON group_memory_items(chat_id, kind, due_at);
        CREATE INDEX IF NOT EXISTS idx_group_memory_source
          ON group_memory_items(chat_id, source_message_ids_json);
      `);
    },
  },
];

interface ItemRow {
  id: string;
  chat_id: string;
  thread_id: string | null;
  kind: string;
  text: string;
  status: string;
  owner: string | null;
  due_at: string | null;
  confidence: number;
  source_message_ids_json: string;
  dedupe_key: string;
  created_at: string;
  updated_at: string;
}

function rowToItem(row: ItemRow): TelegramMemoryItem {
  let sources: string[] = [];
  try {
    const parsed = JSON.parse(row.source_message_ids_json) as unknown;
    if (Array.isArray(parsed)) sources = parsed.filter((v): v is string => typeof v === "string");
  } catch {
    sources = [];
  }
  return {
    id: row.id,
    chatId: row.chat_id,
    ...(row.thread_id ? { threadId: row.thread_id } : {}),
    kind: row.kind as TelegramMemoryItemKind,
    text: row.text,
    status: row.status as TelegramMemoryItemStatus,
    ...(row.owner ? { owner: row.owner } : {}),
    ...(row.due_at ? { dueAt: row.due_at } : {}),
    confidence: row.confidence,
    sourceMessageIds: sources,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export interface ObserveGroupMessageInput {
  chatId: string;
  threadId?: string;
  messageId?: string;
  text: string;
  userId?: string;
  displayName?: string;
  createdAt?: string;
}

export interface GroupMemoryObserveResult {
  created: TelegramMemoryItem[];
  skipped: boolean;
}

export interface GroupMemoryListOptions {
  kind?: TelegramMemoryItemKind;
  status?: TelegramMemoryItemStatus;
  limit?: number;
}

const DECISION_PATTERN =
  /(?:^|[\s,.;])(?:решили|договорились|постановили|решение|decision)\s*[:—-]?\s*(.+)$/i;
const FOLLOW_UP_PATTERN =
  /(?:^|\s)(?:надо|нужно|сделаю|подготовлю|отправлю|проверю|напомни(?:ть)?|follow[ -]?up)\s+([\s\S]+)$/i;
const DUE_DATE_PATTERN = /\b(\d{4}-\d{2}-\d{2}|\d{2}\.\d{2}\.\d{4})\b/;

function hashText(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 20);
}

function normalizeText(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function extractOwner(text: string): string | undefined {
  const match = /@([A-Za-z0-9_]{2,})/.exec(text);
  return match?.[0];
}

function extractDueAt(text: string): string | undefined {
  const match = DUE_DATE_PATTERN.exec(text);
  if (!match) return undefined;
  const raw = match[1]!;
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  const [dd, mm, yyyy] = raw.split(".");
  return `${yyyy}-${mm}-${dd}`;
}

interface Candidate {
  kind: TelegramMemoryItemKind;
  text: string;
  status: TelegramMemoryItemStatus;
  confidence: number;
  owner?: string;
  dueAt?: string;
}

/** Purely deterministic extraction (tests and offline behavior are stable). */
export function extractMemoryCandidates(text: string, mode: TelegramMemoryMode): Candidate[] {
  if (mode === "off") return [];
  const lines = text
    .split(/\r?\n/)
    .map((line) => normalizeText(line))
    .filter((line) => line.length >= 8);
  const out: Candidate[] = [];
  const seen = new Set<string>();
  for (const line of lines) {
    if (DECISION_PATTERN.test(line)) {
      const textValue = line.length > 280 ? `${line.slice(0, 277)}…` : line;
      const key = `decision:${textValue}`;
      if (!seen.has(key)) {
        seen.add(key);
        out.push({
          kind: "decision",
          text: textValue,
          status: "confirmed",
          confidence: 0.8,
          owner: extractOwner(line),
          dueAt: extractDueAt(line),
        });
      }
      continue;
    }
    if (line.endsWith("?")) {
      const key = `question:${line}`;
      if (!seen.has(key)) {
        seen.add(key);
        out.push({
          kind: "question",
          text: line,
          status: "open",
          confidence: 0.65,
          owner: extractOwner(line),
        });
      }
      continue;
    }
    const followUp = FOLLOW_UP_PATTERN.exec(line);
    if (followUp) {
      const textValue = line.length > 280 ? `${line.slice(0, 277)}…` : line;
      const key = `follow_up:${textValue}`;
      if (!seen.has(key)) {
        seen.add(key);
        out.push({
          kind: "follow_up",
          text: textValue,
          status: "open",
          confidence: 0.65,
          owner: extractOwner(line),
          dueAt: extractDueAt(line),
        });
      }
      continue;
    }
    if (mode === "full") {
      const textValue = line.length > 500 ? `${line.slice(0, 497)}…` : line;
      const key = `note:${textValue}`;
      if (!seen.has(key)) {
        seen.add(key);
        out.push({ kind: "note", text: textValue, status: "confirmed", confidence: 0.5 });
      }
    }
  }
  return out;
}

export function formatGroupCatchUp(catchUp: TelegramGroupCatchUp): string {
  const sections: string[] = [];
  const formatItem = (item: TelegramMemoryItem): string => {
    const details: string[] = [];
    if (item.owner) details.push(item.owner);
    if (item.dueAt) details.push(`до ${item.dueAt}`);
    const suffix = details.length ? ` (${details.join(", ")})` : "";
    return `- ${item.text}${suffix}`;
  };
  if (catchUp.decisions.length > 0) {
    sections.push(`Решения:\n${catchUp.decisions.map(formatItem).join("\n")}`);
  }
  if (catchUp.openQuestions.length > 0) {
    sections.push(`Открытые вопросы:\n${catchUp.openQuestions.map(formatItem).join("\n")}`);
  }
  if (catchUp.followUps.length > 0) {
    sections.push(`Follow-up:\n${catchUp.followUps.map(formatItem).join("\n")}`);
  }
  return sections.length > 0 ? sections.join("\n\n") : "Пока нет сохранённых решений и открытых вопросов.";
}

export class GroupMemoryService {
  private readonly db: Database.Database;
  private ftsAvailable = false;

  constructor(
    dbPath: string = getGroupMemoryDbPath(),
    private readonly now: () => string = () => new Date().toISOString(),
    private readonly idFactory: () => string = () => randomUUID(),
  ) {
    this.db = openSqlite(dbPath);
    runMigrations(this.db, MIGRATIONS, this.now);
    try {
      this.db.exec(`
        CREATE VIRTUAL TABLE IF NOT EXISTS group_memory_fts USING fts5(
          item_id UNINDEXED,
          chat_id UNINDEXED,
          kind UNINDEXED,
          text
        );
      `);
      this.ftsAvailable = true;
    } catch {
      this.ftsAvailable = false;
    }
  }

  close(): void {
    this.db.close();
  }

  getSettings(chatId: string): TelegramMemorySettings {
    const row = this.db
      .prepare(`SELECT chat_id, mode, updated_at FROM group_memory_settings WHERE chat_id = ?`)
      .get(chatId) as { chat_id: string; mode: string; updated_at: string } | undefined;
    if (row) {
      return {
        chatId: row.chat_id,
        mode: row.mode as TelegramMemoryMode,
        updatedAt: row.updated_at,
      };
    }
    return { chatId, mode: "decisions_only", updatedAt: this.now() };
  }

  setMode(chatId: string, mode: TelegramMemoryMode): TelegramMemorySettings {
    const ts = this.now();
    this.db
      .prepare(
        `INSERT INTO group_memory_settings (chat_id, mode, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(chat_id) DO UPDATE SET mode = excluded.mode, updated_at = excluded.updated_at`,
      )
      .run(chatId, mode, ts);
    return { chatId, mode, updatedAt: ts };
  }

  private insertItem(input: {
    chatId: string;
    threadId?: string;
    kind: TelegramMemoryItemKind;
    text: string;
    status: TelegramMemoryItemStatus;
    confidence: number;
    owner?: string;
    dueAt?: string;
    sourceMessageIds: string[];
    dedupeKey: string;
    createdAt: string;
  }): { item: TelegramMemoryItem; created: boolean } {
    const existing = this.db
      .prepare(`SELECT * FROM group_memory_items WHERE chat_id = ? AND dedupe_key = ?`)
      .get(input.chatId, input.dedupeKey) as ItemRow | undefined;
    if (existing) {
      const current = rowToItem(existing);
      const merged = [...new Set([...current.sourceMessageIds, ...input.sourceMessageIds])];
      const ts = this.now();
      this.db
        .prepare(
          `UPDATE group_memory_items
           SET source_message_ids_json = ?, confidence = MAX(confidence, ?), updated_at = ?
           WHERE id = ?`,
        )
        .run(JSON.stringify(merged), input.confidence, ts, existing.id);
      return { item: { ...current, sourceMessageIds: merged, confidence: Math.max(current.confidence, input.confidence), updatedAt: ts }, created: false };
    }
    const id = this.idFactory();
    const ts = input.createdAt;
    this.db
      .prepare(
        `INSERT INTO group_memory_items
         (id, chat_id, thread_id, kind, text, status, owner, due_at, confidence,
          source_message_ids_json, dedupe_key, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.chatId,
        input.threadId ?? null,
        input.kind,
        input.text,
        input.status,
        input.owner ?? null,
        input.dueAt ?? null,
        input.confidence,
        JSON.stringify(input.sourceMessageIds),
        input.dedupeKey,
        ts,
        ts,
      );
    if (this.ftsAvailable) {
      this.db
        .prepare(
          `INSERT INTO group_memory_fts (item_id, chat_id, kind, text) VALUES (?, ?, ?, ?)`,
        )
        .run(id, input.chatId, input.kind, input.text);
    }
    return { item: this.getItem(id)!, created: true };
  }

  /** Deterministically extract and persist decisions/questions/follow-ups. */
  observeMessage(input: ObserveGroupMessageInput): GroupMemoryObserveResult {
    const settings = this.getSettings(input.chatId);
    if (settings.mode === "off") return { created: [], skipped: true };
    const createdAt = input.createdAt ?? this.now();
    const candidates = extractMemoryCandidates(input.text, settings.mode);
    const created: TelegramMemoryItem[] = [];
    const source = input.messageId ? [input.messageId] : [];
    for (const candidate of candidates) {
      const sourcePart = input.messageId ? `m:${input.messageId}` : `t:${hashText(candidate.text)}`;
      const dedupeKey = `${candidate.kind}:${sourcePart}:${hashText(candidate.text)}`;
      const result = this.insertItem({
        chatId: input.chatId,
        threadId: input.threadId,
        kind: candidate.kind,
        text: candidate.text,
        status: candidate.status,
        confidence: candidate.confidence,
        owner: candidate.owner ?? input.displayName,
        dueAt: candidate.dueAt,
        sourceMessageIds: source,
        dedupeKey,
        createdAt,
      });
      if (result.created) created.push(result.item);
    }
    return { created, skipped: false };
  }

  getItem(id: string): TelegramMemoryItem | undefined {
    const row = this.db.prepare(`SELECT * FROM group_memory_items WHERE id = ?`).get(id) as
      | ItemRow
      | undefined;
    return row ? rowToItem(row) : undefined;
  }

  /** Manual group-memory write used by MemoryPort callers. */
  addManual(input: {
    chatId: string;
    kind: TelegramMemoryItemKind;
    text: string;
    status?: TelegramMemoryItemStatus;
    confidence?: number;
    owner?: string;
    dueAt?: string;
    sourceMessageIds?: string[];
  }): TelegramMemoryItem {
    const text = normalizeText(input.text);
    const dedupeKey = `manual:${input.kind}:${hashText(text)}`;
    const status = input.status ?? (input.kind === "question" || input.kind === "follow_up" ? "open" : "confirmed");
    return this.insertItem({
      chatId: input.chatId,
      kind: input.kind,
      text,
      status,
      confidence: input.confidence ?? 0.8,
      ...(input.owner ? { owner: input.owner } : {}),
      ...(input.dueAt ? { dueAt: input.dueAt } : {}),
      sourceMessageIds: input.sourceMessageIds ?? [],
      dedupeKey,
      createdAt: this.now(),
    }).item;
  }

  deleteItem(id: string): boolean {
    const row = this.db.prepare(`SELECT * FROM group_memory_items WHERE id = ?`).get(id) as ItemRow | undefined;
    if (!row) return false;
    const tx = this.db.transaction(() => {
      if (this.ftsAvailable) this.db.prepare(`DELETE FROM group_memory_fts WHERE item_id = ?`).run(id);
      this.db.prepare(`DELETE FROM group_memory_items WHERE id = ?`).run(id);
    });
    tx();
    return true;
  }

  list(chatId: string, options: GroupMemoryListOptions = {}): TelegramMemoryItem[] {
    const clauses = ["chat_id = ?", "status != 'superseded'"];
    const params: Array<string | number> = [chatId];
    if (options.kind) {
      clauses.push("kind = ?");
      params.push(options.kind);
    }
    if (options.status) {
      clauses.push("status = ?");
      params.push(options.status);
    }
    params.push(Math.max(1, Math.min(100, options.limit ?? 20)));
    const rows = this.db
      .prepare(
        `SELECT * FROM group_memory_items
         WHERE ${clauses.join(" AND ")}
         ORDER BY updated_at DESC, created_at DESC
         LIMIT ?`,
      )
      .all(...params) as ItemRow[];
    return rows.map(rowToItem);
  }

  updateStatus(id: string, status: TelegramMemoryItemStatus): TelegramMemoryItem | undefined {
    const ts = this.now();
    const info = this.db
      .prepare(`UPDATE group_memory_items SET status = ?, updated_at = ? WHERE id = ?`)
      .run(status, ts, id);
    return info.changes > 0 ? this.getItem(id) : undefined;
  }

  catchUp(chatId: string, limit = 10): TelegramGroupCatchUp {
    return {
      chatId,
      decisions: this.list(chatId, { kind: "decision", limit }),
      openQuestions: this.list(chatId, { kind: "question", status: "open", limit }),
      followUps: this.list(chatId, { kind: "follow_up", status: "open", limit }),
      generatedAt: this.now(),
    };
  }

  search(chatId: string, query: string, limit = 10): TelegramMemoryItem[] {
    const tokens = query
      .replace(/[^\p{L}\p{N}_]+/gu, " ")
      .trim()
      .split(/\s+/)
      .filter((token) => token.length > 0);
    if (tokens.length === 0) return [];
    if (this.ftsAvailable) {
      const ftsQuery = tokens.map((token) => `"${token.replace(/"/g, '""')}"`).join(" AND ");
      try {
        const rows = this.db
          .prepare(
            `SELECT i.* FROM group_memory_fts f
             JOIN group_memory_items i ON i.id = f.item_id
             WHERE f.chat_id = ? AND group_memory_fts MATCH ? AND i.status != 'superseded'
             ORDER BY rank
             LIMIT ?`,
          )
          .all(chatId, ftsQuery, Math.max(1, Math.min(50, limit))) as ItemRow[];
        return rows.map(rowToItem);
      } catch {
        // fall through to LIKE
      }
    }
    const like = `%${tokens.join("%")}%`;
    const rows = this.db
      .prepare(
        `SELECT * FROM group_memory_items
         WHERE chat_id = ? AND status != 'superseded' AND text LIKE ? COLLATE NOCASE
         ORDER BY updated_at DESC LIMIT ?`,
      )
      .all(chatId, like, Math.max(1, Math.min(50, limit))) as ItemRow[];
    return rows.map(rowToItem);
  }

  /** Mark exact duplicates (same normalized text) of the same kind as superseded. */
  consolidate(chatId?: string): { superseded: number } {
    const params: string[] = [];
    let sql = `SELECT * FROM group_memory_items WHERE status != 'superseded'`;
    if (chatId) {
      sql += ` AND chat_id = ?`;
      params.push(chatId);
    }
    const rows = this.db.prepare(sql).all(...params) as ItemRow[];
    const keep = new Map<string, string>();
    let superseded = 0;
    for (const row of rows) {
      const key = `${row.chat_id}|${row.kind}|${normalizeText(row.text).toLowerCase()}`;
      const existing = keep.get(key);
      if (existing) {
        const older = row.created_at < existing ? row.id : existing;
        const newer = older === row.id ? existing : row.id;
        const ts = this.now();
        this.db
          .prepare(`UPDATE group_memory_items SET status = 'superseded', updated_at = ? WHERE id = ?`)
          .run(ts, older);
        keep.set(key, newer);
        superseded++;
      } else {
        keep.set(key, row.id);
      }
    }
    return { superseded };
  }

  deleteChatMemory(chatId: string): { deleted: number } {
    const ids = this.db
      .prepare(`SELECT id FROM group_memory_items WHERE chat_id = ?`)
      .all(chatId) as Array<{ id: string }>;
    const tx = this.db.transaction(() => {
      if (this.ftsAvailable) {
        this.db.prepare(`DELETE FROM group_memory_fts WHERE chat_id = ?`).run(chatId);
      }
      this.db.prepare(`DELETE FROM group_memory_items WHERE chat_id = ?`).run(chatId);
    });
    tx();
    return { deleted: ids.length };
  }
}

let singleton: GroupMemoryService | null = null;

export function getGroupMemoryService(): GroupMemoryService {
  if (!singleton) singleton = new GroupMemoryService();
  return singleton;
}
