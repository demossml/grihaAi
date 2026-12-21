import { randomUUID } from "node:crypto";
import type { ApprovalActionClass, ApprovalPolicyRecord, ApprovalRequestRecord, ApprovalScope, ApprovalStatus, FinancialApprovalPolicy } from "../../../src/types/index.js";
import { openSecretaryStore, type SecretaryStore } from "@griha/secretary-data";
import { approvalActionHash, verifyApprovalForAction, type ApprovalVerification } from "../../../src/runtime/security/approval-binding.js";
import type { ApprovalDecisionResult, CreateRequestInput, SetPolicyInput } from "../../../.pi/extensions/approval-gate/ApprovalService.js";

export type CanonicalApprovalMode = "off" | "shadow" | "enforce";

export function canonicalApprovalMode(env: NodeJS.ProcessEnv = process.env): CanonicalApprovalMode {
  const raw = (env.GRIHA_CANONICAL_APPROVALS ?? "").trim().toLowerCase();
  if (raw === "off" || raw === "shadow" || raw === "enforce") return raw;
  return "enforce";
}

function parseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== "string" || !raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function riskForActionClass(actionClass: ApprovalActionClass): "low" | "medium" | "high" {
  if (actionClass === "HIGH_RISK_IRREVERSIBLE") return "high";
  if (actionClass === "READ_ONLY" || actionClass === "REVERSIBLE_LOW_RISK") return "low";
  return "medium";
}

function isTelegramUserId(value: string): boolean {
  return /^\d+$/.test(value);
}

function isAuthorizedApprover(req: ApprovalRequestRecord, actorId: string): boolean {
  if (!actorId) return false;
  if (req.authorizedApproverIds?.includes(actorId)) return true;
  if (req.userId === actorId && req.allowSelfApprove !== false) return true;
  return false;
}

/**
 * Telegram approval adapter over the canonical secretary.sqlite app_approvals
 * and approval_policies tables. The legacy ApprovalService remains a
 * migration/fallback path for unmapped users and CLI/local test stores.
 */
export class CanonicalApprovalStore {
  private store: SecretaryStore | null = null;

  private db(): SecretaryStore {
    if (!this.store) this.store = openSecretaryStore();
    return this.store;
  }

  close(): void {
    if (this.store) {
      this.store.close();
      this.store = null;
    }
  }

  private mapped(telegramId: string): { store: SecretaryStore; tenantId: string; userId: string } | null {
    if (!isTelegramUserId(telegramId)) return null;
    const store = this.db();
    const user = store.getUserByTelegramId(telegramId);
    if (!user) return null;
    return { store, tenantId: user.tenantId, userId: user.id };
  }

  private externalUserId(sharedUserId: string): string {
    const user = this.db().getUser(sharedUserId);
    return user?.telegramId ?? sharedUserId;
  }

  private rowToRequest(row: Record<string, unknown>): ApprovalRequestRecord {
    const userId = this.externalUserId(String(row.user_id));
    return {
      id: String(row.id),
      userId,
      sessionId: String(row.session_id ?? ""),
      action: String(row.tool_name),
      actionClass: (row.action_class as ApprovalActionClass | null) ?? "SIDE_EFFECT",
      ...(row.target ? { target: String(row.target) } : {}),
      ...(row.args_json || row.args_redacted_json
        ? { args: parseJson<Record<string, unknown>>(row.args_json ?? row.args_redacted_json, {}) }
        : {}),
      scope: (row.scope as ApprovalScope | null) ?? "ONCE",
      status: String(row.status) as ApprovalStatus,
      ...(row.expires_at ? { expiresAt: String(row.expires_at) } : {}),
      createdAt: String(row.created_at),
      ...(row.decided_at ? { resolvedAt: String(row.decided_at) } : {}),
      ...(row.authorized_approver_ids
        ? { authorizedApproverIds: parseJson<string[]>(row.authorized_approver_ids, []) }
        : {}),
      allowSelfApprove: Number(row.allow_self_approve ?? 1) !== 0,
      actionHash: row.action_hash ? String(row.action_hash) : undefined,
      ...(row.chat_id || row.conversation_id ? { chatId: String(row.chat_id ?? row.conversation_id) } : {}),
      ...(row.message_id ? { messageId: String(row.message_id) } : {}),
      ...(row.payload_json ? { payload: parseJson<Record<string, unknown>>(row.payload_json, {}) } : {}),
      ...(row.resume_state_json ? { resumeState: parseJson<Record<string, unknown>>(row.resume_state_json, {}) } : {}),
      ...(row.consumed_at ? { consumedAt: String(row.consumed_at) } : {}),
    };
  }

