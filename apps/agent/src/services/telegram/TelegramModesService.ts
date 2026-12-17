/**
 * Stage 8 Telegram modes: Business connections, Guest replies, Communities and
 * managed/white-label tenant contracts. All storage is local SQLite; no
 * tokens are ever stored in plaintext.
 */
import path from "node:path";
import type Database from "better-sqlite3";
import { createHash, randomUUID } from "node:crypto";
import { getConfigDir } from "@griha/config";
import { openSqlite, runMigrations } from "../../runtime/storage/sqlite.js";
import { getTokenVault, type TokenVault } from "../connectors/index.js";

export const BUSINESS_DB_FILE = "telegram-business.sqlite";
export const GUEST_DB_FILE = "telegram-guest.sqlite";
export const COMMUNITIES_DB_FILE = "telegram-communities.sqlite";
export const MANAGED_BOTS_DB_FILE = "telegram-managed.sqlite";

export interface BusinessConnectionInput {
  businessConnectionId: string;
  userId: string;
  canReply: boolean;
  canReadMessages: boolean;
  enabled?: boolean;
}

export interface BusinessConnection {
  businessConnectionId: string;
  userId: string;
  canReply: boolean;
  canReadMessages: boolean;
  enabled: boolean;
  lastMessageAt?: string;
  updatedAt: string;
}

const BUSINESS_MIGRATIONS = [
  {
    id: "001_business",
    up(db: Database.Database) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS business_connections (
          business_connection_id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          can_reply INTEGER NOT NULL DEFAULT 0,
          can_read_messages INTEGER NOT NULL DEFAULT 0,
          enabled INTEGER NOT NULL DEFAULT 1,
          last_message_at TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_business_connections_user
          ON business_connections(user_id);
      `);
    },
  },
];

interface BusinessRow {
  business_connection_id: string;
  user_id: string;
  can_reply: number;
  can_read_messages: number;
  enabled: number;
  last_message_at: string | null;
  updated_at: string;
}

function rowToBusiness(row: BusinessRow): BusinessConnection {
  return {
    businessConnectionId: row.business_connection_id,
    userId: row.user_id,
    canReply: row.can_reply !== 0,
    canReadMessages: row.can_read_messages !== 0,
    enabled: row.enabled !== 0,
    ...(row.last_message_at ? { lastMessageAt: row.last_message_at } : {}),
    updatedAt: row.updated_at,
  };
}

export class BusinessModeService {
  private readonly db: Database.Database;

  constructor(
    dbPath: string = process.env.GRISH_AI_BUSINESS_DB || path.join(getConfigDir(), BUSINESS_DB_FILE),
    private readonly now: () => Date = () => new Date(),
  ) {
    this.db = openSqlite(dbPath);
    runMigrations(this.db, BUSINESS_MIGRATIONS, () => this.now().toISOString());
  }

  close(): void {
    this.db.close();
  }

  handleConnection(input: BusinessConnectionInput): BusinessConnection {
    const ts = this.now().toISOString();
    this.db
      .prepare(
        `INSERT INTO business_connections
         (business_connection_id, user_id, can_reply, can_read_messages, enabled, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(business_connection_id) DO UPDATE SET
           user_id = excluded.user_id,
           can_reply = excluded.can_reply,
           can_read_messages = excluded.can_read_messages,
           enabled = excluded.enabled,
           updated_at = excluded.updated_at`,
      )
      .run(
        input.businessConnectionId,
        input.userId,
        input.canReply ? 1 : 0,
        input.canReadMessages ? 1 : 0,
        input.enabled === false ? 0 : 1,
        ts,
        ts,
      );
    return this.getConnection(input.businessConnectionId)!;
  }

  getConnection(id: string): BusinessConnection | undefined {
    const row = this.db
      .prepare(`SELECT * FROM business_connections WHERE business_connection_id = ?`)
      .get(id) as BusinessRow | undefined;
    return row ? rowToBusiness(row) : undefined;
  }

  listConnections(userId: string): BusinessConnection[] {
    const rows = this.db
      .prepare(`SELECT * FROM business_connections WHERE user_id = ? ORDER BY updated_at DESC`)
      .all(userId) as BusinessRow[];
    return rows.map(rowToBusiness);
  }

  observeMessage(id: string, at: Date = this.now()): BusinessConnection | undefined {
    const info = this.db
      .prepare(`UPDATE business_connections SET last_message_at = ?, updated_at = ? WHERE business_connection_id = ?`)
      .run(at.toISOString(), at.toISOString(), id);
    return info.changes > 0 ? this.getConnection(id) : undefined;
  }

  /** Telegram Business 24h reply window; also requires can_reply. */
  canReply(id: string, at: Date = this.now()): { allowed: boolean; reason?: string } {
    const conn = this.getConnection(id);
    if (!conn) return { allowed: false, reason: "unknown_connection" };
    if (!conn.enabled) return { allowed: false, reason: "disabled" };
    if (!conn.canReply) return { allowed: false, reason: "can_reply_false" };
    if (conn.lastMessageAt) {
      const elapsed = at.getTime() - new Date(conn.lastMessageAt).getTime();
      if (elapsed > 24 * 3_600_000) return { allowed: false, reason: "window_expired" };
    }
    return { allowed: true };
  }
}

export interface GuestMessageInput {
  userId: string;
  chatId: string;
  text: string;
}

export interface GuestMessageResult {
  allowed: boolean;
  reason?: string;
  reply?: string;
}

const GUEST_MIGRATIONS = [
  {
    id: "001_guest",
    up(db: Database.Database) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS guest_events (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          chat_id TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_guest_events_user_chat
          ON guest_events(user_id, chat_id, created_at);
      `);
    },
  },
];

