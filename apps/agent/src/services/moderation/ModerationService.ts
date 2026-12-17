/**
 * Stage 7 moderation: deterministic rules, review queue, audit without raw
 * message text. Dry-run is the default; delete/restrict only run after an
 * explicit owner/admin approval and only through an injected executor.
 */
import path from "node:path";
import type Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { getConfigDir } from "@griha/config";
import { openSqlite, runMigrations } from "../../runtime/storage/sqlite.js";
import type {
  ModerationActionKind,
  ModerationDecision,
  ModerationDecisionStatus,
  ModerationRuleKind,
} from "./types.js";

export const MODERATION_DB_FILE = "moderation.sqlite";

export function getModerationDbPath(): string {
  return process.env.GRISH_AI_MODERATION_DB || path.join(getConfigDir(), MODERATION_DB_FILE);
}

const MIGRATIONS = [
  {
    id: "001_moderation",
    up(db: Database.Database) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS moderation_rules (
          id TEXT PRIMARY KEY,
          workspace_id TEXT NOT NULL,
          chat_id TEXT NOT NULL,
          kind TEXT NOT NULL,
          pattern TEXT,
          threshold INTEGER,
          window_seconds INTEGER,
          action TEXT NOT NULL DEFAULT 'delete',
          enabled INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_moderation_rules_chat
          ON moderation_rules(chat_id, enabled);
        CREATE TABLE IF NOT EXISTS moderation_message_events (
          id TEXT PRIMARY KEY,
          chat_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_moderation_events_chat_user
          ON moderation_message_events(chat_id, user_id, created_at);
        CREATE TABLE IF NOT EXISTS moderation_decisions (
          id TEXT PRIMARY KEY,
          workspace_id TEXT NOT NULL,
          chat_id TEXT NOT NULL,
          thread_id TEXT,
          message_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          rule_id TEXT NOT NULL,
          reason TEXT NOT NULL,
          action TEXT NOT NULL DEFAULT 'delete',
          status TEXT NOT NULL DEFAULT 'queued',
          dry_run INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL,
          decided_by TEXT,
          decided_at TEXT,
          executed_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_moderation_decisions_chat
          ON moderation_decisions(chat_id, status, created_at);
        CREATE TABLE IF NOT EXISTS moderation_audit (
          id TEXT PRIMARY KEY,
          workspace_id TEXT NOT NULL,
          chat_id TEXT NOT NULL,
          decision_id TEXT NOT NULL,
          action TEXT NOT NULL,
          actor TEXT NOT NULL,
          dry_run INTEGER NOT NULL DEFAULT 1,
          ok INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL
        );
      `);
    },
  },
];

export interface ModerationRuleInput {
  workspaceId: string;
  chatId: string;
  kind: ModerationRuleKind;
  pattern?: string;
  threshold?: number;
  windowSeconds?: number;
  action: ModerationActionKind;
  enabled?: boolean;
}

export interface ModerationCheckInput {
  workspaceId: string;
  chatId: string;
  threadId?: string;
  messageId: string;
  userId: string;
  text?: string;
  dryRun?: boolean;
}

export interface ModerationExecuteResult {
  ok: boolean;
  executed: boolean;
  reason?: string;
}

export interface ModerationRuleRow {
  id: string;
  workspaceId: string;
  chatId: string;
  kind: ModerationRuleKind;
  pattern?: string;
  threshold?: number;
  windowSeconds?: number;
  action: ModerationActionKind;
  enabled: boolean;
}

interface RuleDbRow {
  id: string;
  workspace_id: string;
  chat_id: string;
  kind: string;
  pattern: string | null;
  threshold: number | null;
  window_seconds: number | null;
  action: string;
  enabled: number;
}

export interface ModerationExecutor {
  execute(decision: ModerationDecision): Promise<{ ok: boolean; reason?: string }>;
}

function rowToRule(row: RuleDbRow): ModerationRuleRow {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    chatId: row.chat_id,
    kind: row.kind as ModerationRuleKind,
    ...(row.pattern ? { pattern: row.pattern } : {}),
    ...(row.threshold != null ? { threshold: row.threshold } : {}),
    ...(row.window_seconds != null ? { windowSeconds: row.window_seconds } : {}),
    action: row.action as ModerationActionKind,
    enabled: row.enabled !== 0,
  };
}

function matchesPattern(pattern: string | undefined, text: string): boolean {
  if (!pattern) return text.trim().length > 0;
  if (pattern.startsWith("/") && pattern.lastIndexOf("/") > 1) {
    const last = pattern.lastIndexOf("/");
    try {
      return new RegExp(pattern.slice(1, last), pattern.slice(last + 1)).test(text);
    } catch {
      return text.toLowerCase().includes(pattern.toLowerCase());
    }
  }
  return text.toLowerCase().includes(pattern.toLowerCase());
}

export class ModerationService {
  private readonly db: Database.Database;
  private executor: ModerationExecutor | undefined;

  constructor(
    dbPath: string = getModerationDbPath(),
    private readonly now: () => string = () => new Date().toISOString(),
  ) {
    this.db = openSqlite(dbPath);
    runMigrations(this.db, MIGRATIONS, this.now);
  }

  close(): void {
    this.db.close();
  }

  setExecutor(executor: ModerationExecutor | undefined): void {
    this.executor = executor;
  }

  addRule(input: ModerationRuleInput): ModerationRuleRow {
    const id = randomUUID();
    const ts = this.now();
    this.db
      .prepare(
        `INSERT INTO moderation_rules
         (id, workspace_id, chat_id, kind, pattern, threshold, window_seconds, action, enabled, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.workspaceId,
        input.chatId,
        input.kind,
        input.pattern ?? null,
        input.threshold ?? null,
        input.windowSeconds ?? null,
        input.action,
        input.enabled === false ? 0 : 1,
        ts,
        ts,
      );
    return this.getRule(id)!;
  }

  getRule(id: string): ModerationRuleRow | undefined {
    const row = this.db.prepare(`SELECT * FROM moderation_rules WHERE id = ?`).get(id) as
      | RuleDbRow
      | undefined;
    return row ? rowToRule(row) : undefined;
  }

  listRules(chatId?: string): ModerationRuleRow[] {
    const rows = chatId
      ? (this.db
          .prepare(`SELECT * FROM moderation_rules WHERE chat_id = ? ORDER BY created_at ASC`)
          .all(chatId) as RuleDbRow[])
      : (this.db.prepare(`SELECT * FROM moderation_rules ORDER BY created_at ASC`).all() as RuleDbRow[]);
    return rows.map(rowToRule);
  }

  removeRule(id: string): boolean {
    const info = this.db.prepare(`DELETE FROM moderation_rules WHERE id = ?`).run(id);
    return info.changes > 0;
  }

  /**
   * Evaluate one inbound message. Always creates a queued decision in dry-run
   * mode unless dryRun=false explicitly requested by a privileged caller.
   * Never calls Telegram from here.
   */
  checkMessage(input: ModerationCheckInput): ModerationDecision | undefined {
    const ts = this.now();
    this.db
      .prepare(`INSERT INTO moderation_message_events (id, chat_id, user_id, created_at) VALUES (?, ?, ?, ?)`)
      .run(randomUUID(), input.chatId, input.userId, ts);
    const rules = this.listRules(input.chatId).filter((r) => r.enabled && r.workspaceId === input.workspaceId);
    for (const rule of rules) {
      let reason: string | undefined;
      if (rule.kind === "links") {
        if (/(?:https?:\/\/|t\.me\/|www\.)\S+/i.test(input.text ?? "") && matchesPattern(rule.pattern, input.text ?? "a")) {
          reason = "link";
        }
      } else if (rule.kind === "keyword") {
        if (matchesPattern(rule.pattern, input.text ?? "")) reason = "keyword";
      } else if (rule.kind === "flood") {
        const windowSeconds = Math.max(1, rule.windowSeconds ?? 10);
        const threshold = Math.max(1, rule.threshold ?? 5);
        const since = new Date(new Date(ts).getTime() - windowSeconds * 1000).toISOString();
        const row = this.db
          .prepare(
            `SELECT COUNT(*) AS n FROM moderation_message_events
             WHERE chat_id = ? AND user_id = ? AND created_at >= ?`,
          )
          .get(input.chatId, input.userId, since) as { n: number };
        if (Number(row.n) >= threshold) reason = "flood";
      }
      if (reason) {
        return this.createDecision(input, rule, reason, input.dryRun !== false);
      }
    }
    return undefined;
  }

  private createDecision(
    input: ModerationCheckInput,
    rule: ModerationRuleRow,
    reason: string,
    dryRun: boolean,
  ): ModerationDecision {
    const decision: ModerationDecision = {
      id: randomUUID(),
      workspaceId: input.workspaceId,
      chatId: input.chatId,
      ...(input.threadId ? { threadId: input.threadId } : {}),
      messageId: input.messageId,
      userId: input.userId,
      ruleId: rule.id,
      reason,
      action: rule.action,
      status: "queued",
      dryRun,
      createdAt: this.now(),
    };
    this.db
      .prepare(
        `INSERT INTO moderation_decisions
         (id, workspace_id, chat_id, thread_id, message_id, user_id, rule_id, reason, action, status, dry_run, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        decision.id,
        decision.workspaceId,
        decision.chatId,
        decision.threadId ?? null,
        decision.messageId,
        decision.userId,
        decision.ruleId,
        decision.reason,
        decision.action,
        decision.status,
        decision.dryRun ? 1 : 0,
        decision.createdAt,
      );
    return decision;
  }

  getDecision(id: string): ModerationDecision | undefined {
    const row = this.db.prepare(`SELECT * FROM moderation_decisions WHERE id = ?`).get(id) as
      | {
          id: string;
          workspace_id: string;
          chat_id: string;
          thread_id: string | null;
          message_id: string;
          user_id: string;
          rule_id: string;
          reason: string;
          action: string;
          status: string;
          dry_run: number;
          created_at: string;
          decided_by: string | null;
          decided_at: string | null;
          executed_at: string | null;
        }
      | undefined;
    if (!row) return undefined;
    return {
      id: row.id,
      workspaceId: row.workspace_id,
      chatId: row.chat_id,
      ...(row.thread_id ? { threadId: row.thread_id } : {}),
      messageId: row.message_id,
      userId: row.user_id,
      ruleId: row.rule_id,
      reason: row.reason,
      action: row.action as ModerationActionKind,
      status: row.status as ModerationDecisionStatus,
      dryRun: row.dry_run !== 0,
      createdAt: row.created_at,
      ...(row.decided_by ? { decidedBy: row.decided_by } : {}),
      ...(row.decided_at ? { decidedAt: row.decided_at } : {}),
    };
  }

  listDecisions(chatId: string, status?: ModerationDecisionStatus, limit = 50): ModerationDecision[] {
    const rows = status
      ? (this.db
          .prepare(`SELECT id FROM moderation_decisions WHERE chat_id = ? AND status = ? ORDER BY created_at DESC LIMIT ?`)
          .all(chatId, status, Math.min(Math.max(limit, 1), 200)) as Array<{ id: string }>)
      : (this.db
          .prepare(`SELECT id FROM moderation_decisions WHERE chat_id = ? ORDER BY created_at DESC LIMIT ?`)
          .all(chatId, Math.min(Math.max(limit, 1), 200)) as Array<{ id: string }>);
    return rows.map((row) => this.getDecision(row.id)!).filter(Boolean);
  }

  reviewQueue(chatId: string): ModerationDecision[] {
    return this.listDecisions(chatId, "queued", 100);
  }

  decide(id: string, approve: boolean, actorId: string): boolean {
    const decision = this.getDecision(id);
    if (!decision || decision.status !== "queued") return false;
    const status: ModerationDecisionStatus = approve ? "approved" : "rejected";
    const info = this.db
      .prepare(
        `UPDATE moderation_decisions SET status = ?, decided_by = ?, decided_at = ?
         WHERE id = ? AND status = 'queued'`,
      )
      .run(status, actorId, this.now(), id);
    this.audit(decision, actorId, true);
    return info.changes > 0;
  }

  /**
   * Execute only an approved decision. Caller must be a manager (the extension
   * enforces ACL). `dryRun` defaults to decision.dryRun; passing false requests
   * a real action, still gated by explicit owner approval.
   */
  async executeDecision(
    id: string,
    actorId: string,
    dryRun?: boolean,
  ): Promise<ModerationExecuteResult> {
    const decision = this.getDecision(id);
    if (!decision) return { ok: false, executed: false, reason: "not_found" };
    if (decision.status !== "approved") return { ok: false, executed: false, reason: "not_approved" };
    const dry = dryRun ?? decision.dryRun;
    if (dry || decision.action === "notify_owner" || !this.executor) {
      this.db
        .prepare(`UPDATE moderation_decisions SET executed_at = ? WHERE id = ?`)
        .run(this.now(), id);
      this.audit(decision, actorId, true);
      return { ok: true, executed: false, reason: dry ? "dry_run" : "executor_unavailable" };
    }
    const result = await this.executor.execute({ ...decision, dryRun: false, status: "approved" });
    this.db
      .prepare(`UPDATE moderation_decisions SET status = ?, executed_at = ? WHERE id = ?`)
      .run(result.ok ? "executed" : "failed", this.now(), id);
    this.audit(decision, actorId, result.ok);
    return { ok: result.ok, executed: result.ok, ...(result.reason ? { reason: result.reason } : {}) };
  }

  private audit(decision: ModerationDecision, actor: string, ok: boolean): void {
    this.db
      .prepare(
        `INSERT INTO moderation_audit (id, workspace_id, chat_id, decision_id, action, actor, dry_run, ok, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        randomUUID(),
        decision.workspaceId,
        decision.chatId,
        decision.id,
        decision.action,
        actor,
        decision.dryRun ? 1 : 0,
        ok ? 1 : 0,
        this.now(),
      );
  }

  stats(chatId: string): { queued: number; approved: number; rejected: number; executed: number; failed: number } {
    const rows = this.db
      .prepare(`SELECT status, COUNT(*) AS n FROM moderation_decisions WHERE chat_id = ? GROUP BY status`)
      .all(chatId) as Array<{ status: string; n: number }>;
    const n = (status: string): number => rows.find((r) => r.status === status)?.n ?? 0;
    return {
      queued: n("queued"),
      approved: n("approved"),
      rejected: n("rejected"),
      executed: n("executed"),
      failed: n("failed"),
    };
  }
}

let singleton: ModerationService | null = null;

export function getModerationService(): ModerationService {
  if (!singleton) singleton = new ModerationService();
  return singleton;
}

export function setModerationServiceForTests(service: ModerationService | null): void {
  singleton = service;
}
