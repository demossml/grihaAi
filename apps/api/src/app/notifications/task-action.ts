import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { AppError } from "../errors.js";

export const TASK_ACTION_TTL_MS = 60 * 60_000;
const KEY_LABEL = "griha:push-task-action:v1";

/**
 * Signed one-shot action token for PWA notification buttons. Binds the task
 * and/or reminder, the concrete user/tenant, expiry and a single-use nonce.
 */
export interface TaskActionClaims {
  v: 1;
  t?: string;
  r?: string;
  u: string;
  ten: string;
  e: number;
  n: string;
}

export function deriveTaskActionKey(masterKey: Buffer): Buffer {
  return createHmac("sha256", masterKey).update(KEY_LABEL).digest();
}

function sign(encoded: string, secret: Buffer): string {
  return createHmac("sha256", secret).update(encoded).digest("base64url");
}

export function signTaskAction(input: {
  taskId?: string;
  reminderId?: string;
  userId: string;
  tenantId: string;
  expiresAtMs: number;
  secret: Buffer;
}): string {
  if (!input.taskId && !input.reminderId) throw new Error("task_action_target_missing");
  const claims: TaskActionClaims = {
    v: 1,
    ...(input.taskId ? { t: input.taskId } : {}),
    ...(input.reminderId ? { r: input.reminderId } : {}),
    u: input.userId,
    ten: input.tenantId,
    e: Math.floor(input.expiresAtMs / 1000),
    n: randomBytes(16).toString("base64url"),
  };
  const encoded = Buffer.from(JSON.stringify(claims), "utf8").toString("base64url");
  return `${encoded}.${sign(encoded, input.secret)}`;
}

export function assertTaskActionToken(input: {
  token: string | undefined;
  secret: Buffer;
  userId: string;
  tenantId: string;
  taskId?: string;
  reminderId?: string;
  nowMs: number;
}): { nonce: string; expiresAtMs: number } {
  const raw = (input.token ?? "").trim();
  const [encoded, mac] = raw.split(".");
  if (!encoded || !mac) throw new AppError(401, "task_action_token_invalid");
  const expected = sign(encoded, input.secret);
  const a = Buffer.from(mac, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) throw new AppError(401, "task_action_token_invalid");
  let claims: TaskActionClaims;
  try {
    claims = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as TaskActionClaims;
  } catch {
    throw new AppError(401, "task_action_token_invalid");
  }
  if (claims.v !== 1 || typeof claims.n !== "string" || !claims.n || typeof claims.e !== "number" || !claims.u || !claims.ten) {
    throw new AppError(401, "task_action_token_invalid");
  }
  if (claims.u !== input.userId || claims.ten !== input.tenantId) throw new AppError(403, "task_action_token_forbidden");
  if (input.taskId && claims.t !== input.taskId) throw new AppError(403, "task_action_token_forbidden");
  if (input.reminderId && claims.r !== input.reminderId) throw new AppError(403, "task_action_token_forbidden");
  const expiresAtMs = claims.e * 1000;
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= input.nowMs) throw new AppError(401, "task_action_token_expired");
  return { nonce: claims.n, expiresAtMs };
}
