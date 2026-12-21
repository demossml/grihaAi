/**
 * DocumentsRepository — SQLite store для чеков/накладных.
 * Файл: ~/.grish-ai/documents.sqlite (отдельный от memory — не ломает миграции).
 */
import Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import type { ExpenseDocument, ExpensesQuery, ExpensesQueryResult } from "./types.js";
import type { ChatArchiveRecord } from "./chat-archive.js";

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS expense_documents (
  id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL,
  thread_id TEXT,
  message_id TEXT,
  from_user_id TEXT,
  file_id TEXT,
  file_unique_id TEXT,
  file_name TEXT,
  mime_type TEXT,
  kind TEXT NOT NULL DEFAULT 'unknown',
  doc_date TEXT NOT NULL,
  supplier TEXT,
  total REAL,
  currency TEXT NOT NULL DEFAULT 'RUB',
  raw_text TEXT,
  items_json TEXT,
  payment_purpose TEXT,
  confidence REAL NOT NULL DEFAULT 0,
  needs_review INTEGER NOT NULL DEFAULT 1,
  source TEXT NOT NULL DEFAULT 'telegram',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_expense_chat_date
  ON expense_documents(chat_id, doc_date);
CREATE INDEX IF NOT EXISTS idx_expense_supplier
  ON expense_documents(supplier);
CREATE INDEX IF NOT EXISTS idx_expense_file_unique
  ON expense_documents(file_unique_id);

CREATE TABLE IF NOT EXISTS chat_archive (
  id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL,
  thread_id TEXT,
  message_id TEXT,
  from_user_id TEXT,
  kind TEXT NOT NULL DEFAULT 'text',
  doc_date TEXT,
  supplier TEXT,
  total REAL,
  currency TEXT,
  raw_text TEXT,
  file_id TEXT,
  file_unique_id TEXT,
  file_name TEXT,
  mime_type TEXT,
  items_json TEXT,
  confidence REAL NOT NULL DEFAULT 0,
  needs_review INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_archive_chat_msg
  ON chat_archive(chat_id, message_id);
CREATE INDEX IF NOT EXISTS idx_archive_chat_file
  ON chat_archive(chat_id, file_unique_id);
CREATE INDEX IF NOT EXISTS idx_archive_chat_date
  ON chat_archive(chat_id, created_at);

CREATE TABLE IF NOT EXISTS telegram_media (
  id INTEGER PRIMARY KEY,
  chat_id TEXT NOT NULL,
  message_id INTEGER NOT NULL,
  thread_id TEXT,
  file_unique_id TEXT NOT NULL,
  telegram_file_id TEXT NOT NULL,
  storage_key TEXT NOT NULL,
  mime_type TEXT,
  file_name TEXT,
  size_bytes INTEGER,
  sha256 TEXT,
  caption TEXT,
  processing_status TEXT NOT NULL DEFAULT 'received',
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(chat_id, message_id, file_unique_id)
);

CREATE INDEX IF NOT EXISTS idx_media_chat_unique
  ON telegram_media(chat_id, file_unique_id);
CREATE INDEX IF NOT EXISTS idx_media_status_updated
  ON telegram_media(processing_status, updated_at);

-- PROMPT 6: claim-and-lease idempotency входящих Telegram updates по update_id.
CREATE TABLE IF NOT EXISTS processed_updates (
  update_id    INTEGER PRIMARY KEY,
  state        TEXT NOT NULL DEFAULT 'processing'
               CHECK (state IN ('processing','done')),
  claimed_at   INTEGER NOT NULL,
  completed_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_processed_updates_state_claimed
  ON processed_updates(state, claimed_at);
`;

/** Миграция форумных тем (ADD COLUMN thread_id). */
const THREAD_MIGRATION_SQL = `
ALTER TABLE expense_documents ADD COLUMN thread_id TEXT;
CREATE INDEX IF NOT EXISTS idx_expense_chat_thread_date
  ON expense_documents(chat_id, thread_id, doc_date);
`;

interface DocRow {
  id: string;
  chat_id: string;
  thread_id: string | null;
  message_id: string | null;
  from_user_id: string | null;
  file_id: string | null;
  file_unique_id: string | null;
  file_name: string | null;
  mime_type: string | null;
  kind: string;
  doc_date: string;
  supplier: string | null;
  total: number | null;
  currency: string;
  raw_text: string | null;
  items_json: string | null;
  payment_purpose: string | null;
  confidence: number;
  needs_review: number;
  source: string;
  created_at: string;
  updated_at: string;
}

interface ArchiveRow {
  id: string;
  chat_id: string;
  thread_id: string | null;
  message_id: string | null;
  from_user_id: string | null;
  kind: string;
  doc_date: string | null;
  supplier: string | null;
  total: number | null;
  currency: string | null;
  raw_text: string | null;
  file_id: string | null;
  file_unique_id: string | null;
  file_name: string | null;
  mime_type: string | null;
  items_json: string | null;
  confidence: number;
  needs_review: number;
  created_at: string;
  ocr_status: string | null;
  expense_id: string | null;
  is_edited: number;
  revision: number;
  caption: string | null;
  storage_key?: string | null;
}

/** State machine обработки медиа (PROMPT 07). */
export type MediaProcessingStatus =
  | "received"
  | "downloading"
  | "stored"
  | "processing"
  | "processed"
  | "failed"
  | "dead_letter";

export interface TelegramMediaRecord {
  id: number;
  chatId: string;
  messageId: number;
  threadId?: string;
  fileUniqueId: string;
  telegramFileId: string;
  storageKey: string;
  mimeType?: string;
  fileName?: string;
  sizeBytes?: number;
  sha256?: string;
  caption?: string;
  processingStatus: MediaProcessingStatus;
  lastError?: string;
  createdAt: string;
  updatedAt: string;
}

interface MediaRow {
  id: number;
  chat_id: string;
  message_id: number;
  thread_id: string | null;
  file_unique_id: string;
  telegram_file_id: string;
  storage_key: string;
  mime_type: string | null;
  file_name: string | null;
  size_bytes: number | null;
  sha256: string | null;
  caption: string | null;
  processing_status: string;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

function mediaRowToRecord(row: MediaRow): TelegramMediaRecord {
  return {
    id: row.id,
    chatId: row.chat_id,
    messageId: row.message_id,
    threadId: row.thread_id ?? undefined,
    fileUniqueId: row.file_unique_id,
    telegramFileId: row.telegram_file_id,
    storageKey: row.storage_key,
    mimeType: row.mime_type ?? undefined,
    fileName: row.file_name ?? undefined,
    sizeBytes: row.size_bytes ?? undefined,
    sha256: row.sha256 ?? undefined,
    caption: row.caption ?? undefined,
    processingStatus: row.processing_status as MediaProcessingStatus,
    lastError: row.last_error ?? undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function archiveRowToRecord(row: ArchiveRow): ChatArchiveRecord {
  return {
    id: row.id,
    chatId: row.chat_id,
    threadId: row.thread_id ?? undefined,
    messageId: row.message_id ?? undefined,
    fromUserId: row.from_user_id ?? undefined,
    kind: row.kind as ChatArchiveRecord["kind"],
    docDate: row.doc_date ?? undefined,
    supplier: row.supplier ?? undefined,
    total: row.total ?? undefined,
    currency: row.currency ?? undefined,
    rawText: row.raw_text ?? undefined,
    fileId: row.file_id ?? undefined,
    fileUniqueId: row.file_unique_id ?? undefined,
    fileName: row.file_name ?? undefined,
    mimeType: row.mime_type ?? undefined,
    itemsJson: row.items_json ?? undefined,
    confidence: row.confidence,
    needsReview: row.needs_review !== 0,
    createdAt: row.created_at,
    ocrStatus: (row.ocr_status ?? undefined) as ChatArchiveRecord["ocrStatus"],
    expenseId: row.expense_id ?? undefined,
    isEdited: row.is_edited !== 0,
    revision: row.revision,
    caption: row.caption ?? undefined,
    storageKey: row.storage_key ?? undefined,
  };
}

/** Запрос истории группы (H5: limit уже заклэмплен вызывающим). */
export interface ArchiveListQuery {
  chatId: string;
  threadId?: string;
  limit: number;
  beforeMessageId?: string;
  kinds?: string[];
  fromDate?: string;
  toDate?: string;
}

function rowToDoc(row: DocRow): ExpenseDocument {
  return {
    id: row.id,
    chatId: row.chat_id,
    threadId: row.thread_id ?? undefined,
    messageId: row.message_id ?? undefined,
    fromUserId: row.from_user_id ?? undefined,
    fileId: row.file_id ?? undefined,
    fileUniqueId: row.file_unique_id ?? undefined,
    fileName: row.file_name ?? undefined,
    mimeType: row.mime_type ?? undefined,
    kind: row.kind as ExpenseDocument["kind"],
    docDate: row.doc_date,
    supplier: row.supplier ?? undefined,
    total: row.total ?? undefined,
    currency: row.currency,
    rawText: row.raw_text ?? undefined,
    itemsJson: row.items_json ?? undefined,
    paymentPurpose: row.payment_purpose ?? undefined,
    confidence: row.confidence,
    needsReview: row.needs_review !== 0,
    source: row.source as ExpenseDocument["source"],
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** PROMPT 6: результат claim'а входящего Telegram update (state machine §2). */
export type UpdateClaimResult =
  | "ok"
  | "reclaimed"
  | "duplicate_in_flight"
  | "duplicate_done";

export class DocumentsRepository {
  private db: Database.Database;

  constructor(private readonly dbPath: string) {
    this.db = new Database(dbPath);
    this.db.pragma("journal_mode = WAL");
    // supplier-фильтр в SQL должен быть case-insensitive и понимать кириллицу —
    // встроенный lower() в sqlite умеет только ASCII, поэтому регистрируем JS-функцию.
    this.db.function("lower_utf8", (s: unknown) => (s == null ? "" : String(s).toLowerCase()));
    this.db.exec(SCHEMA_SQL);
    // Миграция: forum topics (thread_id) для баз документов MVP.
    const columns = new Set(
      (this.db.pragma("table_info(expense_documents)") as Array<{ name: string }>).map(
        (c) => c.name,
      ),
    );
    if (!columns.has("thread_id")) {
      this.db.exec(THREAD_MIGRATION_SQL);
    } else {
      this.db.exec(
        `CREATE INDEX IF NOT EXISTS idx_expense_chat_thread_date
         ON expense_documents(chat_id, thread_id, doc_date);`,
      );
    }
    // R5: назначение платежа для явной записи расхода секретарём.
    if (!columns.has("payment_purpose")) {
      this.db.exec("ALTER TABLE expense_documents ADD COLUMN payment_purpose TEXT;");
    }
    // Listen-only OCR: additive-колонки архива (ocr_status/expense_id).
    const archiveColumns = new Set(
      (this.db.pragma("table_info(chat_archive)") as Array<{ name: string }>).map(
        (c) => c.name,
      ),
    );
    if (!archiveColumns.has("ocr_status")) {
      this.db.exec("ALTER TABLE chat_archive ADD COLUMN ocr_status TEXT;");
    }
    if (!archiveColumns.has("expense_id")) {
      this.db.exec("ALTER TABLE chat_archive ADD COLUMN expense_id TEXT;");
    }
    // PROMPT 02: ревизии правок (edited_message/edited_channel_post).
    if (!archiveColumns.has("is_edited")) {
      this.db.exec("ALTER TABLE chat_archive ADD COLUMN is_edited INTEGER NOT NULL DEFAULT 0;");
    }
    if (!archiveColumns.has("revision")) {
      this.db.exec("ALTER TABLE chat_archive ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;");
    }
    // PROMPT 04: caption хранится отдельно от OCR/STT-текста.
    if (!archiveColumns.has("caption")) {
      this.db.exec("ALTER TABLE chat_archive ADD COLUMN caption TEXT;");
    }
  }

  close(): void {
    this.db.close();
  }

  /**
   * PROMPT 6: first-wins claim входящего Telegram update по update_id.
   * `processing` + свежий lease → duplicate_in_flight; истёкший lease →
   * CAS-reclaim (ровно один победитель); `done` → duplicate_done.
   */
  claimProcessedUpdate(
    updateId: number,
    nowMs: number,
    leaseMs: number,
  ): UpdateClaimResult {
    const inserted = this.db
      .prepare(
        `INSERT OR IGNORE INTO processed_updates (update_id, state, claimed_at)
         VALUES (?, 'processing', ?)`,
      )
      .run(updateId, nowMs);
    if (inserted.changes === 1) return "ok";

    const row = this.db
      .prepare(`SELECT state, claimed_at FROM processed_updates WHERE update_id = ?`)
      .get(updateId) as { state: string; claimed_at: number } | undefined;
    if (!row) return "ok"; // гонка (строка удалена другим writer) — обрабатываем.
    if (row.state === "done") return "duplicate_done";
    if (nowMs - row.claimed_at < leaseMs) return "duplicate_in_flight";

    const reclaimed = this.db
      .prepare(
        `UPDATE processed_updates SET claimed_at = ?
         WHERE update_id = ? AND state = 'processing' AND claimed_at <= ?`,
      )
      .run(nowMs, updateId, nowMs - leaseMs);
    return reclaimed.changes === 1 ? "reclaimed" : "duplicate_in_flight";
  }

  /** PROMPT 6: terminal state — ставится только после успешной обработки. */
  markProcessedUpdateDone(updateId: number, nowMs: number): void {
    this.db
      .prepare(
        `UPDATE processed_updates SET state = 'done', completed_at = ? WHERE update_id = ?`,
      )
      .run(nowMs, updateId);
  }

  /** PROMPT 6: TTL-очистка завершённых update'ов (таблица не растёт вечно). */
  cleanupProcessedUpdates(beforeMs: number): void {
    this.db
      .prepare(`DELETE FROM processed_updates WHERE state = 'done' AND completed_at < ?`)
      .run(beforeMs);
  }

  /**
   * Вставка с дедупом: тот же file_unique_id + chat_id → вернуть existing.
   * Атомарно (транзакция) — повторная доставка Telegram не создаёт дубль (PROMPT 07).
   */
  async insert(doc: ExpenseDocument): Promise<ExpenseDocument> {
    if (doc.fileUniqueId) {
      const existing = await this.findByFileUniqueId(doc.chatId, doc.fileUniqueId);
      if (existing) return existing;
    }
    const id = doc.id || randomUUID();
    const now = new Date().toISOString();
    const runInsert = this.db.transaction((): string => {
      if (doc.fileUniqueId) {
        const inside = this.db
          .prepare(`SELECT id FROM expense_documents WHERE chat_id = ? AND file_unique_id = ?`)
          .get(doc.chatId, doc.fileUniqueId) as { id: string } | undefined;
        if (inside) return inside.id;
      }
      this.db
        .prepare(
          `INSERT INTO expense_documents
           (id, chat_id, thread_id, message_id, from_user_id, file_id, file_unique_id, file_name, mime_type,
            kind, doc_date, supplier, total, currency, raw_text, items_json, payment_purpose,
            confidence, needs_review, source, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          doc.chatId,
          doc.threadId ?? null,
          doc.messageId ?? null,
          doc.fromUserId ?? null,
          doc.fileId ?? null,
          doc.fileUniqueId ?? null,
          doc.fileName ?? null,
          doc.mimeType ?? null,
          doc.kind,
          doc.docDate,
          doc.supplier ?? null,
          doc.total ?? null,
          doc.currency || "RUB",
          doc.rawText ?? null,
          doc.itemsJson ?? null,
          doc.paymentPurpose ?? null,
          doc.confidence,
          doc.needsReview ? 1 : 0,
          doc.source,
          now,
          now,
        );
      return id;
    });
    const insertedId = runInsert();
    return (await this.getById(insertedId))!;
  }

  async findByMessageId(chatId: string, messageId: string): Promise<ExpenseDocument | null> {
    const row = this.db
      .prepare(`SELECT * FROM expense_documents WHERE chat_id = ? AND message_id = ? ORDER BY created_at ASC LIMIT 1`)
      .get(chatId, messageId) as DocRow | undefined;
    return row ? rowToDoc(row) : null;
  }

  async findByFileUniqueId(chatId: string, fileUniqueId: string): Promise<ExpenseDocument | null> {
    const row = this.db
      .prepare(`SELECT * FROM expense_documents WHERE chat_id = ? AND file_unique_id = ?`)
      .get(chatId, fileUniqueId) as DocRow | undefined;
    return row ? rowToDoc(row) : null;
  }

  // ── chat_archive (архив всех сообщений/медиа группы) ────────────────────────

  /** Вставка записи архива. Дедуп делает вызывающий (по message_id / file_unique_id). */
  insertArchive(record: ChatArchiveRecord): ChatArchiveRecord {
    this.db
      .prepare(
        `INSERT INTO chat_archive
         (id, chat_id, thread_id, message_id, from_user_id, kind, doc_date, supplier, total,
          currency, raw_text, file_id, file_unique_id, file_name, mime_type, items_json,
          confidence, needs_review, created_at, ocr_status, expense_id, is_edited, revision, caption)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.id,
        record.chatId,
        record.threadId ?? null,
        record.messageId ?? null,
        record.fromUserId ?? null,
        record.kind,
        record.docDate ?? null,
        record.supplier ?? null,
        record.total ?? null,
        record.currency ?? null,
        record.rawText ?? null,
        record.fileId ?? null,
        record.fileUniqueId ?? null,
        record.fileName ?? null,
        record.mimeType ?? null,
        record.itemsJson ?? null,
        record.confidence ?? 0,
        record.needsReview ? 1 : 0,
        record.createdAt,
        record.ocrStatus ?? null,
        record.expenseId ?? null,
        record.isEdited ? 1 : 0,
        record.revision ?? 1,
        record.caption ?? null,
      );
    return record;
  }

  findArchiveByMessageId(chatId: string, messageId: string): ChatArchiveRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM chat_archive WHERE chat_id = ? AND message_id = ?`)
      .get(chatId, messageId) as ArchiveRow | undefined;
    return row ? archiveRowToRecord(row) : null;
  }

  /**
   * Правка (edited_message/edited_channel_post): обновить raw_text и поднять
   * ревизию, не создавая дубликатов (PROMPT 02, ArchiveRevision).
   */
  updateArchiveRevision(
    chatId: string,
    messageId: string,
    rawText: string,
  ): ChatArchiveRecord | null {
    const existing = this.findArchiveByMessageId(chatId, messageId);
    if (!existing) return null;
    this.db
      .prepare(
        `UPDATE chat_archive SET raw_text = ?, is_edited = 1, revision = revision + 1
         WHERE chat_id = ? AND message_id = ?`,
      )
      .run(rawText, chatId, messageId);
    return this.findArchiveByMessageId(chatId, messageId);
  }

  /** G10: правка медиа (новая подпись/OCR) — ревизия, без дубликата. */
  updateArchiveMediaRevision(
    chatId: string,
    fileUniqueId: string,
    patch: { rawText?: string; caption?: string },
  ): ChatArchiveRecord | null {
    const existing = this.findArchiveByFileUniqueId(chatId, fileUniqueId);
    if (!existing) return null;
    const rawText = patch.rawText !== undefined ? patch.rawText : existing.rawText;
    const caption = patch.caption !== undefined ? patch.caption : existing.caption;
    this.db
      .prepare(
        `UPDATE chat_archive
         SET raw_text = ?, caption = ?, is_edited = 1, revision = revision + 1
         WHERE chat_id = ? AND file_unique_id = ?`,
      )
      .run(rawText ?? null, caption ?? null, chatId, fileUniqueId);
    return this.findArchiveByFileUniqueId(chatId, fileUniqueId);
  }

  // ── История групп (group_history / group_recent, H1–H5) ────────────────────

  /**
   * Сообщения архива чата с фильтрами. Порядок: новые первыми.
   * storageKey берётся из telegram_media (коррелированный подзапрос — без
   * дублей при повторной доставке одного file_unique_id).
   */
  listMessages(q: ArchiveListQuery): ChatArchiveRecord[] {
    const conds = ["ca.chat_id = ?"];
    const params: Array<string | number> = [q.chatId];
    if (q.threadId !== undefined) {
      conds.push("ca.thread_id = ?");
      params.push(q.threadId);
    }
    if (q.beforeMessageId !== undefined) {
      conds.push("ca.message_id IS NOT NULL");
      conds.push("CAST(ca.message_id AS INTEGER) < ?");
      params.push(Number(q.beforeMessageId) || 0);
    }
    if (q.kinds && q.kinds.length > 0) {
      conds.push(`ca.kind IN (${q.kinds.map(() => "?").join(", ")})`);
      params.push(...q.kinds);
    }
    if (q.fromDate) {
      conds.push("ca.created_at >= ?");
      params.push(q.fromDate);
    }
    if (q.toDate) {
      conds.push("ca.created_at <= ?");
      params.push(`${q.toDate}T23:59:59.999Z`);
    }
    const rows = this.db
      .prepare(
        `SELECT ca.*,
                (SELECT tm.storage_key FROM telegram_media tm
                  WHERE tm.chat_id = ca.chat_id AND tm.file_unique_id = ca.file_unique_id
                  ORDER BY tm.updated_at DESC LIMIT 1) AS storage_key
         FROM chat_archive ca
         WHERE ${conds.join(" AND ")}
         ORDER BY ca.created_at DESC, CAST(COALESCE(ca.message_id, '0') AS INTEGER) DESC
         LIMIT ?`,
      )
      .all(...params, q.limit) as ArchiveRow[];
    return rows.map(archiveRowToRecord);
  }

  /** COUNT(*) по архиву чата БЕЗ LIMIT — для group_report (не rows.length). */
  countMessages(q: {
    chatId: string;
    threadId?: string;
    fromDate?: string;
    toDate?: string;
    kinds?: string[];
  }): number {
    const conds = ["chat_id = ?"];
    const params: Array<string | number> = [q.chatId];
    if (q.threadId !== undefined) {
      conds.push("thread_id = ?");
      params.push(q.threadId);
    }
    if (q.kinds && q.kinds.length > 0) {
      conds.push(`kind IN (${q.kinds.map(() => "?").join(", ")})`);
      params.push(...q.kinds);
    }
    if (q.fromDate) {
      conds.push("created_at >= ?");
      params.push(q.fromDate);
    }
    if (q.toDate) {
      conds.push("created_at <= ?");
      params.push(`${q.toDate}T23:59:59.999Z`);
    }
    const row = this.db
      .prepare(`SELECT COUNT(*) AS c FROM chat_archive WHERE ${conds.join(" AND ")}`)
      .get(...params) as { c: number };
    return Number(row.c) || 0;
  }

  /** Недавние события по списку чатов (group_recent): created_at >= sinceIso. */
  listRecent(q: { chatIds: string[]; sinceIso: string; limit: number }): ChatArchiveRecord[] {
    if (q.chatIds.length === 0) return [];
    const placeholders = q.chatIds.map(() => "?").join(", ");
    const rows = this.db
      .prepare(
        `SELECT ca.*,
                (SELECT tm.storage_key FROM telegram_media tm
                  WHERE tm.chat_id = ca.chat_id AND tm.file_unique_id = ca.file_unique_id
                  ORDER BY tm.updated_at DESC LIMIT 1) AS storage_key
         FROM chat_archive ca
         WHERE ca.chat_id IN (${placeholders}) AND ca.created_at >= ?
         ORDER BY ca.created_at DESC
         LIMIT ?`,
      )
      .all(...q.chatIds, q.sinceIso, q.limit) as ArchiveRow[];
    return rows.map(archiveRowToRecord);
  }

  /**
   * U05: счётчики архива по чатам за период (без текста/ПДн).
   * messages = все записи, media = всё, кроме kind='text'.
   */
  summarizeArchiveSince(
    chatIds: string[],
    sinceIso: string,
  ): Array<{ chatId: string; messages: number; media: number }> {
    if (chatIds.length === 0) return [];
    const placeholders = chatIds.map(() => "?").join(", ");
    const rows = this.db
      .prepare(
        `SELECT chat_id,
                COUNT(*) AS messages,
                SUM(CASE WHEN kind = 'text' THEN 0 ELSE 1 END) AS media
         FROM chat_archive
         WHERE chat_id IN (${placeholders}) AND created_at >= ?
         GROUP BY chat_id`,
      )
      .all(...chatIds, sinceIso) as Array<{ chat_id: string; messages: number; media: number }>;
    return rows.map((r) => ({
      chatId: r.chat_id,
      messages: Number(r.messages) || 0,
      media: Number(r.media) || 0,
    }));
  }

  /** Топ чатов по последней активности (для group_recent без chatId, cap 10). */
  topRecentChats(chatIds: string[], limit: number): string[] {
    if (chatIds.length === 0) return [];
    const placeholders = chatIds.map(() => "?").join(", ");
    const rows = this.db
      .prepare(
        `SELECT chat_id, MAX(created_at) AS last_at
         FROM chat_archive
         WHERE chat_id IN (${placeholders})
         GROUP BY chat_id
         ORDER BY last_at DESC
         LIMIT ?`,
      )
      .all(...chatIds, limit) as Array<{ chat_id: string }>;
    return rows.map((r) => r.chat_id);
  }

  // ── telegram_media (PROMPT 05: постоянное хранение + статусы обработки) ────

  insertMedia(
    rec: Omit<TelegramMediaRecord, "id" | "createdAt" | "updatedAt"> &
      Partial<Pick<TelegramMediaRecord, "processingStatus" | "lastError">>,
  ): TelegramMediaRecord {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT OR IGNORE INTO telegram_media
         (chat_id, message_id, thread_id, file_unique_id, telegram_file_id, storage_key,
          mime_type, file_name, size_bytes, sha256, caption, processing_status, last_error,
          created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        rec.chatId,
        rec.messageId,
        rec.threadId ?? null,
        rec.fileUniqueId,
        rec.telegramFileId,
        rec.storageKey,
        rec.mimeType ?? null,
        rec.fileName ?? null,
        rec.sizeBytes ?? null,
        rec.sha256 ?? null,
        rec.caption ?? null,
        rec.processingStatus ?? "received",
        rec.lastError ?? null,
        now,
        now,
      );
    return this.findMediaByFileUniqueId(rec.chatId, rec.fileUniqueId)!;
  }

  findMediaByFileUniqueId(chatId: string, fileUniqueId: string): TelegramMediaRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM telegram_media WHERE chat_id = ? AND file_unique_id = ?`)
      .get(chatId, fileUniqueId) as MediaRow | undefined;
    return row ? mediaRowToRecord(row) : null;
  }

  /** P03: lookup by Telegram file_id (cleaning checks store it, not file_unique_id). */
  findMediaByFileId(chatId: string, telegramFileId: string): TelegramMediaRecord | null {
    const row = this.db
      .prepare(
        `SELECT * FROM telegram_media WHERE chat_id = ? AND telegram_file_id = ?
         ORDER BY updated_at DESC LIMIT 1`,
      )
      .get(chatId, telegramFileId) as MediaRow | undefined;
    return row ? mediaRowToRecord(row) : null;
  }

  /** G2: отправить сохранённый файл по storage_key (только своего чата). */
  findMediaByStorageKey(chatId: string, storageKey: string): TelegramMediaRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM telegram_media WHERE chat_id = ? AND storage_key = ?`)
      .get(chatId, storageKey) as MediaRow | undefined;
    return row ? mediaRowToRecord(row) : null;
  }

  /** P08: ссылки на файл в расходах (не удалять cleaning-блоб, если он ещё нужен). */
  countExpenseRefsByFileUniqueId(chatId: string, fileUniqueId: string): number {
    const row = this.db
      .prepare(
        `SELECT count(*) AS n FROM expense_documents WHERE chat_id = ? AND file_unique_id = ?`,
      )
      .get(chatId, fileUniqueId) as { n: number };
    return row.n;
  }

  /** P08: ссылки на файл в архиве чата. */
  countArchiveRefsByFileUniqueId(chatId: string, fileUniqueId: string): number {
    const row = this.db
      .prepare(
        `SELECT count(*) AS n FROM chat_archive WHERE chat_id = ? AND file_unique_id = ?`,
      )
      .get(chatId, fileUniqueId) as { n: number };
    return row.n;
  }

  /** P08: удалить media-строку по storage_key (файл удаляет caller). */
  deleteMediaByStorageKey(chatId: string, storageKey: string): number {
    const info = this.db
      .prepare(`DELETE FROM telegram_media WHERE chat_id = ? AND storage_key = ?`)
      .run(chatId, storageKey);
    return info.changes;
  }

  updateMediaStatus(id: number, status: MediaProcessingStatus, lastError?: string): void {
    this.db
      .prepare(
        `UPDATE telegram_media SET processing_status = ?, last_error = ?, updated_at = ? WHERE id = ?`,
      )
      .run(status, lastError ?? null, new Date().toISOString(), id);
  }

  /** PROMPT 07: 'processing'-записи старше порога — после crash вернуть в работу. */
  findStaleProcessing(staleBeforeMs: number, limit = 10): TelegramMediaRecord[] {
    const cutoff = new Date(Date.now() - staleBeforeMs).toISOString();
    const rows = this.db
      .prepare(
        `SELECT * FROM telegram_media
         WHERE processing_status IN ('processing', 'downloading')
           AND updated_at <= ?
         ORDER BY updated_at ASC LIMIT ?`,
      )
      .all(cutoff, limit) as MediaRow[];
    return rows.map(mediaRowToRecord);
  }

  findArchiveByFileUniqueId(chatId: string, fileUniqueId: string): ChatArchiveRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM chat_archive WHERE chat_id = ? AND file_unique_id = ?`)
      .get(chatId, fileUniqueId) as ArchiveRow | undefined;
    return row ? archiveRowToRecord(row) : null;
  }

  countArchive(chatId?: string): number {
    if (!chatId) {
      const row = this.db.prepare(`SELECT COUNT(*) AS n FROM chat_archive`).get() as { n: number };
      return row.n;
    }
    const row = this.db
      .prepare(`SELECT COUNT(*) AS n FROM chat_archive WHERE chat_id = ?`)
      .get(chatId) as { n: number };
    return row.n;
  }

  async getById(id: string): Promise<ExpenseDocument | null> {
    const row = this.db.prepare(`SELECT * FROM expense_documents WHERE id = ?`).get(id) as
      | DocRow
      | undefined;
    return row ? rowToDoc(row) : null;
  }

  /** document_fill: синхронное чтение полной строки по id (read-only). */
  getExpenseById(id: string): ExpenseDocument | null {
    const row = this.db.prepare(`SELECT * FROM expense_documents WHERE id = ?`).get(id) as
      | DocRow
      | undefined;
    return row ? rowToDoc(row) : null;
  }

  /**
   * document_fill: UPDATE только переданных полей + needs_review + updated_at.
   * Возвращает false, если строки нет. Только expense_documents (archive не трогаем).
   */
  fillExpenseDocument(
    id: string,
    fields: {
      supplier?: string | null;
      total?: number | null;
      docDate?: string;
      currency?: string;
      itemsJson?: string | null;
      rawText?: string;
      needsReview: number;
      updatedAt: string;
    },
  ): boolean {
    const exists = this.db.prepare(`SELECT id FROM expense_documents WHERE id = ?`).get(id);
    if (!exists) return false;

    const sets: string[] = [];
    const values: Array<string | number | null> = [];
    if (fields.supplier !== undefined) {
      sets.push("supplier = ?");
      values.push(fields.supplier);
    }
    if (fields.total !== undefined) {
      sets.push("total = ?");
      values.push(fields.total);
    }
    if (fields.docDate !== undefined) {
      sets.push("doc_date = ?");
      values.push(fields.docDate);
    }
    if (fields.currency !== undefined) {
      sets.push("currency = ?");
      values.push(fields.currency);
    }
    if (fields.itemsJson !== undefined) {
      sets.push("items_json = ?");
      values.push(fields.itemsJson);
    }
    if (fields.rawText !== undefined) {
      sets.push("raw_text = ?");
      values.push(fields.rawText);
    }
    sets.push("needs_review = ?");
    values.push(fields.needsReview);
    sets.push("updated_at = ?");
    values.push(fields.updatedAt);

    values.push(id);
    this.db.prepare(`UPDATE expense_documents SET ${sets.join(", ")} WHERE id = ?`).run(...values);
    return true;
  }

  /**
   * Полная история по умолчанию: fromDate/toDate фильтруют только если заданы.
   *
   * PROMPT 6 (finance totals truth): фильтры (chat/thread/date/supplier) — в
   * SQL, агрегаты SUM/COUNT считаются БЕЗ LIMIT (иначе «итого за период» ложно),
   * а список страницы — отдельным запросом с LIMIT. Суммы разложены по валютам
   * (totalsByCurrency) — USD и RUB никогда не смешиваются в одно число.
   */
  async query(q: ExpensesQuery): Promise<ExpensesQueryResult> {
    const chatId = q.chatId;
    if (!chatId) {
      return {
        ok: true,
        count: 0,
        totalCount: 0,
        totalSum: 0,
        currency: "RUB",
        totalsByCurrency: {},
        truncated: false,
        fullHistory: !q.fromDate && !q.toDate,
        documents: [],
      };
    }
    const fromDate = q.fromDate ?? null;
    const toDate = q.toDate ?? null;
    const threadId = q.threadId ?? null;
    const supplierNeedle = q.supplier?.trim() ? q.supplier.trim() : null;
    const limit = Math.min(Math.max(q.limit ?? 50, 1), 200);

    // Общий WHERE: supplier-фильтр в SQL (lower_utf8 → кириллица тоже).
    const where = `
      WHERE chat_id = ?
        AND (? IS NULL OR thread_id = ?)
        AND (? IS NULL OR doc_date >= ?)
        AND (? IS NULL OR doc_date <= ?)
        AND (? IS NULL OR instr(lower_utf8(COALESCE(supplier, '')), lower_utf8(?)) > 0)
    `;
    const whereParams = [
      chatId,
      threadId,
      threadId,
      fromDate,
      fromDate,
      toDate,
      toDate,
      supplierNeedle,
      supplierNeedle,
    ];

    // Totals БЕЗ LIMIT: SUM(total)/COUNT(*) по валютам.
    const totalsRows = this.db
      .prepare(
        `SELECT COALESCE(NULLIF(currency, ''), 'RUB') AS currency,
                SUM(total) AS s, COUNT(*) AS c
         FROM expense_documents
         ${where}
         GROUP BY COALESCE(NULLIF(currency, ''), 'RUB')`,
      )
      .all(...whereParams) as Array<{ currency: string; s: number | null; c: number }>;

    const totalsByCurrency: Record<string, number> = {};
    let totalCount = 0;
    for (const r of totalsRows) {
      totalsByCurrency[r.currency] = Number(r.s) || 0;
      totalCount += Number(r.c) || 0;
    }

    // Страница (тот же WHERE, отдельный LIMIT).
    const rows = this.db
      .prepare(
        `SELECT * FROM expense_documents
         ${where}
         ORDER BY doc_date DESC, created_at DESC
         LIMIT ?`,
      )
      .all(...whereParams, limit) as DocRow[];

    const docs = rows.map(rowToDoc);

    // Legacy totalSum/currency: только при одной валюте; иначе 0 + mixed-флаг.
    const currencyKeys = Object.keys(totalsByCurrency);
    const single = currencyKeys.length === 1;
    const currency = single ? currencyKeys[0] : "RUB";
    const totalSum = single ? (totalsByCurrency[currencyKeys[0]] ?? 0) : 0;
    const note = single ? undefined : "mixed currencies";

    return {
      ok: true,
      count: docs.length,
      totalCount,
      totalSum,
      currency,
      totalsByCurrency,
      truncated: totalCount > docs.length,
      fullHistory: !q.fromDate && !q.toDate,
      documents: docs.map((d) => {
        let items: Array<{ name: string; qty?: number; sum?: number }> | undefined;
        if (d.itemsJson) {
          try {
            const parsed = JSON.parse(d.itemsJson);
            if (Array.isArray(parsed)) items = parsed;
          } catch {
            items = undefined;
          }
        }
        return {
          id: d.id,
          docDate: d.docDate,
          supplier: d.supplier,
          total: d.total,
          currency: d.currency,
          needsReview: d.needsReview,
          fileName: d.fileName,
          items,
        };
      }),
      note,
    };
  }

  /**
   * D5: read-only список полных строк расходов для report-data (без агрегации,
   * без изменения поведения query/expenses_sum). Отдаёт rawText/itemsJson/
   * messageId/confidence/kind, которых нет в сводке query().
   */
  /**
   * backfill: кандидаты на перепарс — needs_review=1 ИЛИ total IS NULL,
   * с непустым raw_text (старые записи без OCR-текста пропускаются).
   */
  listBackfillCandidates(limit: number): ExpenseDocument[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM expense_documents
         WHERE (needs_review = 1 OR total IS NULL)
           AND raw_text IS NOT NULL AND trim(raw_text) != ''
         ORDER BY created_at ASC
         LIMIT ?`,
      )
      .all(Math.min(Math.max(limit, 1), 200)) as DocRow[];
    return rows.map(rowToDoc);
  }

  /**
   * reparse-expenses: кандидаты на переразбор. onlyProblematic (default true) —
   * только «проблемные» (needs_review / total null/<=0 / supplier пуст / date
   * пуст); false — все записи (rawText проверяется отдельно, чтобы skip по
   * no_raw_text был честным). chatId — опциональный фильтр.
   */
  listReparseCandidates(opts: {
    onlyProblematic: boolean;
    chatId?: string;
    limit: number;
  }): ExpenseDocument[] {
    const conds: string[] = [];
    const params: Array<string | number> = [];
    if (opts.chatId) {
      conds.push("chat_id = ?");
      params.push(opts.chatId);
    }
    if (opts.onlyProblematic) {
      conds.push(
        "(needs_review = 1 OR total IS NULL OR total <= 0 OR supplier IS NULL OR supplier = '' OR doc_date IS NULL)",
      );
    }
    const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
    const limit = Math.min(Math.max(opts.limit, 1), 10000);
    const rows = this.db
      .prepare(`SELECT * FROM expense_documents ${where} ORDER BY created_at DESC LIMIT ?`)
      .all(...params, limit) as DocRow[];
    return rows.map(rowToDoc);
  }

  listExpenseRowsForReport(q: {
    chatId: string;
    threadId?: string;
    fromDate?: string;
    toDate?: string;
    limit: number;
  }): ExpenseDocument[] {
    const threadId = q.threadId ?? null;
    const fromDate = q.fromDate ?? null;
    const toDate = q.toDate ?? null;
    const rows = this.db
      .prepare(
        `SELECT * FROM expense_documents
         WHERE chat_id = ?
           AND (? IS NULL OR thread_id = ?)
           AND (? IS NULL OR doc_date >= ?)
           AND (? IS NULL OR doc_date <= ?)
         ORDER BY doc_date DESC, created_at DESC
         LIMIT ?`,
      )
      .all(q.chatId, threadId, threadId, fromDate, fromDate, toDate, toDate, q.limit) as DocRow[];
    return rows.map(rowToDoc);
  }
}
