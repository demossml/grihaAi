/**
 * Telegram V2 chat registry — single source of truth for chat lifecycle,
 * visibility mode, capabilities, members, pairing codes and migration state.
 *
 * Stored in ~/.grish-ai/telegram.sqlite (override: GRISH_AI_TELEGRAM_DB).
 * Legacy chat-setup.json / chat-policy.sqlite / rules.sqlite remain untouched
 * and can be imported with migrateLegacyTelegramData().
 */
import Database from "better-sqlite3";
import { createHash, randomBytes } from "node:crypto";
import path from "node:path";
import { getConfigDir } from "@griha/config";
import { emit } from "@griha/observability";
import type {
  TelegramChatCapabilities,
  TelegramChatMember,
  TelegramChatRecord,
  TelegramChatStatus,
  TelegramMemberRole,
  TelegramVisibilityMode,
} from "@griha/shared-types";
import { jsonColumn, openSqlite, runMigrations, toJson } from "../../runtime/storage/sqlite.js";

export const TELEGRAM_DB_FILE = "telegram.sqlite";

export function getTelegramDbPath(): string {
  return process.env.GRISH_AI_TELEGRAM_DB || path.join(getConfigDir(), TELEGRAM_DB_FILE);
}

export function ensureTelegramSchema(db: Database.Database): string[] {
  return runMigrations(db, MIGRATIONS);
}

