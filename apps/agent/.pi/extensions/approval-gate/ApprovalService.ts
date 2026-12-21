import Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import type {
  ApprovalActionClass,
  ApprovalPolicyRecord,
  ApprovalRequestRecord,
  ApprovalScope,
  ApprovalStatus,
  FinancialApprovalPolicy,
} from "../../../src/types/index.js";
import {
  approvalActionHash,
  verifyApprovalForAction,
  type ApprovalVerification,
} from "../../../src/runtime/security/approval-binding.js";
import { CanonicalApprovalStore, canonicalApprovalMode } from "../../../src/services/approvals/CanonicalApprovalStore.js";

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS approval_policies (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL,
  scope          TEXT NOT NULL DEFAULT 'global',
  chat_id        TEXT,
  financial_json TEXT,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS approval_requests (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  session_id   TEXT NOT NULL,
  action       TEXT NOT NULL,
  action_class TEXT NOT NULL,
  target       TEXT,
  args_json    TEXT,
  scope        TEXT NOT NULL DEFAULT 'ONCE',
  status       TEXT NOT NULL DEFAULT 'pending',
  expires_at   TEXT,
  created_at   TEXT NOT NULL,
  resolved_at  TEXT,
  authorized_approver_ids TEXT,
  allow_self_approve INTEGER NOT NULL DEFAULT 1,
  action_hash TEXT,
  chat_id TEXT,
  message_id TEXT,
  payload_json TEXT,
  resume_state_json TEXT,
  consumed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_approval_policies_user ON approval_policies(user_id);
CREATE INDEX IF NOT EXISTS idx_approval_requests_user ON approval_requests(user_id, status);
`;

interface PolicyRow {
  id: string;
  user_id: string;
  scope: string;
  chat_id: string | null;
  financial_json: string | null;
  created_at: string;
  updated_at: string;
}

interface RequestRow {
  id: string;
  user_id: string;
  session_id: string;
  action: string;
  action_class: string;
  target: string | null;
  args_json: string | null;
  scope: string;
  status: string;
  expires_at: string | null;
  created_at: string;
  resolved_at: string | null;
  authorized_approver_ids: string | null;
  allow_self_approve: number;
  action_hash: string | null;
  chat_id: string | null;
  message_id: string | null;
  payload_json: string | null;
  resume_state_json: string | null;
  consumed_at: string | null;
}

export interface SetPolicyInput {
  userId: string;
  scope: "global" | "chat";
  chatId?: string;
  financial: FinancialApprovalPolicy;
}

export interface CreateRequestInput {
  userId: string;
  sessionId: string;
  action: string;
  actionClass: ApprovalActionClass;
  target?: string;
  args?: Record<string, unknown>;
  scope?: ApprovalScope;
  expiresAt?: string;
  /** Users allowed to grant/deny this request (owner-only by default). */
  authorizedApproverIds?: string[];
  /** Whether the requester may approve their own request (default true). */
  allowSelfApprove?: boolean;
  chatId?: string;
  messageId?: string;
  payload?: Record<string, unknown>;
  resumeState?: Record<string, unknown>;
}

export type ApprovalDecisionCode = "NOT_FOUND" | "EXPIRED" | "FORBIDDEN";

export interface ApprovalDecisionResult {
  ok: boolean;
  code?: ApprovalDecisionCode;
}

function rowToPolicy(row: PolicyRow): ApprovalPolicyRecord {
  return {
    id: row.id,
    userId: row.user_id,
    scope: row.scope as "global" | "chat",
    chatId: row.chat_id ?? undefined,
    financial: row.financial_json
      ? (JSON.parse(row.financial_json) as FinancialApprovalPolicy)
      : undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function rowToRequest(row: RequestRow): ApprovalRequestRecord {
  return {
    id: row.id,
    userId: row.user_id,
    sessionId: row.session_id,
    action: row.action,
    actionClass: row.action_class as ApprovalActionClass,
    target: row.target ?? undefined,
    args: row.args_json ? (JSON.parse(row.args_json) as Record<string, unknown>) : undefined,
    scope: row.scope as ApprovalScope,
    status: row.status as ApprovalStatus,
    expiresAt: row.expires_at ?? undefined,
    createdAt: row.created_at,
    resolvedAt: row.resolved_at ?? undefined,
    authorizedApproverIds: row.authorized_approver_ids
      ? (JSON.parse(row.authorized_approver_ids) as string[])
      : undefined,
    allowSelfApprove: row.allow_self_approve !== 0,
    actionHash: row.action_hash ?? undefined,
    chatId: row.chat_id ?? undefined,
    messageId: row.message_id ?? undefined,
    payload: row.payload_json ? (JSON.parse(row.payload_json) as Record<string, unknown>) : undefined,
    resumeState: row.resume_state_json
      ? (JSON.parse(row.resume_state_json) as Record<string, unknown>)
      : undefined,
    consumedAt: row.consumed_at ?? undefined,
  };
}

/**
 * Единственный источник истины для «кто может подтвердить/отклонить запрос».
 * Член группы, которому ACL в целом разрешает общаться (isAllowed), не обязан
 * иметь право подтверждать ЧУЖОЙ запрос — здесь это проверяется явно.
 */
export function isAuthorizedApprover(req: ApprovalRequestRecord, actorId: string): boolean {
  if (!actorId) return false;
  if (req.authorizedApproverIds?.includes(actorId)) return true;
  if (req.userId === actorId && req.allowSelfApprove !== false) return true;
  return false;
}

/**
 * Deterministic SQLite store for approval policies and pending approvals.
 * Approval is scoped to user (+ chat for Telegram) and bound to a concrete
 * action, its arguments, target and the originating session — one approval
 * never covers a different action.
 */
export class ApprovalService {
  private db: Database.Database | null = null;
  private canonical: CanonicalApprovalStore | null = null;

  constructor(private readonly dbPath: string) {}

  private requireDb(): Database.Database {
    if (!this.db) throw new Error("ApprovalService not initialized — call init() first");
    return this.db;
  }

  init(): void {
    if (this.db) this.db.close();
    this.db = new Database(this.dbPath);
    this.db.pragma("journal_mode = WAL");
    this.db.exec(SCHEMA_SQL);
    this.migrate();
    this.canonical = canonicalApprovalMode() === "enforce" ? new CanonicalApprovalStore() : null;
  }

  /** Add scope + actor-binding columns onto older approval DBs. */
  private migrate(): void {
    const db = this.requireDb();
    const columns = new Set(
      (db.pragma("table_info(approval_requests)") as Array<{ name: string }>).map((c) => c.name),
    );
    if (!columns.has("scope")) {
      db.exec(`ALTER TABLE approval_requests ADD COLUMN scope TEXT NOT NULL DEFAULT 'ONCE'`);
    }
    if (!columns.has("authorized_approver_ids")) {
      db.exec(`ALTER TABLE approval_requests ADD COLUMN authorized_approver_ids TEXT`);
    }
    if (!columns.has("allow_self_approve")) {
      db.exec(`ALTER TABLE approval_requests ADD COLUMN allow_self_approve INTEGER NOT NULL DEFAULT 1`);
    }
    if (!columns.has("action_hash")) {
      db.exec(`ALTER TABLE approval_requests ADD COLUMN action_hash TEXT`);
    }
    for (const [column, ddl] of [
      ["chat_id", "TEXT"],
      ["message_id", "TEXT"],
      ["payload_json", "TEXT"],
      ["resume_state_json", "TEXT"],
      ["consumed_at", "TEXT"],
    ] as const) {
      if (!columns.has(column)) {
        db.exec(`ALTER TABLE approval_requests ADD COLUMN ${column} ${ddl}`);
      }
    }
  }

  close(): void {
    this.canonical?.close();
    this.canonical = null;
    if (this.db) {
      this.db.close();
      this.db = null;
    }
  }

  /** Chat-scoped policy takes precedence over the user's global policy. */
  getPolicy(userId: string, chatId?: string): FinancialApprovalPolicy | undefined {
    const canonical = this.canonical?.getPolicy(userId, chatId);
    if (canonical !== null) return canonical;
    const db = this.requireDb();
    const rows = db
      .prepare(`SELECT * FROM approval_policies WHERE user_id = ? ORDER BY created_at DESC`)
      .all(userId) as PolicyRow[];
    const chat = rows.find((r) => r.scope === "chat" && r.chat_id === chatId);
    const chosen = chat ?? rows.find((r) => r.scope === "global");
    return chosen ? rowToPolicy(chosen).financial : undefined;
  }

  setPolicy(input: SetPolicyInput): ApprovalPolicyRecord {
    const canonical = this.canonical?.setPolicy(input);
    if (canonical) return canonical;
    const db = this.requireDb();
    const now = new Date().toISOString();
    const existing = db
      .prepare(
        `SELECT id FROM approval_policies WHERE user_id = ? AND scope = ? AND chat_id IS ?`,
      )
      .get(input.userId, input.scope, input.chatId ?? null) as { id: string } | undefined;

    const id = existing?.id ?? randomUUID();
    db.prepare(
      `INSERT INTO approval_policies (id, user_id, scope, chat_id, financial_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET financial_json = excluded.financial_json, updated_at = excluded.updated_at`,
    ).run(
      id,
      input.userId,
      input.scope,
      input.chatId ?? null,
      JSON.stringify(input.financial),
      now,
      now,
    );

    const row = db.prepare(`SELECT * FROM approval_policies WHERE id = ?`).get(id) as PolicyRow;
    return rowToPolicy(row);
  }

  createRequest(input: CreateRequestInput): ApprovalRequestRecord {
    const canonical = this.canonical?.createRequest(input);
    if (canonical) return canonical;
    const db = this.requireDb();
    const authorizedApproverIds = input.authorizedApproverIds ?? [input.userId];
    const allowSelfApprove = input.allowSelfApprove ?? true;
    const actionHash = approvalActionHash({
      action: input.action,
      args: input.args,
      target: input.target,
    });
    const record: ApprovalRequestRecord = {
      id: randomUUID(),
      userId: input.userId,
      sessionId: input.sessionId,
      action: input.action,
      actionClass: input.actionClass,
      target: input.target,
      args: input.args,
      scope: input.scope ?? "ONCE",
      status: "pending",
      expiresAt: input.expiresAt,
      createdAt: new Date().toISOString(),
      authorizedApproverIds,
      allowSelfApprove,
      actionHash,
      chatId: input.chatId,
      messageId: input.messageId,
      payload: input.payload,
      resumeState: input.resumeState,
    };
    db.prepare(
      `INSERT INTO approval_requests
       (id, user_id, session_id, action, action_class, target, args_json, scope, status, expires_at, created_at, authorized_approver_ids, allow_self_approve, action_hash, chat_id, message_id, payload_json, resume_state_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      record.id,
      record.userId,
      record.sessionId,
      record.action,
      record.actionClass,
      record.target ?? null,
      record.args ? JSON.stringify(record.args) : null,
      record.scope,
      record.status,
      record.expiresAt ?? null,
      record.createdAt,
      JSON.stringify(authorizedApproverIds),
      allowSelfApprove ? 1 : 0,
      actionHash,
      input.chatId ?? null,
      input.messageId ?? null,
      input.payload ? JSON.stringify(input.payload) : null,
      input.resumeState ? JSON.stringify(input.resumeState) : null,
    );
    return record;
  }

  private getLegacy(id: string): ApprovalRequestRecord | undefined {
    const row = this.requireDb().prepare(`SELECT * FROM approval_requests WHERE id = ?`).get(id) as
      | RequestRow
      | undefined;
    return row ? rowToRequest(row) : undefined;
  }

  get(id: string): ApprovalRequestRecord | undefined {
    return this.canonical?.get(id) ?? this.getLegacy(id);
  }

  /**
   * Verify that an approved request covers exactly this action/args/target.
   * Callers re-check right before executing a side effect.
   */
  verifyAction(
    id: string,
    expected: { action: string; args?: Record<string, unknown>; target?: string },
    now: Date = new Date(),
  ): ApprovalVerification {
    const canonical = this.canonical?.verifyAction(id, expected, now);
    if (canonical) return canonical;
    const req = this.getLegacy(id);
    const expectedHash = approvalActionHash(expected);
    const verification = verifyApprovalForAction(req, expectedHash, now);
    if (!verification.ok && verification.code === "ARGS_MISMATCH" && req) {
      const recomputed = approvalActionHash({
        action: req.action,
        args: req.args,
        target: req.target,
      });
      if (!req.actionHash) {
        return verifyApprovalForAction({ ...req, actionHash: recomputed }, expectedHash, now);
      }
    }
    return verification;
  }

  /**
   * Verify and consume an approval right before executing a side effect.
   * A consumed/replayed/mutated/expired approval is rejected.
   */
  consumeAction(
    id: string,
    expected: { action: string; args?: Record<string, unknown>; target?: string },
    now: Date = new Date(),
  ): ApprovalVerification {
    const canonical = this.canonical?.consumeAction(id, expected, now);
    if (canonical) return canonical;
    const verification = this.verifyAction(id, expected, now);
    if (!verification.ok) return verification;
    const result = this.requireDb()
      .prepare(
        `UPDATE approval_requests SET status = 'consumed', resolved_at = ?, consumed_at = ?
         WHERE id = ? AND status = 'approved'`,
      )
      .run(now.toISOString(), now.toISOString(), id);
    if (result.changes === 0) return { ok: false, code: "NOT_APPROVED" };
    return { ok: true };
  }

  /** Verify ownership and consume approval for the requesting actor. */
  consumeActionForActor(
    id: string,
    actorId: string,
    expected: { action: string; args?: Record<string, unknown>; target?: string },
    now: Date = new Date(),
  ): ApprovalVerification {
    const canonical = this.canonical?.consumeActionForActor(id, actorId, expected, now);
    if (canonical) return canonical;
    const req = this.getLegacy(id);
    if (!req || req.userId !== actorId) return { ok: false, code: "NOT_FOUND" };
    return this.consumeAction(id, expected, now);
  }

  saveResumeState(
    id: string,
    resumeState: Record<string, unknown>,
  ): ApprovalRequestRecord | undefined {
    const canonical = this.canonical?.saveResumeState(id, resumeState);
    if (canonical) return canonical;
    const info = this.requireDb()
      .prepare(`UPDATE approval_requests SET resume_state_json = ? WHERE id = ?`)
      .run(JSON.stringify(resumeState), id);
    return info.changes > 0 ? this.get(id) : undefined;
  }

  getResumeState(id: string): Record<string, unknown> | undefined {
    const canonical = this.canonical?.get(id);
    if (canonical) return canonical.resumeState;
    return this.getLegacy(id)?.resumeState;
  }

  listPending(userId: string): ApprovalRequestRecord[] {
    const canonical = this.canonical?.listPending(userId);
    if (canonical && canonical.length > 0) return canonical;
    const rows = this.requireDb()
      .prepare(`SELECT * FROM approval_requests WHERE user_id = ? AND status = 'pending' ORDER BY created_at ASC`)
      .all(userId) as RequestRow[];
    return rows.map(rowToRequest);
  }

  /** Returns false when the request is already resolved or expired. */
  grant(id: string): boolean {
    const canonical = this.canonical?.grant(id);
    if (canonical !== null && canonical !== undefined) return canonical;
    return this.resolve(id, "approved");
  }

  deny(id: string): boolean {
    const canonical = this.canonical?.deny(id);
    if (canonical !== null && canonical !== undefined) return canonical;
    return this.resolve(id, "rejected");
  }

  cancel(id: string): boolean {
    const canonical = this.canonical?.cancel(id);
    if (canonical !== null && canonical !== undefined) return canonical;
    return this.resolve(id, "cancelled");
  }

  private isExpired(req: ApprovalRequestRecord): boolean {
    if (!req.expiresAt) return false;
    return new Date(req.expiresAt).getTime() <= Date.now();
  }

  /**
   * Actor-bound grant: разрешает только тому, кто в authorizedApproverIds
   * (или requester при allowSelfApprove). Чужой член группы — FORBIDDEN.
   */
  approve(id: string, actorId: string): ApprovalDecisionResult {
    const canonical = this.canonical?.approve(id, actorId);
    if (canonical) return canonical;
    const req = this.getLegacy(id);
    if (!req || req.status !== "pending") return { ok: false, code: "NOT_FOUND" };
    if (this.isExpired(req)) return { ok: false, code: "EXPIRED" };
    if (!isAuthorizedApprover(req, actorId)) return { ok: false, code: "FORBIDDEN" };
    this.resolve(id, "approved");
    return { ok: true };
  }

  /** Actor-bound deny — те же правила, что и approve. */
  reject(id: string, actorId: string): ApprovalDecisionResult {
    const canonical = this.canonical?.reject(id, actorId);
    if (canonical) return canonical;
    const req = this.getLegacy(id);
    if (!req || req.status !== "pending") return { ok: false, code: "NOT_FOUND" };
    if (this.isExpired(req)) return { ok: false, code: "EXPIRED" };
    if (!isAuthorizedApprover(req, actorId)) return { ok: false, code: "FORBIDDEN" };
    this.resolve(id, "rejected");
    return { ok: true };
  }

  private resolve(id: string, status: "approved" | "rejected" | "cancelled"): boolean {
    const db = this.requireDb();
    const result = db
      .prepare(
        `UPDATE approval_requests SET status = ?, resolved_at = ?
         WHERE id = ? AND status = 'pending'`,
      )
      .run(status, new Date().toISOString(), id);
    return result.changes > 0;
  }

  /** Expire stale pending requests (no active expiry scheduler — called on demand). */
  expireOverdue(now: Date = new Date()): number {
    const db = this.requireDb();
    const result = db
      .prepare(
        `UPDATE approval_requests SET status = 'expired', resolved_at = ?
         WHERE status = 'pending' AND expires_at IS NOT NULL AND expires_at <= ?`,
      )
      .run(now.toISOString(), now.toISOString());
    return result.changes;
  }
}
