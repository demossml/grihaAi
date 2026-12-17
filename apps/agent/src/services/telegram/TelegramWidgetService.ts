/**
 * Telegram Widgets runtime (Bot API 10.4+).
 *
 * Widget HTML is immutable and offline; authoritative state is stored locally
 * keyed by chat/message. A widget can only ask the bot through widget_query;
 * the bot answers within 15s and then updates chat_data through the API.
 */
import path from "node:path";
import { deflateSync } from "node:zlib";
import type Database from "better-sqlite3";
import { getConfigDir } from "@griha/config";
import { openSqlite, runMigrations } from "../../runtime/storage/sqlite.js";
import { TelegramApiExt, type TelegramRawCall } from "./TelegramApiExt.js";
import { renderWidget, fallbackWidgetText } from "./TelegramWidgetTemplates.js";

export interface TelegramWidgetBlockState {
  code: string;
  at: string;
}

let lastWidgetBlocked: TelegramWidgetBlockState | null = null;

/** Remember the last Telegram-side widget rejection (for /diagnose). */
export function recordTelegramWidgetBlocked(code: string): void {
  lastWidgetBlocked = { code, at: new Date().toISOString() };
}

export function getLastTelegramWidgetBlocked(): TelegramWidgetBlockState | null {
  return lastWidgetBlocked ? { ...lastWidgetBlocked } : null;
}

export function resetTelegramWidgetBlockedForTests(): void {
  lastWidgetBlocked = null;
}

/**
 * Telegram returned 400 INPUT_MEDIA_WIDGET_NOT_ALLOWED in production (general
 * bots are not allowed to use widgets, even in private chats). Detect it from
 * grammY/GrammyError or raw Bot API messages.
 */
export function isWidgetNotAllowedError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /INPUT_MEDIA_WIDGET_NOT_ALLOWED|NOT_ALLOWED_TO_USE_WIDGETS|widgets?[^\n]{0,40}(?:not allowed|unavailable|forbidden)/i.test(
    msg,
  );
}

export type TelegramWidgetKind = "finance" | "approval" | "receipt" | "group_status";

export type TelegramWidgetState =
  | {
      v: 1;
      kind: "finance";
      rev: number;
      period?: string;
      total: number;
      budget?: number;
      currency?: string;
      categories: Array<{ name: string; amount: number }>;
    }
  | {
      v: 1;
      kind: "approval";
      rev: number;
      items: Array<{
        id: string;
        title: string;
        status: "pending" | "approved" | "denied";
      }>;
    }
  | {
      v: 1;
      kind: "receipt";
      rev: number;
      items: Array<{
        id: string;
        merchant: string;
        amount: number;
        currency?: string;
        status: "needs_review" | "confirmed" | "skipped";
      }>;
    }
  | {
      v: 1;
      kind: "group_status";
      rev: number;
      groups: Array<{ title: string; messages?: number }>;
      queue: number;
      handoffs: number;
    };

export interface TelegramWidgetQueryInput {
  id: string;
  userId: string;
  chatId?: string;
  chatType?: string;
  messageId?: string;
  widgetId?: string;
  data: string;
}

export interface TelegramWidgetActionInput {
  kind: TelegramWidgetKind;
  action: string;
  arg?: string;
  state: TelegramWidgetState;
  userId: string;
  chatId?: string;
  messageId?: string;
}

export interface TelegramWidgetActionResult {
  state?: TelegramWidgetState;
  result?: unknown;
}

export interface TelegramWidgetServiceOptions {
  dbPath?: string;
  rawCall?: TelegramRawCall;
  getRawCall?: () => TelegramRawCall | undefined;
  now?: () => Date;
  isAllowed?: (userId: string) => boolean | Promise<boolean>;
  onAction?: (input: TelegramWidgetActionInput) => TelegramWidgetActionResult | Promise<TelegramWidgetActionResult>;
  logger?: (message: string) => void;
}