const MIGRATIONS = [
  {
    id: "001_telegram_core",
    up(db: Database.Database) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS chats (
          chat_id TEXT PRIMARY KEY,
          chat_type TEXT NOT NULL DEFAULT 'group',
          chat_title TEXT,
          username TEXT,
          workspace_id TEXT,
          status TEXT NOT NULL CHECK(status IN ('pending','active','archived','disabled')),
          visibility_mode TEXT NOT NULL DEFAULT 'mentions_only'
            CHECK(visibility_mode IN ('mentions_only','shared_group','archive_only')),
          scenario TEXT,
          preset_id TEXT,
          added_by_user_id TEXT NOT NULL DEFAULT '',
          custom_requested_by TEXT,
          waiting_custom INTEGER NOT NULL DEFAULT 0,
          pending_rules_json TEXT,
          capabilities_json TEXT,
          migrated_from TEXT,
          migrated_to TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          activated_at TEXT,
          deactivated_at TEXT,
          completed_at TEXT,
          last_seen_at TEXT
        );

        CREATE INDEX IF NOT EXISTS idx_chats_status ON chats(status);
        CREATE INDEX IF NOT EXISTS idx_chats_workspace ON chats(workspace_id);

        CREATE TABLE IF NOT EXISTS chat_members (
          chat_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          role TEXT NOT NULL DEFAULT 'member',
          status TEXT NOT NULL DEFAULT 'active',
          source TEXT,
          joined_at TEXT,
          last_seen_at TEXT,
          PRIMARY KEY(chat_id, user_id)
        );

        CREATE TABLE IF NOT EXISTS chat_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          chat_id TEXT,
          kind TEXT NOT NULL,
          update_id TEXT,
          actor_id TEXT,
          payload_json TEXT,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_chat_events_chat ON chat_events(chat_id, id);

        CREATE TABLE IF NOT EXISTS chat_migrations (
          migration_id TEXT PRIMARY KEY,
          from_chat_id TEXT NOT NULL,
          to_chat_id TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'done',
          details_json TEXT,
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS pairing_codes (
          code_hash TEXT PRIMARY KEY,
          target_type TEXT NOT NULL,
          target_id TEXT,
          workspace_id TEXT,
          scopes_json TEXT,
          created_by TEXT,
          expires_at TEXT NOT NULL,
          used_at TEXT,
          created_at TEXT NOT NULL
        );
      `);
    },
  },
  {
    id: "002_policy_and_rules_tables",
    up(db: Database.Database) {
      // Mirrors ChatPolicyStore schema so V2 can use telegram.sqlite as the
      // single DB (ChatPolicyStore itself may also operate on this file).
      db.exec(`
        CREATE TABLE IF NOT EXISTS chat_policy (
          chat_id TEXT PRIMARY KEY,
          version INTEGER NOT NULL DEFAULT 1,
          source TEXT NOT NULL,
          created_by TEXT NOT NULL,
          policy_json TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS chat_policy_history (
          id INTEGER PRIMARY KEY,
          chat_id TEXT NOT NULL,
          version INTEGER NOT NULL,
          source TEXT NOT NULL,
          created_by TEXT NOT NULL,
          policy_json TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_policy_history_chat
          ON chat_policy_history(chat_id, version);

        CREATE TABLE IF NOT EXISTS user_rules (
          id            TEXT PRIMARY KEY,
          scope         TEXT NOT NULL,
          chat_id       TEXT,
          owner_user_id TEXT,
          text          TEXT NOT NULL,
          kind          TEXT NOT NULL DEFAULT 'soft',
          rule_class    TEXT,
          rule_key      TEXT,
          rule_value    TEXT,
          source        TEXT,
          created_by    TEXT,
          priority      INTEGER NOT NULL DEFAULT 100,
          enabled       INTEGER NOT NULL DEFAULT 1,
          created_at    TEXT NOT NULL,
          updated_at    TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_user_rules_scope_chat ON user_rules(scope, chat_id);
        CREATE INDEX IF NOT EXISTS idx_user_rules_enabled ON user_rules(enabled);
      `);
    },
  },
] as const;

interface ChatRow {
  chat_id: string;
  chat_type: string;
  chat_title: string | null;
  username: string | null;
  workspace_id: string | null;
  status: string;
  visibility_mode: string;
  scenario: string | null;
  preset_id: string | null;
  added_by_user_id: string;
  custom_requested_by: string | null;
  waiting_custom: number;
  pending_rules_json: string | null;
  capabilities_json: string | null;
  migrated_from: string | null;
  migrated_to: string | null;
  created_at: string;
  updated_at: string;
  activated_at: string | null;
  deactivated_at: string | null;
  completed_at: string | null;
  last_seen_at: string | null;
}

interface MemberRow {
  chat_id: string;
  user_id: string;
  role: string;
  status: string;
  source: string | null;
  joined_at: string | null;
  last_seen_at: string | null;
}

export interface EnsureChatInput {
  chatId: string;
  chatTitle?: string;
  chatType?: string;
  addedByUserId?: string;
  username?: string;
  workspaceId?: string;
  visibilityMode?: TelegramVisibilityMode;
}

export interface PairingResult {
  code: string;
  expiresAt: string;
}

export interface PairingClaim {
  targetType: string;
  targetId?: string;
  workspaceId?: string;
  scopes: string[];
}

export interface PairingTarget {
  targetType: "user" | "chat" | "workspace";
  targetId?: string;
  workspaceId?: string;
  scopes: string[];
  createdBy?: string;
  ttlMs?: number;
}

function rowToRecord(row: ChatRow): TelegramChatRecord {
  return {
    chatId: row.chat_id,
    chatType: row.chat_type,
    chatTitle: row.chat_title ?? undefined,
    username: row.username ?? undefined,
    workspaceId: row.workspace_id ?? undefined,
    status: (row.status as TelegramChatStatus) ?? "pending",
    visibilityMode: (row.visibility_mode as TelegramVisibilityMode) ?? "mentions_only",
    scenario: row.scenario ?? undefined,
    presetId: row.preset_id ?? undefined,
    addedByUserId: row.added_by_user_id,
    customRequestedBy: row.custom_requested_by ?? undefined,
    waitingCustom: row.waiting_custom === 1,
    pendingRules: jsonColumn(row.pending_rules_json, undefined),
    capabilities: jsonColumn(row.capabilities_json, undefined),
    migratedFrom: row.migrated_from ?? undefined,
    migratedTo: row.migrated_to ?? undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    activatedAt: row.activated_at ?? undefined,
    deactivatedAt: row.deactivated_at ?? undefined,
    completedAt: row.completed_at ?? undefined,
    lastSeenAt: row.last_seen_at ?? undefined,
  };
}

function rowToMember(row: MemberRow): TelegramChatMember {
  return {
    chatId: row.chat_id,
    userId: row.user_id,
    role: row.role as TelegramMemberRole,
    status: row.status,
    source: row.source ?? undefined,
    joinedAt: row.joined_at ?? undefined,
    lastSeenAt: row.last_seen_at ?? undefined,
  };
}

function normalizeStatus(status: string | undefined): TelegramChatStatus {
  if (status === "completed" || status === "skipped" || status === "active") return "active";
  if (status === "archived") return "archived";
  if (status === "disabled") return "disabled";
  return "pending";
}

function hashPairingCode(code: string): string {
  return createHash("sha256").update(code).digest("hex");
}

export class ChatRegistryService {
  private readonly db: Database.Database;
  private cache = new Map<string, TelegramChatRecord>();
  private dataVersion: number | null = null;
  private readonly lastSeenThrottle = new Map<string, number>();
  static readonly LAST_SEEN_THROTTLE_MS = 60_000;

  constructor(dbPath: string = getTelegramDbPath()) {
    this.db = openSqlite(dbPath);
    ensureTelegramSchema(this.db);
    this.reload();
  }

  close(): void {
    this.db.close();
  }

  reload(): void {
    const rows = this.db.prepare("SELECT * FROM chats ORDER BY created_at ASC").all() as ChatRow[];
    this.cache = new Map(rows.map((row) => [row.chat_id, rowToRecord(row)]));
    this.dataVersion = this.currentDataVersion();
  }

  private currentDataVersion(): number {
    const row = this.db.prepare("PRAGMA data_version").get() as
      | { data_version?: number }
      | undefined;
    return Number(row?.data_version ?? 0);
  }

  /**
   * Mini App API updates visibility/status/preset through another SQLite
   * connection. Refresh the in-memory chat cache when that connection commits.
   */
  private refreshIfExternalChanged(): void {
    const version = this.currentDataVersion();
    if (this.dataVersion === null) {
      this.dataVersion = version;
      return;
    }
    if (version !== this.dataVersion) this.reload();
  }

  list(): TelegramChatRecord[] {
    this.reload();
    return [...this.cache.values()].map((r) => ({ ...r }));
  }

  async listAsync(): Promise<TelegramChatRecord[]> {
    return this.list();
  }

  get(chatId: string): TelegramChatRecord | null {
    this.refreshIfExternalChanged();
    if (!this.cache.has(chatId)) this.reload();
    const rec = this.cache.get(chatId);
    return rec ? { ...rec } : null;
  }

  async getAsync(chatId: string): Promise<TelegramChatRecord | null> {
    return this.get(chatId);
  }

  isConfiguredSync(chatId: string): boolean {
    const rec = this.get(chatId);
    return rec?.status === "active";
  }

  getScenarioSync(chatId: string): string | undefined {
    return this.get(chatId)?.scenario;
  }

  getChatTitleSync(chatId: string): string | undefined {
    const title = this.get(chatId)?.chatTitle?.trim();
    return title && title.length > 0 ? title : undefined;
  }

  private writeRecord(record: TelegramChatRecord): void {
    this.db
      .prepare(
        `INSERT INTO chats (
          chat_id, chat_type, chat_title, username, workspace_id, status, visibility_mode,
          scenario, preset_id, added_by_user_id, custom_requested_by, waiting_custom,
          pending_rules_json, capabilities_json, migrated_from, migrated_to,
          created_at, updated_at, activated_at, deactivated_at, completed_at, last_seen_at
        ) VALUES (
          @chat_id, @chat_type, @chat_title, @username, @workspace_id, @status, @visibility_mode,
          @scenario, @preset_id, @added_by_user_id, @custom_requested_by, @waiting_custom,
          @pending_rules_json, @capabilities_json, @migrated_from, @migrated_to,
          @created_at, @updated_at, @activated_at, @deactivated_at, @completed_at, @last_seen_at
        )
        ON CONFLICT(chat_id) DO UPDATE SET
          chat_type = excluded.chat_type,
          chat_title = excluded.chat_title,
          username = excluded.username,
          workspace_id = excluded.workspace_id,
          status = excluded.status,
          visibility_mode = excluded.visibility_mode,
          scenario = excluded.scenario,
          preset_id = excluded.preset_id,
          added_by_user_id = excluded.added_by_user_id,
          custom_requested_by = excluded.custom_requested_by,
          waiting_custom = excluded.waiting_custom,
          pending_rules_json = excluded.pending_rules_json,
          capabilities_json = excluded.capabilities_json,
          migrated_from = excluded.migrated_from,
          migrated_to = excluded.migrated_to,
          updated_at = excluded.updated_at,
          activated_at = excluded.activated_at,
          deactivated_at = excluded.deactivated_at,
          completed_at = excluded.completed_at,
          last_seen_at = excluded.last_seen_at`,
      )
      .run({
        chat_id: record.chatId,
        chat_type: record.chatType,
        chat_title: record.chatTitle ?? null,
        username: record.username ?? null,
        workspace_id: record.workspaceId ?? null,
        status: record.status,
        visibility_mode: record.visibilityMode,
        scenario: record.scenario ?? null,
        preset_id: record.presetId ?? null,
        added_by_user_id: record.addedByUserId,
        custom_requested_by: record.customRequestedBy ?? null,
        waiting_custom: record.waitingCustom ? 1 : 0,
        pending_rules_json: record.pendingRules ? toJson(record.pendingRules) : null,
        capabilities_json: record.capabilities ? toJson(record.capabilities) : null,
        migrated_from: record.migratedFrom ?? null,
        migrated_to: record.migratedTo ?? null,
        created_at: record.createdAt,
        updated_at: record.updatedAt,
        activated_at: record.activatedAt ?? null,
        deactivated_at: record.deactivatedAt ?? null,
        completed_at: record.completedAt ?? null,
        last_seen_at: record.lastSeenAt ?? null,
      });
    this.cache.set(record.chatId, { ...record });
  }

  /**
   * Idempotent creation/refresh for an inbound message from a chat. Unknown
   * groups become `pending`; existing records only refresh title/type/username.
   */
  ensureFromInbound(input: EnsureChatInput): { record: TelegramChatRecord; created: boolean } {
    const existing = this.get(input.chatId);
    const now = new Date().toISOString();
    if (existing) {
      const next: TelegramChatRecord = {
        ...existing,
        chatTitle: input.chatTitle ?? existing.chatTitle,
        chatType: input.chatType ?? existing.chatType,
        username: input.username ?? existing.username,
        updatedAt: now,
        lastSeenAt: now,
      };
      if (next.chatTitle !== existing.chatTitle || next.chatType !== existing.chatType) {
        this.writeRecord(next);
      } else {
        this.cache.set(existing.chatId, next);
      }
      return { record: { ...next }, created: false };
    }
    const record: TelegramChatRecord = {
      chatId: input.chatId,
      chatType: input.chatType ?? "group",
      chatTitle: input.chatTitle,
      username: input.username,
      workspaceId: input.workspaceId,
      status: "pending",
      visibilityMode: input.visibilityMode ?? "mentions_only",
      addedByUserId: input.addedByUserId ?? "",
      createdAt: now,
      updatedAt: now,
      lastSeenAt: now,
    };
    this.writeRecord(record);
    this.recordEvent(input.chatId, "group.discovered", {
      chatType: record.chatType,
      addedByUserId: record.addedByUserId || undefined,
    });
    emit({
      component: "telegram.group",
      event: "telegram.group.discovered",
      chatId: input.chatId,
      data: { chatType: record.chatType, status: record.status },
    });
    return { record: { ...record }, created: true };
  }

  /** Explicit onboarding entry (my_chat_member / chat_shared). */
  markPending(input: EnsureChatInput): TelegramChatRecord {
    const existing = this.get(input.chatId);
    const now = new Date().toISOString();
    if (existing) {
      if (existing.status === "active") return existing;
      if (existing.status === "archived") {
        const next: TelegramChatRecord = {
          ...existing,
          status: "active",
          activatedAt: now,
          deactivatedAt: undefined,
          chatTitle: input.chatTitle ?? existing.chatTitle,
          chatType: input.chatType ?? existing.chatType,
          updatedAt: now,
        };
        this.writeRecord(next);
        return next;
      }
      const next: TelegramChatRecord = {
        ...existing,
        chatTitle: input.chatTitle ?? existing.chatTitle,
        chatType: input.chatType ?? existing.chatType,
        addedByUserId: existing.addedByUserId || input.addedByUserId || "",
        updatedAt: now,
      };
      this.writeRecord(next);
      return next;
    }
    const record: TelegramChatRecord = {
      chatId: input.chatId,
      chatTitle: input.chatTitle,
      chatType: input.chatType ?? "group",
      addedByUserId: input.addedByUserId ?? "",
      status: "pending",
      visibilityMode: input.visibilityMode ?? "mentions_only",
      workspaceId: input.workspaceId,
      createdAt: now,
      updatedAt: now,
    };
    this.writeRecord(record);
    this.recordEvent(input.chatId, "group.pending", {
      addedByUserId: record.addedByUserId || undefined,
    });
    return { ...record };
  }

  markCompleted(chatId: string, presetId: string): void {
    const rec = this.get(chatId);
    if (!rec) return;
    const now = new Date().toISOString();
    this.writeRecord({
      ...rec,
      status: "active",
      presetId,
      completedAt: now,
      activatedAt: rec.activatedAt ?? now,
      waitingCustom: false,
      pendingRules: undefined,
      updatedAt: now,
    });
    this.recordEvent(chatId, "group.configured", { presetId });
  }

  markSkipped(chatId: string): void {
    const rec = this.get(chatId);
    if (!rec) return;
    const now = new Date().toISOString();
    this.writeRecord({
      ...rec,
      status: "active",
      completedAt: now,
      activatedAt: rec.activatedAt ?? now,
      updatedAt: now,
    });
  }

  markArchived(chatId: string): void {
    const rec = this.get(chatId);
    if (!rec) return;
    const now = new Date().toISOString();
    this.writeRecord({
      ...rec,
      status: "archived",
      deactivatedAt: now,
      updatedAt: now,
    });
    this.recordEvent(chatId, "group.archived");
  }

  reactivateFromArchived(chatId: string): void {
    const rec = this.get(chatId);
    if (!rec || rec.status !== "archived") return;
    const now = new Date().toISOString();
    this.writeRecord({
      ...rec,
      status: "active",
      activatedAt: now,
      deactivatedAt: undefined,
      updatedAt: now,
    });
    this.recordEvent(chatId, "group.reactivated");
  }

  touchLastSeen(chatId: string, now: Date = new Date()): void {
    const ts = now.getTime();
    const last = this.lastSeenThrottle.get(chatId) ?? 0;
    if (ts - last < ChatRegistryService.LAST_SEEN_THROTTLE_MS) return;
    this.lastSeenThrottle.set(chatId, ts);
    const rec = this.get(chatId);
    if (!rec) return;
    this.writeRecord({ ...rec, lastSeenAt: now.toISOString(), updatedAt: now.toISOString() });
  }

  updateChatMeta(chatId: string, meta: { title?: string; username?: string }): void {
    const rec = this.get(chatId);
    if (!rec) return;
    const title = meta.title?.trim();
    const username = meta.username;
    if ((!title || rec.chatTitle === title) && (!username || rec.username === username)) return;
    this.writeRecord({
      ...rec,
      chatTitle: title || rec.chatTitle,
      username: username || rec.username,
      updatedAt: new Date().toISOString(),
    });
  }

  setVisibility(chatId: string, mode: TelegramVisibilityMode): TelegramChatRecord | null {
    const rec = this.get(chatId);
    if (!rec) return null;
    const next = { ...rec, visibilityMode: mode, updatedAt: new Date().toISOString() };
    this.writeRecord(next);
    this.recordEvent(chatId, "visibility.changed", { mode });
    return next;
  }

  bindWorkspace(chatId: string, workspaceId: string): void {
    const rec = this.get(chatId);
    if (!rec) return;
    this.writeRecord({ ...rec, workspaceId, updatedAt: new Date().toISOString() });
  }

  setCapabilities(chatId: string, capabilities: TelegramChatCapabilities): void {
    const rec = this.get(chatId);
    if (!rec) return;
    this.writeRecord({
      ...rec,
      capabilities,
      updatedAt: new Date().toISOString(),
    });
    emit({
      component: "telegram.group",
      event: "telegram.capability.refreshed",
      chatId,
      data: {
        botIsAdmin: capabilities.botIsAdmin,
        botCanReadAll: capabilities.botCanReadAll,
        privacyMode: capabilities.privacyMode,
      },
    });
  }

  setScenario(chatId: string, scenarioId: string | undefined): void {
    const rec = this.get(chatId);
    if (!rec) return;
    this.writeRecord({ ...rec, scenario: scenarioId, updatedAt: new Date().toISOString() });
  }

  beginCustom(chatId: string, actorId: string): void {
    const rec = this.get(chatId);
    if (!rec) return;
    this.writeRecord({
      ...rec,
      waitingCustom: true,
      customRequestedBy: actorId,
      pendingRules: undefined,
      updatedAt: new Date().toISOString(),
    });
  }

  getWaitingForActor(actorId: string): TelegramChatRecord | null {
    for (const rec of this.list()) {
      if (!rec.waitingCustom) continue;
      const actor = rec.customRequestedBy || rec.addedByUserId;
      if (actor === actorId) return rec;
    }
    return null;
  }

  setPendingRules(chatId: string, rules: Array<{ key: string; value: string | boolean; kind: "hard" | "soft" }>): void {
    const rec = this.get(chatId);
    if (!rec) return;
    this.writeRecord({
      ...rec,
      pendingRules: rules.map((r) => ({ ...r })),
      updatedAt: new Date().toISOString(),
    });
  }

  cancelCustom(chatId: string): void {
    const rec = this.get(chatId);
    if (!rec) return;
    this.writeRecord({
      ...rec,
      waitingCustom: false,
      customRequestedBy: undefined,
      pendingRules: undefined,
      updatedAt: new Date().toISOString(),
    });
  }

  clearCustomFlags(chatId: string): void {
    const rec = this.get(chatId);
    if (!rec) return;
    this.writeRecord({
      ...rec,
      waitingCustom: false,
      customRequestedBy: undefined,
      pendingRules: undefined,
      updatedAt: new Date().toISOString(),
    });
  }

  /** Record inbound activity without reading or overwriting an existing role. */
  touchMember(chatId: string, userId: string, source: string): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO chat_members (chat_id, user_id, role, status, source, joined_at, last_seen_at)
         VALUES (?, ?, 'member', 'active', ?, ?, ?)
         ON CONFLICT(chat_id, user_id) DO UPDATE SET
           status = 'active',
           last_seen_at = excluded.last_seen_at,
           source = COALESCE(chat_members.source, excluded.source)`,
      )
      .run(chatId, userId, source, now, now);
  }

  upsertMember(member: Omit<TelegramChatMember, "chatId"> & { chatId: string }): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO chat_members (chat_id, user_id, role, status, source, joined_at, last_seen_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(chat_id, user_id) DO UPDATE SET
           role = excluded.role, status = excluded.status, source = excluded.source,
           last_seen_at = excluded.last_seen_at`,
      )
      .run(
        member.chatId,
        member.userId,
        member.role,
        member.status,
        member.source ?? null,
        member.joinedAt ?? now,
        member.lastSeenAt ?? now,
      );
  }

  listMembers(chatId: string): TelegramChatMember[] {
    const rows = this.db
      .prepare("SELECT * FROM chat_members WHERE chat_id = ? ORDER BY joined_at ASC")
      .all(chatId) as MemberRow[];
    return rows.map(rowToMember);
  }

  recordEvent(chatId: string | null, kind: string, payload: Record<string, unknown> = {}, updateId?: string, actorId?: string): void {
    this.db
      .prepare(
        `INSERT INTO chat_events (chat_id, kind, update_id, actor_id, payload_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(chatId, kind, updateId ?? null, actorId ?? null, toJson(payload), new Date().toISOString());
  }

  hasEvent(chatId: string, kind: string): boolean {
    const row = this.db
      .prepare("SELECT 1 AS ok FROM chat_events WHERE chat_id = ? AND kind = ? LIMIT 1")
      .get(chatId, kind);
    return Boolean(row);
  }

  hasMigration(fromChatId: string, toChatId: string): boolean {
    const row = this.db
      .prepare("SELECT 1 AS ok FROM chat_migrations WHERE migration_id = ?")
      .get(`chat_migrate:${fromChatId}->${toChatId}`);
    return Boolean(row);
  }

  recordMigration(fromChatId: string, toChatId: string, details: Record<string, unknown> = {}): boolean {
    const migrationId = `chat_migrate:${fromChatId}->${toChatId}`;
    const existing = this.db
      .prepare("SELECT 1 AS ok FROM chat_migrations WHERE migration_id = ?")
      .get(migrationId);
    if (existing) return false;
    const tx = this.db.transaction(() => {
      const now = new Date().toISOString();
      this.db
        .prepare(
          `INSERT INTO chat_migrations (migration_id, from_chat_id, to_chat_id, status, details_json, created_at)
           VALUES (?, ?, ?, 'done', ?, ?)`,
        )
        .run(migrationId, fromChatId, toChatId, toJson(details), now);
      const from = this.get(fromChatId);
      if (from) {
        this.writeRecord({
          ...from,
          chatId: toChatId,
          status: from.status === "active" ? "active" : from.status,
          migratedFrom: fromChatId,
          updatedAt: now,
        });
        // Keep the old row as an alias pointing at the new chat.
        this.db
          .prepare(
            `UPDATE chats SET status = 'archived', migrated_to = ?, updated_at = ? WHERE chat_id = ?`,
          )
          .run(toChatId, now, fromChatId);
        this.cache.set(fromChatId, {
          ...from,
          status: "archived",
          migratedTo: toChatId,
          updatedAt: now,
        });
      }
      // Move members and events references.
      this.db.prepare("UPDATE chat_members SET chat_id = ? WHERE chat_id = ?").run(toChatId, fromChatId);
      this.db.prepare("UPDATE chat_events SET chat_id = ? WHERE chat_id = ?").run(toChatId, fromChatId);
      this.db.prepare("UPDATE chat_policy SET chat_id = ? WHERE chat_id = ?").run(toChatId, fromChatId);
      this.db.prepare("UPDATE chat_policy_history SET chat_id = ? WHERE chat_id = ?").run(toChatId, fromChatId);
      this.db.prepare("UPDATE user_rules SET chat_id = ? WHERE chat_id = ?").run(toChatId, fromChatId);
    });
    tx();
    this.reload();
    this.recordEvent(toChatId, "group.migrated", { fromChatId, toChatId });
    emit({
      component: "telegram.group",
      event: "telegram.group.migrated",
      chatId: toChatId,
      data: { fromChatId, toChatId },
    });
    return true;
  }

  createPairingCode(target: PairingTarget): PairingResult {
    const code = randomBytes(4).toString("hex").toUpperCase();
    const codeHash = hashPairingCode(code);
    const now = Date.now();
    const expiresAt = new Date(now + (target.ttlMs ?? 15 * 60 * 1000)).toISOString();
    this.db
      .prepare(
        `INSERT INTO pairing_codes
         (code_hash, target_type, target_id, workspace_id, scopes_json, created_by, expires_at, used_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
      )
      .run(
        codeHash,
        target.targetType,
        target.targetId ?? null,
        target.workspaceId ?? null,
        toJson(target.scopes),
        target.createdBy ?? null,
        expiresAt,
        new Date().toISOString(),
      );
    return { code, expiresAt };
  }

  /** Validate a code without consuming it (for pre-checks before claim). */
  peekPairingCode(code: string): PairingClaim | null {
    const hash = hashPairingCode(code.trim().toUpperCase());
    const row = this.db
      .prepare(
        `SELECT target_type, target_id, workspace_id, scopes_json
         FROM pairing_codes WHERE code_hash = ? AND used_at IS NULL AND expires_at > ?`,
      )
      .get(hash, new Date().toISOString()) as
      | {
          target_type: string;
          target_id: string | null;
          workspace_id: string | null;
          scopes_json: string | null;
        }
      | undefined;
    if (!row) return null;
    return {
      targetType: row.target_type,
      targetId: row.target_id ?? undefined,
      workspaceId: row.workspace_id ?? undefined,
      scopes: jsonColumn<string[]>(row.scopes_json, []),
    };
  }

  consumePairingCode(code: string): PairingClaim | null {
    const hash = hashPairingCode(code.trim().toUpperCase());
    const now = new Date().toISOString();
    const tx = this.db.transaction(() => {
      const row = this.db
        .prepare(
          `SELECT * FROM pairing_codes WHERE code_hash = ? AND used_at IS NULL AND expires_at > ?`,
        )
        .get(hash, now) as
        | {
            target_type: string;
            target_id: string | null;
            workspace_id: string | null;
            scopes_json: string | null;
          }
        | undefined;
      if (!row) return null;
      this.db.prepare("UPDATE pairing_codes SET used_at = ? WHERE code_hash = ?").run(now, hash);
      return {
        targetType: row.target_type,
        targetId: row.target_id ?? undefined,
        workspaceId: row.workspace_id ?? undefined,
        scopes: jsonColumn<string[]>(row.scopes_json, []),
      };
    });
    return tx();
  }

  /** Import a legacy ChatSetupRecord without weakening stronger V2 state. */
  importLegacyRecord(input: {
    chatId: string;
    chatTitle?: string;
    chatType?: string;
    addedByUserId?: string;
    status?: string;
    presetId?: string;
    scenario?: string;
    createdAt?: string;
    updatedAt?: string;
    completedAt?: string;
    activatedAt?: string;
    deactivatedAt?: string;
    lastSeenAt?: string;
    waitingCustom?: boolean;
    pendingRules?: Array<{ key: string; value: string | boolean; kind: "hard" | "soft" }>;
  }): "inserted" | "updated" | "skipped" {
    const existing = this.get(input.chatId);
    if (existing) return "skipped";
    const now = new Date().toISOString();
    const record: TelegramChatRecord = {
      chatId: input.chatId,
      chatType: input.chatType ?? "group",
      chatTitle: input.chatTitle,
      addedByUserId: input.addedByUserId ?? "",
      status: normalizeStatus(input.status),
      visibilityMode: "mentions_only",
      scenario: input.scenario,
      presetId: input.presetId,
      waitingCustom: input.waitingCustom,
      pendingRules: input.pendingRules,
      createdAt: input.createdAt ?? now,
      updatedAt: input.updatedAt ?? now,
      completedAt: input.completedAt,
      activatedAt: input.activatedAt,
      deactivatedAt: input.deactivatedAt,
      lastSeenAt: input.lastSeenAt,
    };
    this.writeRecord(record);
    return "inserted";
  }
}

let singleton: ChatRegistryService | null = null;

export function getChatRegistryService(dbPath?: string): ChatRegistryService {
  if (!singleton) {
    singleton = new ChatRegistryService(dbPath);
  }
  return singleton;
}

export function closeChatRegistryService(): void {
  singleton?.close();
  singleton = null;
}