export class GuestModeService {
  private readonly db: Database.Database;

  constructor(
    dbPath: string = process.env.GRISH_AI_GUEST_DB || path.join(getConfigDir(), GUEST_DB_FILE),
    private readonly now: () => Date = () => new Date(),
    private readonly maxPerMinute = 5,
  ) {
    this.db = openSqlite(dbPath);
    runMigrations(this.db, GUEST_MIGRATIONS, () => this.now().toISOString());
  }

  close(): void {
    this.db.close();
  }

  /**
   * Guest mode never reads or writes chat history. Only rate-limit metadata
   * (user/chat/timestamp) is stored; the message text is passed to the
   * answerer only and never persisted.
   */
  async handleMessage(
    input: GuestMessageInput,
    answer?: (input: GuestMessageInput) => Promise<string>,
  ): Promise<GuestMessageResult> {
    const now = this.now();
    const since = new Date(now.getTime() - 60_000).toISOString();
    const countRow = this.db
      .prepare(
        `SELECT COUNT(*) AS n FROM guest_events
         WHERE user_id = ? AND chat_id = ? AND created_at >= ?`,
      )
      .get(input.userId, input.chatId, since) as { n: number };
    if (Number(countRow.n) >= this.maxPerMinute) {
      return { allowed: false, reason: "rate_limited" };
    }
    this.db
      .prepare(`INSERT INTO guest_events (id, user_id, chat_id, created_at) VALUES (?, ?, ?, ?)`)
      .run(randomUUID(), input.userId, input.chatId, now.toISOString());
    const reply = answer ? await answer(input) : "Задайте вопрос — я отвечу в рамках гостевого режима.";
    return { allowed: true, reply };
  }
}

export interface CommunityChatInput {
  communityId: string;
  chatId: string;
  title?: string;
  addedBy?: string;
}

export interface CommunityChat {
  communityId: string;
  chatId: string;
  title?: string;
  addedBy?: string;
  addedAt: string;
  removedAt?: string;
}