const WIDGET_MIGRATIONS = [
  {
    id: "001_widgets",
    up(db: Database.Database) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS widget_instances (
          chat_id TEXT NOT NULL,
          message_id TEXT NOT NULL,
          widget_id TEXT,
          owner_user_id TEXT NOT NULL,
          kind TEXT NOT NULL,
          chat_data TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          PRIMARY KEY (chat_id, message_id)
        );
        CREATE INDEX IF NOT EXISTS idx_widget_instances_widget
          ON widget_instances(widget_id);

        CREATE TABLE IF NOT EXISTS widget_queries (
          query_id TEXT PRIMARY KEY,
          chat_id TEXT,
          message_id TEXT,
          user_id TEXT NOT NULL,
          data TEXT NOT NULL,
          received_at TEXT NOT NULL,
          answered_at TEXT,
          result_json TEXT
        );
      `);
    },
  },
];

interface WidgetInstanceRow {
  chat_id: string;
  message_id: string;
  widget_id: string | null;
  owner_user_id: string;
  kind: string;
  chat_data: string;
}

export class TelegramWidgetError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "TelegramWidgetError";
  }
}

export function assertWidgetHtml(html: string): void {
  const bytes = Buffer.byteLength(html, "utf8");
  if (bytes === 0 || bytes > 32768) {
    throw new TelegramWidgetError("INPUT_MEDIA_WIDGET_TOO_LARGE", `widget html is ${bytes} bytes`);
  }
  const compressed = deflateSync(Buffer.from(html, "utf8"), { level: 9 }).length;
  if (compressed > 4096) {
    throw new TelegramWidgetError(
      "INPUT_MEDIA_WIDGET_TOO_LARGE",
      `compressed widget html is ${compressed} bytes (max 4096)`,
    );
  }
}

export function serializeWidgetState(state: TelegramWidgetState): string {
  const json = JSON.stringify(state);
  if (Buffer.byteLength(json, "utf8") > 1024) {
    throw new TelegramWidgetError("INPUT_MEDIA_WIDGET_DATA_TOO_LARGE", "widget state exceeds 1024 bytes");
  }
  return json;
}

export class TelegramWidgetService {
  private readonly db: Database.Database;
  private readonly now: () => Date;
  private readonly recentQueries = new Map<string, number[]>();

  constructor(private readonly options: TelegramWidgetServiceOptions = {}) {
    const dbPath =
      options.dbPath ?? path.join(getConfigDir(), "telegram-widgets.sqlite");
    this.db = openSqlite(dbPath);
    this.now = options.now ?? (() => new Date());
    runMigrations(this.db, WIDGET_MIGRATIONS, () => this.now().toISOString());
  }

  close(): void {
    this.db.close();
  }

  private raw(): TelegramRawCall {
    const raw = this.options.rawCall ?? this.options.getRawCall?.();
    if (!raw) throw new TelegramWidgetError("WIDGET_API_UNAVAILABLE", "raw Telegram API unavailable");
    return raw;
  }

  async sendWidget(
    chatId: number,
    ownerUserId: string,
    state: TelegramWidgetState,
    extra: { caption?: string; messageThreadId?: number } = {},
  ): Promise<{ messageId: number; caption: string }> {
    const payload = serializeWidgetState(state);
    const rendered = renderWidget(state.kind, state);
    assertWidgetHtml(rendered.html);
    const api = new TelegramApiExt(this.raw());
    const result = await api.sendWidget(chatId, rendered.html, {
      caption: extra.caption ?? rendered.caption,
      allowQueries: true,
      isShared: false,
      chatData: payload,
      ...(extra.messageThreadId !== undefined ? { messageThreadId: extra.messageThreadId } : {}),
    });
    if (result.messageId > 0) {
      const ts = this.now().toISOString();
      this.db
        .prepare(
          `INSERT OR REPLACE INTO widget_instances
           (chat_id, message_id, widget_id, owner_user_id, kind, chat_data, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          String(chatId),
          String(result.messageId),
          result.widgetId ?? null,
          ownerUserId,
          state.kind,
          payload,
          ts,
          ts,
        );
    }
    return { messageId: result.messageId, caption: rendered.caption };
  }

  fallbackText(state: TelegramWidgetState): string {
    return fallbackWidgetText(state.kind, state);
  }

  private rateLimited(userId: string): boolean {
    const now = this.now().getTime();
    const recent = (this.recentQueries.get(userId) ?? []).filter((t) => now - t < 5000);
    if (recent.length >= 5) {
      this.recentQueries.set(userId, recent);
      return true;
    }
    recent.push(now);
    this.recentQueries.set(userId, recent);
    return false;
  }

  private findInstance(input: TelegramWidgetQueryInput): WidgetInstanceRow | undefined {
    if (input.chatId && input.messageId) {
      return this.db
        .prepare(`SELECT * FROM widget_instances WHERE chat_id = ? AND message_id = ?`)
        .get(input.chatId, input.messageId) as WidgetInstanceRow | undefined;
    }
    if (input.widgetId) {
      return this.db
        .prepare(`SELECT * FROM widget_instances WHERE widget_id = ? LIMIT 1`)
        .get(input.widgetId) as WidgetInstanceRow | undefined;
    }
    return undefined;
  }

  /**
   * Handles a widget_query/shared_widget_query. Always answers (within the
   * 15s Bot API deadline), including on validation errors.
   */
  async handleQuery(input: TelegramWidgetQueryInput): Promise<void> {
    const api = new TelegramApiExt(this.raw());
    const existing = this.db
      .prepare(`SELECT result_json FROM widget_queries WHERE query_id = ?`)
      .get(input.id) as { result_json: string | null } | undefined;
    if (existing) {
      await api.answerWidgetQuery(input.id, existing.result_json ?? undefined);
      return;
    }
    const ts = this.now().toISOString();
    this.db
      .prepare(
        `INSERT INTO widget_queries (query_id, chat_id, message_id, user_id, data, received_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.id,
        input.chatId ?? null,
        input.messageId ?? null,
        input.userId,
        input.data,
        ts,
      );

    let result: unknown;
    let newState: TelegramWidgetState | undefined;
    try {
      if (input.chatType && input.chatType !== "private") {
        throw new TelegramWidgetError("WIDGET_PRIVATE_ONLY", "widgets in production work only in private chats");
      }
      if (input.data.length === 0 || Buffer.byteLength(input.data, "utf8") > 64) {
        throw new TelegramWidgetError("WIDGET_QUERY_INVALID", "widget query data is invalid");
      }
      if (this.rateLimited(input.userId)) {
        throw new TelegramWidgetError("WIDGET_RATE_LIMITED", "too many widget queries");
      }
      const row = this.findInstance(input);
      if (!row) throw new TelegramWidgetError("WIDGET_NOT_FOUND", "widget instance not found");
      if (row.owner_user_id !== input.userId) {
        const allowed = await this.options.isAllowed?.(input.userId);
        if (!allowed) throw new TelegramWidgetError("WIDGET_FORBIDDEN", "not allowed to act on widget");
      }
      const state = JSON.parse(row.chat_data) as TelegramWidgetState;
      const action = input.data.includes(":") ? input.data.slice(0, input.data.indexOf(":")) : input.data;
      const arg = input.data.includes(":") ? input.data.slice(input.data.indexOf(":") + 1) : undefined;
      const handled = await this.options.onAction?.({
        kind: state.kind,
        action,
        ...(arg !== undefined ? { arg } : {}),
        state,
        userId: input.userId,
        ...(input.chatId ? { chatId: input.chatId } : {}),
        ...(input.messageId ? { messageId: input.messageId } : {}),
      });
      newState = handled?.state;
      result = handled?.result ?? { ok: true };
      if (newState) serializeWidgetState(newState);
    } catch (err: unknown) {
      const code = err instanceof TelegramWidgetError ? err.code : "WIDGET_INTERNAL_ERROR";
      result = { ok: false, error: code };
      this.options.logger?.(`[telegram-widget] query failed: ${code}`);
    }

    const resultJson = JSON.stringify(result);
    await api.answerWidgetQuery(input.id, resultJson);

    if (newState && input.chatId && input.messageId) {
      const payload = serializeWidgetState(newState);
      try {
        await api.editMessageWidgetData(Number(input.chatId), Number(input.messageId), {
          chatData: payload,
        });
        this.db
          .prepare(`UPDATE widget_instances SET chat_data = ?, updated_at = ? WHERE chat_id = ? AND message_id = ?`)
          .run(payload, this.now().toISOString(), input.chatId, input.messageId);
      } catch (err: unknown) {
        this.options.logger?.(
          `[telegram-widget] edit failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    this.db
      .prepare(`UPDATE widget_queries SET answered_at = ?, result_json = ? WHERE query_id = ?`)
      .run(this.now().toISOString(), resultJson, input.id);
  }
}