  private row(id: string): Record<string, unknown> | undefined {
    return this.db().db.prepare(`SELECT * FROM app_approvals WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
  }

  createRequest(input: CreateRequestInput): ApprovalRequestRecord | null {
    const mapped = this.mapped(input.userId);
    if (!mapped) return null;
    const id = randomUUID();
    const now = new Date().toISOString();
    const authorizedApproverIds = input.authorizedApproverIds ?? [input.userId];
    const allowSelfApprove = input.allowSelfApprove ?? true;
    const actionHash = approvalActionHash({ action: input.action, args: input.args, target: input.target });
    this.db().db
      .prepare(
        `INSERT INTO app_approvals
         (id, tenant_id, user_id, conversation_id, turn_id, tool_call_id, tool_name, action_hash, args_redacted_json, risk, status, reason, expires_at, created_at, decided_at, decided_by, session_id, action_class, target, args_json, scope, authorized_approver_ids, allow_self_approve, chat_id, message_id, payload_json, resume_state_json, consumed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', NULL, ?, ?, NULL, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
      )
      .run(
        id,
        mapped.tenantId,
        mapped.userId,
        input.chatId ?? null,
        typeof input.resumeState?.turnId === "string" ? input.resumeState.turnId : null,
        null,
        input.action,
        actionHash,
        input.args ? JSON.stringify(input.args) : null,
        riskForActionClass(input.actionClass),
        input.expiresAt ?? null,
        now,
        input.sessionId,
        input.actionClass,
        input.target ?? null,
        input.args ? JSON.stringify(input.args) : null,
        input.scope ?? "ONCE",
        JSON.stringify(authorizedApproverIds),
        allowSelfApprove ? 1 : 0,
        input.chatId ?? null,
        input.messageId ?? null,
        input.payload ? JSON.stringify(input.payload) : null,
        input.resumeState ? JSON.stringify(input.resumeState) : null,
      );
    return this.rowToRequest(this.row(id)!);
  }

  get(id: string): ApprovalRequestRecord | undefined {
    const row = this.row(id);
    return row ? this.rowToRequest(row) : undefined;
  }

  listPending(telegramId: string): ApprovalRequestRecord[] | null {
    const mapped = this.mapped(telegramId);
    if (!mapped) return null;
    const now = new Date().toISOString();
    const rows = mapped.store.db
      .prepare(
        `SELECT * FROM app_approvals
         WHERE tenant_id = ? AND user_id = ? AND status = 'pending'
           AND (expires_at IS NULL OR expires_at > ?)
         ORDER BY created_at ASC`,
      )
      .all(mapped.tenantId, mapped.userId, now) as Array<Record<string, unknown>>;
    return rows.map((row) => this.rowToRequest(row));
  }

  approve(id: string, actorId: string): ApprovalDecisionResult | null {
    const req = this.get(id);
    if (!req) return null;
    if (req.status !== "pending") return { ok: false, code: "NOT_FOUND" };
    if (req.expiresAt && new Date(req.expiresAt).getTime() <= Date.now()) return { ok: false, code: "EXPIRED" };
    if (!isAuthorizedApprover(req, actorId)) return { ok: false, code: "FORBIDDEN" };
    this.resolve(id, "approved", actorId);
    return { ok: true };
  }

  reject(id: string, actorId: string): ApprovalDecisionResult | null {
    const req = this.get(id);
    if (!req) return null;
    if (req.status !== "pending") return { ok: false, code: "NOT_FOUND" };
    if (req.expiresAt && new Date(req.expiresAt).getTime() <= Date.now()) return { ok: false, code: "EXPIRED" };
    if (!isAuthorizedApprover(req, actorId)) return { ok: false, code: "FORBIDDEN" };
    this.resolve(id, "rejected", actorId);
    return { ok: true };
  }

  grant(id: string): boolean | null {
    if (!this.row(id)) return null;
    return this.resolve(id, "approved");
  }

  deny(id: string): boolean | null {
    if (!this.row(id)) return null;
    return this.resolve(id, "rejected");
  }

  cancel(id: string): boolean | null {
    if (!this.row(id)) return null;
    return this.resolve(id, "cancelled");
  }

  private resolve(id: string, status: "approved" | "rejected" | "cancelled", actorId?: string): boolean {
    const info = this.db().db
      .prepare(`UPDATE app_approvals SET status = ?, decided_at = ?, decided_by = ? WHERE id = ? AND status = 'pending'`)
      .run(status, new Date().toISOString(), actorId ?? null, id);
    return info.changes > 0;
  }

  verifyAction(
    id: string,
    expected: { action: string; args?: Record<string, unknown>; target?: string },
    now: Date = new Date(),
  ): ApprovalVerification | null {
    const req = this.get(id);
    if (!req) return null;
    const expectedHash = approvalActionHash(expected);
    const verification = verifyApprovalForAction(req, expectedHash, now);
    if (!verification.ok && verification.code === "ARGS_MISMATCH" && !req.actionHash) {
      return verifyApprovalForAction({ ...req, actionHash: approvalActionHash({ action: req.action, args: req.args, target: req.target }) }, expectedHash, now);
    }
    return verification;
  }

  consumeAction(
    id: string,
    expected: { action: string; args?: Record<string, unknown>; target?: string },
    now: Date = new Date(),
  ): ApprovalVerification | null {
    const verification = this.verifyAction(id, expected, now);
    if (!verification) return null;
    if (!verification.ok) return verification;
    const info = this.db().db
      .prepare(`UPDATE app_approvals SET status = 'consumed', decided_at = ?, consumed_at = ? WHERE id = ? AND status = 'approved'`)
      .run(now.toISOString(), now.toISOString(), id);
    return info.changes > 0 ? { ok: true } : { ok: false, code: "NOT_APPROVED" };
  }

  consumeActionForActor(
    id: string,
    actorId: string,
    expected: { action: string; args?: Record<string, unknown>; target?: string },
    now: Date = new Date(),
  ): ApprovalVerification | null {
    const req = this.get(id);
    if (!req) return null;
    if (req.userId !== actorId) return { ok: false, code: "NOT_FOUND" };
    return this.consumeAction(id, expected, now);
  }

  saveResumeState(id: string, resumeState: Record<string, unknown>): ApprovalRequestRecord | null {
    if (!this.row(id)) return null;
    this.db().db.prepare(`UPDATE app_approvals SET resume_state_json = ? WHERE id = ?`).run(JSON.stringify(resumeState), id);
    return this.get(id) ?? null;
  }

  getResumeState(id: string): Record<string, unknown> | undefined | null {
    const req = this.get(id);
    if (!req) return null;
    return req.resumeState;
  }

  expireOverdue(now: Date = new Date()): number {
    const info = this.db().db
      .prepare(`UPDATE app_approvals SET status = 'expired', decided_at = ? WHERE status = 'pending' AND expires_at IS NOT NULL AND expires_at <= ?`)
      .run(now.toISOString(), now.toISOString());
    return info.changes;
  }

  getPolicy(telegramId: string, chatId?: string): FinancialApprovalPolicy | undefined | null {
    const mapped = this.mapped(telegramId);
    if (!mapped) return null;
    const rows = mapped.store.db
      .prepare(`SELECT * FROM approval_policies WHERE tenant_id = ? AND user_id = ? ORDER BY created_at DESC`)
      .all(mapped.tenantId, mapped.userId) as Array<Record<string, unknown>>;
    const chosen =
      rows.find((row) => row.scope === "chat" && row.chat_id === chatId) ??
      rows.find((row) => row.scope === "global");
    if (!chosen) return undefined;
    return parseJson<FinancialApprovalPolicy>(chosen.financial_json, { currency: "RUB" });
  }

  setPolicy(input: SetPolicyInput): ApprovalPolicyRecord | null {
    const mapped = this.mapped(input.userId);
    if (!mapped) return null;
    const existing = mapped.store.db
      .prepare(`SELECT id FROM approval_policies WHERE tenant_id = ? AND user_id = ? AND scope = ? AND chat_id IS ?`)
      .get(mapped.tenantId, mapped.userId, input.scope, input.chatId ?? null) as { id?: string } | undefined;
    const id = existing?.id ?? randomUUID();
    const now = new Date().toISOString();
    mapped.store.db
      .prepare(
        `INSERT INTO approval_policies (id, tenant_id, user_id, scope, chat_id, financial_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET financial_json = excluded.financial_json, updated_at = excluded.updated_at`,
      )
      .run(id, mapped.tenantId, mapped.userId, input.scope, input.chatId ?? null, JSON.stringify(input.financial), now, now);
    return {
      id,
      userId: input.userId,
      scope: input.scope,
      ...(input.chatId ? { chatId: input.chatId } : {}),
      financial: input.financial,
      createdAt: now,
      updatedAt: now,
    };
  }
}