const COMMUNITY_MIGRATIONS = [
  {
    id: "001_communities",
    up(db: Database.Database) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS community_chats (
          community_id TEXT NOT NULL,
          chat_id TEXT NOT NULL,
          title TEXT,
          added_by TEXT,
          added_at TEXT NOT NULL,
          removed_at TEXT,
          PRIMARY KEY (community_id, chat_id)
        );
        CREATE INDEX IF NOT EXISTS idx_community_chats_chat
          ON community_chats(chat_id);
      `);
    },
  },
];

interface CommunityRow {
  community_id: string;
  chat_id: string;
  title: string | null;
  added_by: string | null;
  added_at: string;
  removed_at: string | null;
}

function rowToCommunity(row: CommunityRow): CommunityChat {
  return {
    communityId: row.community_id,
    chatId: row.chat_id,
    ...(row.title ? { title: row.title } : {}),
    ...(row.added_by ? { addedBy: row.added_by } : {}),
    addedAt: row.added_at,
    ...(row.removed_at ? { removedAt: row.removed_at } : {}),
  };
}

export class CommunitiesService {
  private readonly db: Database.Database;

  constructor(
    dbPath: string = process.env.GRISH_AI_COMMUNITIES_DB || path.join(getConfigDir(), COMMUNITIES_DB_FILE),
    private readonly now: () => Date = () => new Date(),
  ) {
    this.db = openSqlite(dbPath);
    runMigrations(this.db, COMMUNITY_MIGRATIONS, () => this.now().toISOString());
  }

  close(): void {
    this.db.close();
  }

  handleChatAdded(input: CommunityChatInput): CommunityChat {
    const ts = this.now().toISOString();
    this.db
      .prepare(
        `INSERT INTO community_chats (community_id, chat_id, title, added_by, added_at, removed_at)
         VALUES (?, ?, ?, ?, ?, NULL)
         ON CONFLICT(community_id, chat_id) DO UPDATE SET
           title = excluded.title,
           added_by = excluded.added_by,
           added_at = excluded.added_at,
           removed_at = NULL`,
      )
      .run(input.communityId, input.chatId, input.title ?? null, input.addedBy ?? null, ts);
    return this.get(input.communityId, input.chatId)!;
  }

  handleChatRemoved(communityId: string, chatId: string): boolean {
    const info = this.db
      .prepare(`UPDATE community_chats SET removed_at = ? WHERE community_id = ? AND chat_id = ? AND removed_at IS NULL`)
      .run(this.now().toISOString(), communityId, chatId);
    return info.changes > 0;
  }

  get(communityId: string, chatId: string): CommunityChat | undefined {
    const row = this.db
      .prepare(`SELECT * FROM community_chats WHERE community_id = ? AND chat_id = ?`)
      .get(communityId, chatId) as CommunityRow | undefined;
    return row ? rowToCommunity(row) : undefined;
  }

  listChats(communityId: string): CommunityChat[] {
    const rows = this.db
      .prepare(`SELECT * FROM community_chats WHERE community_id = ? AND removed_at IS NULL ORDER BY added_at ASC`)
      .all(communityId) as CommunityRow[];
    return rows.map(rowToCommunity);
  }

  findCommunityForChat(chatId: string): string | undefined {
    const row = this.db
      .prepare(`SELECT community_id FROM community_chats WHERE chat_id = ? AND removed_at IS NULL LIMIT 1`)
      .get(chatId) as { community_id: string } | undefined;
    return row?.community_id;
  }
}

export interface ManagedBotTenantInput {
  tenantId: string;
  token: string;
  displayName: string;
  branding?: Record<string, unknown>;
  enabled?: boolean;
}

export interface ManagedBotTenant {
  tenantId: string;
  displayName: string;
  branding: Record<string, unknown>;
  enabled: boolean;
  updatedAt: string;
}

const MANAGED_MIGRATIONS = [
  {
    id: "001_managed_bots",
    up(db: Database.Database) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS managed_bots (
          tenant_id TEXT PRIMARY KEY,
          token_hash TEXT NOT NULL UNIQUE,
          display_name TEXT NOT NULL,
          branding_json TEXT NOT NULL DEFAULT '{}',
          enabled INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `);
    },
  },
  {
    id: "002_managed_token_ciphertext",
    up(db: Database.Database) {
      const columns = db.prepare("PRAGMA table_info(managed_bots)").all() as Array<{ name: string }>;
      if (!columns.some((column) => column.name === "token_ciphertext")) {
        db.exec("ALTER TABLE managed_bots ADD COLUMN token_ciphertext TEXT");
      }
    },
  },
];

interface ManagedRow {
  tenant_id: string;
  display_name: string;
  branding_json: string;
  enabled: number;
  updated_at: string;
  token_ciphertext?: string | null;
}

function rowToManaged(row: ManagedRow): ManagedBotTenant {
  return {
    tenantId: row.tenant_id,
    displayName: row.display_name,
    branding: JSON.parse(row.branding_json) as Record<string, unknown>,
    enabled: row.enabled !== 0,
    updatedAt: row.updated_at,
  };
}

export class ManagedBotService {
  private readonly db: Database.Database;

