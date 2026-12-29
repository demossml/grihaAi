import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { AppError } from "../errors.js";

export const APPROVAL_ACTION_TTL_MS = 15 * 60_000;
const KEY_LABEL = "griha:push-approval-action:v1";

/**
 * D21(A): claims привязаны к approval (`a`), пользователю (`u`), тенанту (`t`),
 * сроку (`e`) и одноразовому nonce (`n`); решение approve/reject не входит в claims.
 * Nonce расходуется один раз, TTL 15 минут — повторное использование невозможно.
 */
export interface ApprovalActionClaims { v: 1; a: string; u: string; t: string; e: number; n: string }

export function deriveApprovalActionKey(masterKey: Buffer): Buffer {
  return createHmac("sha256", masterKey).update(KEY_LABEL).digest();
}

function sign(encoded: string, secret: Buffer): string {
  return createHmac("sha256", secret).update(encoded).digest("base64url");
}

export function signApprovalAction(input: { approvalId: string; userId: string; tenantId: string; expiresAtMs: number; secret: Buffer }): string {
  const claims: ApprovalActionClaims = {
    v: 1,
    a: input.approvalId,
    u: input.userId,
    t: input.tenantId,
    e: Math.floor(input.expiresAtMs / 1000),
    n: randomBytes(16).toString("base64url"),
  };
  const encoded = Buffer.from(JSON.stringify(claims), "utf8").toString("base64url");
  return `${encoded}.${sign(encoded, input.secret)}`;
}

/** Бросает AppError(401|403) — вызывается из маршрута decide при x-griha-push-action: 1. */
export function assertPushApprovalToken(input: { token: string | undefined; secret: Buffer; approvalId: string; userId: string; tenantId: string; nowMs: number }): { nonce: string; expiresAtMs: number } {
  const raw = (input.token ?? "").trim();
  const [encoded, mac] = raw.split(".");
  if (!encoded || !mac) throw new AppError(401, "approval_token_invalid");
  const expected = sign(encoded, input.secret);
  const a = Buffer.from(mac, "utf8"); const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) throw new AppError(401, "approval_token_invalid");
  let claims: ApprovalActionClaims;
  try { claims = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as ApprovalActionClaims; } catch { throw new AppError(401, "approval_token_invalid"); }
  if (claims.v !== 1 || typeof claims.n !== "string" || !claims.n || typeof claims.e !== "number") throw new AppError(401, "approval_token_invalid");
  if (claims.a !== input.approvalId || claims.u !== input.userId || claims.t !== input.tenantId) throw new AppError(403, "approval_token_forbidden");
  const expiresAtMs = claims.e * 1000;
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= input.nowMs) throw new AppError(401, "approval_token_expired");
  return { nonce: claims.n, expiresAtMs };
}
