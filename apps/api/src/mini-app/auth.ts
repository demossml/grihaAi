/**
 * Telegram Mini App authentication:
 * - validates Telegram WebApp initData (HMAC-SHA256 with bot token)
 * - enforces owner-only access
 * - issues stateless HMAC-signed session tokens.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { loadConfig } from "@griha/config";

export interface MiniAuthUser {
  userId: string;
  firstName?: string;
  lastName?: string;
  username?: string;
}

export interface MiniAuthConfig {
  botToken?: string;
  /** Explicit owner override (tests / embedding). */
  ownerUserId?: string;
  /** Allowlist from env GRIHA_MINI_OWNER_IDS. */
  ownerUserIds?: string[];
  maxAgeSec?: number;
  sessionSecret?: string;
}

export interface MiniSessionPayload extends MiniAuthUser {
  role: "owner";
  iat: number;
  exp: number;
}

export interface WidgetSessionPayload extends MiniAuthUser {
  role: "widget";
  iat: number;
  exp: number;
}

export class MiniAuthError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string) {
    super(code);
    this.name = "MiniAuthError";
    this.status = status;
    this.code = code;
  }
}

export function resolveMiniAuthConfig(overrides: MiniAuthConfig = {}): Required<Pick<MiniAuthConfig, "maxAgeSec">> & MiniAuthConfig {
  const cfg = loadConfig();
  const envOwnerIds = (process.env.GRIHA_MINI_OWNER_IDS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const botToken = overrides.botToken ?? cfg?.telegram?.botToken ?? process.env.TELEGRAM_BOT_TOKEN;
  const ownerUserId = overrides.ownerUserId ?? cfg?.ownerUserId ?? undefined;
  const ownerUserIds = overrides.ownerUserIds ?? (envOwnerIds.length ? envOwnerIds : undefined);
  const maxAgeSec =
    overrides.maxAgeSec ?? (Number(process.env.GRIHA_MINI_AUTH_MAX_AGE_SEC) > 0 ? Number(process.env.GRIHA_MINI_AUTH_MAX_AGE_SEC) : 3600);
  const sessionSecret =
    overrides.sessionSecret ?? process.env.GRIHA_MINI_SESSION_SECRET ?? (botToken ? `${botToken}:griha-mini` : undefined);
  return { botToken, ownerUserId, ownerUserIds, maxAgeSec, sessionSecret };
}

function parseInitData(initData: string): URLSearchParams {
  return new URLSearchParams(initData);
}

function timingSafeEqualHex(a: string, b: string): boolean {
  const ba = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

export interface ValidateInitDataOptions {
  botToken: string;
  maxAgeSec?: number;
  nowSec?: number;
}

export function validateTelegramInitData(
  initData: string,
  options: ValidateInitDataOptions,
): MiniAuthUser {
  if (!initData || typeof initData !== "string") {
    throw new MiniAuthError(401, "initdata_missing");
  }
  const params = parseInitData(initData);
  const hash = params.get("hash");
  if (!hash) throw new MiniAuthError(401, "initdata_no_hash");
  const entries: Array<[string, string]> = [];
  for (const [key, value] of params.entries()) {
    // Bot validation uses all received fields except `hash`; `signature` is
    // part of the signed payload (it is only excluded in third-party Ed25519
    // validation, which is not used here).
    if (key === "hash") continue;
    entries.push([key, value]);
  }
  entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const dataCheckString = entries.map(([k, v]) => `${k}=${v}`).join("\n");
  const secretKey = createHmac("sha256", "WebAppData").update(options.botToken).digest();
  const expected = createHmac("sha256", secretKey).update(dataCheckString).digest("hex");
  if (!timingSafeEqualHex(expected, hash)) {
    throw new MiniAuthError(401, "initdata_invalid");
  }
  const authDate = Number(params.get("auth_date"));
  const nowSec = options.nowSec ?? Math.floor(Date.now() / 1000);
  const maxAge = options.maxAgeSec ?? 3600;
  if (!Number.isFinite(authDate) || authDate <= 0) {
    throw new MiniAuthError(401, "initdata_no_auth_date");
  }
  if (authDate > nowSec + 60) throw new MiniAuthError(401, "initdata_from_future");
  if (nowSec - authDate > maxAge) throw new MiniAuthError(401, "initdata_expired");
  const rawUser = params.get("user");
  if (!rawUser) throw new MiniAuthError(401, "initdata_no_user");
  let user: { id?: unknown; first_name?: unknown; last_name?: unknown; username?: unknown };
  try {
    user = JSON.parse(rawUser) as typeof user;
  } catch {
    throw new MiniAuthError(401, "initdata_bad_user");
  }
  const userId = typeof user.id === "number" || typeof user.id === "string" ? String(user.id) : "";
  if (!/^\d{1,20}$/.test(userId)) throw new MiniAuthError(401, "initdata_bad_user_id");
  return {
    userId,
    ...(typeof user.first_name === "string" ? { firstName: user.first_name } : {}),
    ...(typeof user.last_name === "string" ? { lastName: user.last_name } : {}),
    ...(typeof user.username === "string" ? { username: user.username } : {}),
  };
}

export function isOwnerUser(userId: string, config: MiniAuthConfig): boolean {
  const allowed = new Set<string>();
  if (config.ownerUserId) allowed.add(config.ownerUserId);
  for (const id of config.ownerUserIds ?? []) allowed.add(id);
  return allowed.has(userId);
}

function signPayload(payload: unknown, secret: string): string {
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = createHmac("sha256", secret).update(body).digest("base64url");
  return `${body}.${sig}`;
}

function parseSignedPayload<T extends { role: string; userId?: unknown; exp?: unknown }>(
  token: string,
  secret: string,
  role: string,
  nowSec?: number,
): T {
  const parts = token.split(".");
  if (parts.length !== 2) throw new MiniAuthError(401, "session_invalid");
  const [body, sig] = parts as [string, string];
  const expected = createHmac("sha256", secret).update(body).digest("base64url");
  const a = Buffer.from(sig, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) throw new MiniAuthError(401, "session_invalid");
  let payload: T;
  try {
    payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as T;
  } catch {
    throw new MiniAuthError(401, "session_invalid");
  }
  const now = nowSec ?? Math.floor(Date.now() / 1000);
  if (!payload || payload.role !== role || typeof payload.userId !== "string" || Number(payload.exp) <= now) {
    throw new MiniAuthError(401, "session_expired");
  }
  return payload;
}

export function issueSessionToken(
  user: MiniAuthUser,
  secret: string,
  options: { ttlSec?: number; nowSec?: number } = {},
): { token: string; expiresAt: string } {
  const nowSec = options.nowSec ?? Math.floor(Date.now() / 1000);
  const ttlSec = options.ttlSec ?? 24 * 60 * 60;
  const payload: MiniSessionPayload = { ...user, role: "owner", iat: nowSec, exp: nowSec + ttlSec };
  return {
    token: signPayload(payload, secret),
    expiresAt: new Date((nowSec + ttlSec) * 1000).toISOString(),
  };
}

export function issueWidgetSessionToken(
  user: MiniAuthUser,
  secret: string,
  options: { ttlSec?: number; nowSec?: number } = {},
): { token: string; expiresAt: string } {
  const nowSec = options.nowSec ?? Math.floor(Date.now() / 1000);
  const ttlSec = options.ttlSec ?? 60 * 60;
  const payload: WidgetSessionPayload = { ...user, role: "widget", iat: nowSec, exp: nowSec + ttlSec };
  return {
    token: signPayload(payload, secret),
    expiresAt: new Date((nowSec + ttlSec) * 1000).toISOString(),
  };
}

export function verifySessionToken(token: string, secret: string, nowSec?: number): MiniSessionPayload {
  return parseSignedPayload<MiniSessionPayload>(token, secret, "owner", nowSec);
}

export function verifyWidgetSessionToken(token: string, secret: string, nowSec?: number): WidgetSessionPayload {
  return parseSignedPayload<WidgetSessionPayload>(token, secret, "widget", nowSec);
}

/** Helper for tests and local tooling: build signed initData for a bot token. */
export function buildSignedInitData(input: {
  botToken: string;
  user: { id: number | string; first_name?: string; username?: string };
  authDate?: number;
}): string {
  const params = new URLSearchParams();
  params.set("auth_date", String(input.authDate ?? Math.floor(Date.now() / 1000)));
  params.set("query_id", "AAHdF6IQAAAAAN0XohDhrOrc");
  params.set("user", JSON.stringify(input.user));
  const entries = [...params.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const dataCheckString = entries.map(([k, v]) => `${k}=${v}`).join("\n");
  const secretKey = createHmac("sha256", "WebAppData").update(input.botToken).digest();
  const hash = createHmac("sha256", secretKey).update(dataCheckString).digest("hex");
  params.set("hash", hash);
  return params.toString();
}