  constructor(
    dbPath: string = process.env.GRISH_AI_MANAGED_BOTS_DB || path.join(getConfigDir(), MANAGED_BOTS_DB_FILE),
    private readonly now: () => Date = () => new Date(),
    private readonly vault?: TokenVault,
  ) {
    this.db = openSqlite(dbPath);
    runMigrations(this.db, MANAGED_MIGRATIONS, () => this.now().toISOString());
  }

  close(): void {
    this.db.close();
  }

  register(input: ManagedBotTenantInput): ManagedBotTenant {
    const ts = this.now().toISOString();
    const hash = createHash("sha256").update(input.token).digest("hex");
    const ciphertext = this.vault ? JSON.stringify(this.vault.encrypt(input.token)) : null;
    this.db
      .prepare(
        `INSERT INTO managed_bots (tenant_id, token_hash, display_name, branding_json, enabled, created_at, updated_at, token_ciphertext)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(tenant_id) DO UPDATE SET
           token_hash = excluded.token_hash,
           display_name = excluded.display_name,
           branding_json = excluded.branding_json,
           enabled = excluded.enabled,
           updated_at = excluded.updated_at,
           token_ciphertext = excluded.token_ciphertext`,
      )
      .run(
        input.tenantId,
        hash,
        input.displayName,
        JSON.stringify(input.branding ?? {}),
        input.enabled === false ? 0 : 1,
        ts,
        ts,
        ciphertext,
      );
    return this.get(input.tenantId)!;
  }

  getToken(tenantId: string): string | undefined {
    if (!this.vault) return undefined;
    const row = this.db
      .prepare(`SELECT token_ciphertext FROM managed_bots WHERE tenant_id = ? AND enabled = 1`)
      .get(tenantId) as { token_ciphertext?: string | null } | undefined;
    if (!row?.token_ciphertext) return undefined;
    try {
      return this.vault.decrypt(JSON.parse(row.token_ciphertext) as Parameters<TokenVault["decrypt"]>[0]);
    } catch {
      return undefined;
    }
  }

  get(tenantId: string): ManagedBotTenant | undefined {
    const row = this.db.prepare(`SELECT * FROM managed_bots WHERE tenant_id = ?`).get(tenantId) as
      | ManagedRow
      | undefined;
    return row ? rowToManaged(row) : undefined;
  }

  resolveByToken(token: string): ManagedBotTenant | undefined {
    const hash = createHash("sha256").update(token).digest("hex");
    const row = this.db
      .prepare(`SELECT * FROM managed_bots WHERE token_hash = ? AND enabled = 1`)
      .get(hash) as ManagedRow | undefined;
    return row ? rowToManaged(row) : undefined;
  }

  list(): ManagedBotTenant[] {
    const rows = this.db.prepare(`SELECT * FROM managed_bots ORDER BY tenant_id`).all() as ManagedRow[];
    return rows.map(rowToManaged);
  }

  disable(tenantId: string): boolean {
    const info = this.db
      .prepare(`UPDATE managed_bots SET enabled = 0, updated_at = ? WHERE tenant_id = ?`)
      .run(this.now().toISOString(), tenantId);
    return info.changes > 0;
  }

  listEnabled(): ManagedBotTenant[] {
    const rows = this.db
      .prepare(`SELECT * FROM managed_bots WHERE enabled = 1 ORDER BY tenant_id`)
      .all() as ManagedRow[];
    return rows.map(rowToManaged);
  }
}

let businessSingleton: BusinessModeService | null = null;
let guestSingleton: GuestModeService | null = null;
let communitiesSingleton: CommunitiesService | null = null;
let managedSingleton: ManagedBotService | null = null;

export function getBusinessModeService(): BusinessModeService {
  if (!businessSingleton) businessSingleton = new BusinessModeService();
  return businessSingleton;
}

export function getGuestModeService(): GuestModeService {
  if (!guestSingleton) guestSingleton = new GuestModeService();
  return guestSingleton;
}

export function getCommunitiesService(): CommunitiesService {
  if (!communitiesSingleton) communitiesSingleton = new CommunitiesService();
  return communitiesSingleton;
}

export function getManagedBotService(): ManagedBotService {
  if (!managedSingleton) {
    managedSingleton = new ManagedBotService(undefined, undefined, getTokenVault());
  }
  return managedSingleton;
}
