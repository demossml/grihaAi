/**
 * Approval action binding: an approval covers exactly one concrete action
 * (tool/action + canonical arguments + target). Re-checking the hash before
 * execution rejects stale, replayed or mutated approvals.
 */
import { createHash } from "node:crypto";

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(obj).sort()) {
      const v = obj[key];
      if (v !== undefined) out[key] = canonicalize(v);
    }
    return out;
  }
  return value;
}

export interface ApprovalActionInput {
  action: string;
  args?: Record<string, unknown>;
  target?: string;
}

export function approvalActionHash(input: ApprovalActionInput): string {
  const payload = JSON.stringify({
    action: input.action,
    args: canonicalize(input.args ?? {}),
    target: input.target ?? null,
  });
  return createHash("sha256").update(payload).digest("hex");
}

export interface ApprovalVerification {
  ok: boolean;
  code?: "NOT_FOUND" | "NOT_APPROVED" | "EXPIRED" | "ARGS_MISMATCH";
}

export interface ApprovalLike {
  status: string;
  expiresAt?: string;
  actionHash?: string;
}

export function verifyApprovalForAction(
  approval: ApprovalLike | undefined,
  expectedHash: string,
  now: Date = new Date(),
): ApprovalVerification {
  if (!approval) return { ok: false, code: "NOT_FOUND" };
  if (approval.status !== "approved") return { ok: false, code: "NOT_APPROVED" };
  if (approval.expiresAt && new Date(approval.expiresAt).getTime() <= now.getTime()) {
    return { ok: false, code: "EXPIRED" };
  }
  if (!approval.actionHash || approval.actionHash !== expectedHash) {
    return { ok: false, code: "ARGS_MISMATCH" };
  }
  return { ok: true };
}
