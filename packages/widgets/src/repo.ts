import fs from "node:fs";
import path from "node:path";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import Database from "better-sqlite3";
import { getConfigDir } from "@griha/config";
import { validateWidgetDocument } from "./schema.js";
import type {
  WidgetAccessSpec,
  WidgetDocument,
  WidgetEventRecord,
  WidgetKind,
  WidgetMessageRecord,
  WidgetRecord,
  WidgetStatus,
} from "./types.js";

export const WIDGET_DB_FILE = "widgets.sqlite";

export function getWidgetDbPath(): string {
  return process.env.GRISH_AI_WIDGETS_DB || path.join(getConfigDir(), WIDGET_DB_FILE);
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS widgets (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL,
  workspace_id TEXT,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT,
  document_json TEXT NOT NULL,
  access_mode TEXT NOT NULL,
  chat_id TEXT,
  access_json TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  expires_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_widgets_chat ON widgets(chat_id);
CREATE INDEX IF NOT EXISTS idx_widgets_status ON widgets(status);

CREATE TABLE IF NOT EXISTS widget_messages (
  id TEXT PRIMARY KEY,
  widget_id TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  chat_type TEXT NOT NULL,
  message_id INTEGER,
  button_kind TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_widget_messages_widget ON widget_messages(widget_id);

CREATE TABLE IF NOT EXISTS widget_events (
  id TEXT PRIMARY KEY,
  widget_id TEXT NOT NULL,
  actor_user_id TEXT,
  event TEXT NOT NULL,
  payload_json TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_widget_events_widget ON widget_events(widget_id, created_at);

CREATE TABLE IF NOT EXISTS widget_access_tokens (
  id TEXT PRIMARY KEY,
  widget_id TEXT NOT NULL,
  chat_id TEXT,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT,
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_widget_tokens_widget ON widget_access_tokens(widget_id);

CREATE TABLE IF NOT EXISTS widget_action_results (
  widget_id TEXT NOT NULL,
  action_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  result_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (widget_id, action_id, idempotency_key)
);
`;

interface WidgetRow {
  id: string;
  owner_user_id: string;
  workspace_id: string | null;
  kind: string;
  title: string;
  description: string | null;
  document_json: string;
  access_mode: string;
  chat_id: string | null;
  access_json: string | null;
  status: string;
  version: number;
  created_at: string;
  updated_at: string;
  expires_at: string | null;
}

interface MessageRow {
  id: string;
  widget_id: string;
  chat_id: string;
  chat_type: string;
  message_id: number | null;
  button_kind: string;
  created_at: string;
}

interface EventRow {
  id: string;
  widget_id: string;
  actor_user_id: string | null;
  event: string;
  payload_json: string | null;
  created_at: string;
}

export interface CreateWidgetInput {
  ownerUserId: string;
  workspaceId?: string;
  document: WidgetDocument;
  expiresAt?: string;
}

export interface UpdateWidgetInput {
  document?: WidgetDocument;
  expiresAt?: string | null;
  status?: WidgetStatus;
}

export interface WidgetMessageInput {
  widgetId: string;
  chatId: string;
  chatType: string;
  messageId?: number;
  buttonKind: "web_app" | "url" | "link_text";
}

export class WidgetRepository {
  private readonly db: Database.Database;
  private readonly now: () => Date;

  constructor(dbPath: string = getWidgetDbPath(), now: () => Date = () => new Date()) {
    this.now = now;
    const dir = path.dirname(dbPath);
    if (dir) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.db = new Database(dbPath);
    this.db.pragma("journal_mode = WAL");
    this.db.exec(SCHEMA_SQL);
  }

  close(): void {
    this.db.close();
  }

  private newWidgetId(): string {
    return `w_${randomBytes(6).toString("hex")}`;
  }

  private parseRow(row: WidgetRow): WidgetRecord {
    let document: WidgetDocument;
    try {
      document = JSON.parse(row.document_json) as WidgetDocument;
    } catch {
      document = { schemaVersion: 1, kind: "custom", title: row.title, blocks: [] };
    }
    let access: WidgetAccessSpec = { mode: "owner" };
    if (row.access_mode === "chat") {
      let membership: "strict" | "token" = "strict";
      if (row.access_json) {
        try {
          const parsed = JSON.parse(row.access_json) as { membership?: unknown };
          if (parsed.membership === "token") membership = "token";
        } catch {
          membership = "strict";
        }
      }
      access = { mode: "chat", ...(row.chat_id ? { chatId: row.chat_id } : {}), membership };
    } else if (row.access_mode === "users") {
      try {
        const parsed = JSON.parse(row.access_json ?? "{}") as { userIds?: unknown };
        access = {
          mode: "users",
          userIds: Array.isArray(parsed.userIds) ? parsed.userIds.map(String) : [],
        };
      } catch {
        access = { mode: "users", userIds: [] };
      }
    }
    return {
      id: row.id,
      ownerUserId: row.owner_user_id,
      ...(row.workspace_id ? { workspaceId: row.workspace_id } : {}),
      kind: row.kind as WidgetKind,
      title: row.title,
      ...(row.description ? { description: row.description } : {}),
      document,
      access,
      status: row.status as WidgetStatus,
      version: row.version,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      ...(row.expires_at ? { expiresAt: row.expires_at } : {}),
    };
  }

  create(input: CreateWidgetInput): WidgetRecord {
    const validated = validateWidgetDocument(input.document);
    if (!validated.ok || !validated.document) {
      throw new Error(`widget_invalid: ${validated.errors.join("; ")}`);
    }
    const document = validated.document;
    const access = document.access ?? { mode: "owner" };
    const now = this.now().toISOString();
    const id = this.newWidgetId();
    const expiresAt =
      input.expiresAt ??
      document.meta?.expiresAt ??
      null;
    this.db
      .prepare(
        `INSERT INTO widgets (id, owner_user_id, workspace_id, kind, title, description, document_json, access_mode, chat_id, access_json, status, version, created_at, updated_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', 1, ?, ?, ?)`,
      )
      .run(
        id,
        input.ownerUserId,
        input.workspaceId ?? null,
        document.kind,
        document.title,
        document.description ?? null,
        JSON.stringify(document),
        access.mode,
        access.mode === "chat" ? access.chatId ?? null : null,
        access.mode === "chat"
          ? JSON.stringify({ membership: access.membership ?? "strict" })
          : access.mode === "users"
            ? JSON.stringify({ userIds: access.userIds ?? [] })
            : null,
        now,
        now,
        expiresAt,
      );
    const record = this.get(id);
    if (!record) throw new Error("widget_create_failed");
    this.recordEvent(id, input.ownerUserId, "created", { version: 1 });
    return record;
  }

  get(id: string): WidgetRecord | null {
    const row = this.db.prepare(`SELECT * FROM widgets WHERE id = ?`).get(id) as WidgetRow | undefined;
    return row ? this.parseRow(row) : null;
  }

  list(ownerUserId?: string, limit = 200): WidgetRecord[] {
    const rows = ownerUserId
      ? (this.db
          .prepare(`SELECT * FROM widgets WHERE owner_user_id = ? ORDER BY updated_at DESC LIMIT ?`)
          .all(ownerUserId, Math.min(500, Math.max(1, limit))) as WidgetRow[])
      : (this.db
          .prepare(`SELECT * FROM widgets ORDER BY updated_at DESC LIMIT ?`)
          .all(Math.min(500, Math.max(1, limit))) as WidgetRow[]);
    return rows.map((r) => this.parseRow(r));
  }

  update(id: string, ownerUserId: string, patch: UpdateWidgetInput): WidgetRecord | null {
    const existing = this.get(id);
    if (!existing) return null;
    if (existing.ownerUserId !== ownerUserId) throw new Error("widget_forbidden");
    const document = patch.document ?? existing.document;
    const validated = validateWidgetDocument(document);
    if (!validated.ok || !validated.document) {
      throw new Error(`widget_invalid: ${validated.errors.join("; ")}`);
    }
    const nextDoc = validated.document;
    const access = nextDoc.access ?? { mode: "owner" };
    const now = this.now().toISOString();
    const expiresAt =
      patch.expiresAt === null
        ? null
        : patch.expiresAt !== undefined
          ? patch.expiresAt
          : nextDoc.meta?.expiresAt ?? existing.expiresAt ?? null;
    const status = patch.status ?? existing.status;
    const version = existing.version + 1;
    this.db
      .prepare(
        `UPDATE widgets SET kind = ?, title = ?, description = ?, document_json = ?, access_mode = ?, chat_id = ?, access_json = ?, status = ?, version = ?, updated_at = ?, expires_at = ? WHERE id = ?`,
      )
      .run(
        nextDoc.kind,
        nextDoc.title,
        nextDoc.description ?? null,
        JSON.stringify(nextDoc),
        access.mode,
        access.mode === "chat" ? access.chatId ?? null : null,
        access.mode === "chat"
          ? JSON.stringify({ membership: access.membership ?? "strict" })
          : access.mode === "users"
            ? JSON.stringify({ userIds: access.userIds ?? [] })
            : null,
        status,
        version,
        now,
        expiresAt,
        id,
      );
    if (status === "revoked") this.revokeTokens(id);
    this.recordEvent(id, ownerUserId, "updated", { version });
    return this.get(id);
  }

  revoke(id: string, ownerUserId: string): WidgetRecord | null {
    return this.update(id, ownerUserId, { status: "revoked" });
  }

  delete(id: string, ownerUserId: string): boolean {
    const existing = this.get(id);
    if (!existing || existing.ownerUserId !== ownerUserId) return false;
    this.db.prepare(`DELETE FROM widget_access_tokens WHERE widget_id = ?`).run(id);
    const info = this.db.prepare(`DELETE FROM widgets WHERE id = ?`).run(id);
    return info.changes > 0;
  }

  addMessage(input: WidgetMessageInput): WidgetMessageRecord {
    const id = randomUUID();
    const now = this.now().toISOString();
    this.db
      .prepare(
        `INSERT INTO widget_messages (id, widget_id, chat_id, chat_type, message_id, button_kind, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, input.widgetId, input.chatId, input.chatType, input.messageId ?? null, input.buttonKind, now);
    return {
      id,
      widgetId: input.widgetId,
      chatId: input.chatId,
      chatType: input.chatType,
      ...(input.messageId !== undefined ? { messageId: input.messageId } : {}),
      buttonKind: input.buttonKind,
      createdAt: now,
    };
  }

  listMessages(widgetId: string): WidgetMessageRecord[] {
    const rows = this.db
      .prepare(`SELECT * FROM widget_messages WHERE widget_id = ? ORDER BY created_at DESC LIMIT 200`)
      .all(widgetId) as MessageRow[];
    return rows.map((r) => ({
      id: r.id,
      widgetId: r.widget_id,
      chatId: r.chat_id,
      chatType: r.chat_type,
      ...(r.message_id !== null ? { messageId: r.message_id } : {}),
      buttonKind: r.button_kind as WidgetMessageRecord["buttonKind"],
      createdAt: r.created_at,
    }));
  }

  recordEvent(widgetId: string, actorUserId: string | undefined, event: string, payload?: Record<string, unknown>): void {
    this.db
      .prepare(
        `INSERT INTO widget_events (id, widget_id, actor_user_id, event, payload_json, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        randomUUID(),
        widgetId,
        actorUserId ?? null,
        event,
        payload ? JSON.stringify(payload) : null,
        this.now().toISOString(),
      );
  }

  listEvents(widgetId: string, limit = 100): WidgetEventRecord[] {
    const rows = this.db
      .prepare(`SELECT * FROM widget_events WHERE widget_id = ? ORDER BY created_at DESC LIMIT ?`)
      .all(widgetId, Math.min(200, Math.max(1, limit))) as EventRow[];
    return rows.map((r) => ({
      id: r.id,
      widgetId: r.widget_id,
      ...(r.actor_user_id ? { actorUserId: r.actor_user_id } : {}),
      event: r.event,
      ...(r.payload_json
        ? { payload: JSON.parse(r.payload_json) as Record<string, unknown> }
        : {}),
      createdAt: r.created_at,
    }));
  }

  issueAccessToken(widgetId: string, chatId: string | null, ttlHours = 24 * 30): { token: string; expiresAt: string } {
    const token = randomBytes(12).toString("base64url");
    const tokenHash = createHash("sha256").update(token).digest("hex");
    const now = this.now();
    const expiresAt = new Date(now.getTime() + ttlHours * 3600_000).toISOString();
    this.db
      .prepare(
        `INSERT INTO widget_access_tokens (id, widget_id, chat_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(randomUUID(), widgetId, chatId, tokenHash, expiresAt, now.toISOString());
    return { token, expiresAt };
  }

  validateAccessToken(widgetId: string, chatId: string | null, token: string | undefined): boolean {
    if (!token) return false;
    const hash = createHash("sha256").update(token).digest("hex");
    const row = this.db
      .prepare(
        `SELECT * FROM widget_access_tokens WHERE widget_id = ? AND token_hash = ? AND revoked_at IS NULL LIMIT 1`,
      )
      .get(widgetId, hash) as { chat_id: string | null; expires_at: string | null } | undefined;
    if (!row) return false;
    if (row.expires_at && Date.parse(row.expires_at) <= this.now().getTime()) return false;
    if (row.chat_id && chatId && row.chat_id !== chatId) return false;
    this.db
      .prepare(`UPDATE widget_access_tokens SET last_used_at = ? WHERE widget_id = ? AND token_hash = ?`)
      .run(this.now().toISOString(), widgetId, hash);
    return true;
  }

  revokeTokens(widgetId: string): void {
    this.db
      .prepare(`UPDATE widget_access_tokens SET revoked_at = ? WHERE widget_id = ? AND revoked_at IS NULL`)
      .run(this.now().toISOString(), widgetId);
  }

  getActionResult(widgetId: string, actionId: string, idempotencyKey: string): unknown | null {
    const row = this.db
      .prepare(`SELECT result_json FROM widget_action_results WHERE widget_id = ? AND action_id = ? AND idempotency_key = ?`)
      .get(widgetId, actionId, idempotencyKey) as { result_json: string } | undefined;
    if (!row) return null;
    try {
      return JSON.parse(row.result_json) as unknown;
    } catch {
      return null;
    }
  }

  saveActionResult(widgetId: string, actionId: string, idempotencyKey: string, result: unknown): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO widget_action_results (widget_id, action_id, idempotency_key, result_json, created_at) VALUES (?, ?, ?, ?, ?)`,
      )
      .run(widgetId, actionId, idempotencyKey, JSON.stringify(result), this.now().toISOString());
  }
}

export function createWidgetRepository(dbPath?: string, now?: () => Date): WidgetRepository {
  return new WidgetRepository(dbPath, now);
}
