/**
 * File-backed pairing codes and scoped session tokens.
 *
 * Pairing code: one-time claim, TTL, scoped; claim returns a bearer token.
 * Tokens are stored hashed (sha256), expire after 30 days and are revocable.
 * All writes are atomic (temp file + rename).
 */
import fs from "node:fs";
import path from "node:path";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { getConfigDir } from "@griha/config";
import type {
  GrihaAuthSession,
  GrihaPairingCode,
  GrihaRuntimeMode,
  GrihaSessionScope,
} from "@griha/shared-types";

const DEFAULT_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const DEFAULT_PAIRING_TTL_MS = 10 * 60 * 1000;

interface AuthFile {
  version: 1;
  pairingCodes: GrihaPairingCode[];
  sessions: GrihaAuthSession[];
}

export interface AuthStoreOptions {
  filePath?: string;
  now?: () => Date;
}

export interface PairingClaimResult {
  ok: boolean;
  sessionId?: string;
  token?: string;
  scopes?: GrihaSessionScope[];
  mode?: GrihaRuntimeMode;
  expiresAt?: string;
  error?: string;
}

export interface ValidatedToken {
  sessionId: string;
  scopes: GrihaSessionScope[];
  mode: GrihaRuntimeMode;
  expiresAt: string;
}

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function defaultAuthFilePath(configDir: string = getConfigDir()): string {
  return path.join(configDir, "auth.json");
}

export class AuthStore {
  private readonly filePath: string;
  private readonly now: () => Date;

  constructor(options: AuthStoreOptions = {}) {
    this.filePath = options.filePath ?? defaultAuthFilePath();
    this.now = options.now ?? (() => new Date());
  }

  private read(): AuthFile {
    try {
      const raw = JSON.parse(fs.readFileSync(this.filePath, "utf8")) as Partial<AuthFile>;
      return {
        version: 1,
        pairingCodes: Array.isArray(raw.pairingCodes) ? raw.pairingCodes : [],
        sessions: Array.isArray(raw.sessions) ? raw.sessions : [],
      };
    } catch {
      return { version: 1, pairingCodes: [], sessions: [] };
    }
  }

  private write(data: AuthFile): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, this.filePath);
  }

  private prune(data: AuthFile): void {
    const now = this.now().getTime();
    data.pairingCodes = data.pairingCodes.filter(
      (p) => !p.claimedAt && new Date(p.expiresAt).getTime() > now,
    );
    data.sessions = data.sessions.filter(
      (s) => !s.revokedAt && new Date(s.expiresAt).getTime() > now,
    );
  }

  createPairingCode(options: {
    scopes?: GrihaSessionScope[];
    mode?: GrihaRuntimeMode;
    ttlMs?: number;
  } = {}): GrihaPairingCode {
    const data = this.read();
    this.prune(data);
    const createdAt = this.now();
    const code = randomBytes(4).toString("hex").toUpperCase();
    const record: GrihaPairingCode = {
      code,
      createdAt: createdAt.toISOString(),
      expiresAt: new Date(
        createdAt.getTime() + (options.ttlMs ?? DEFAULT_PAIRING_TTL_MS),
      ).toISOString(),
      scopes: options.scopes ?? ["read"],
      mode: options.mode ?? "standard",
    };
    data.pairingCodes.push(record);
    this.write(data);
    return record;
  }

  claimPairingCode(code: string, options: { device?: string; ttlMs?: number } = {}): PairingClaimResult {
    const data = this.read();
    this.prune(data);
    const normalized = code.trim().toUpperCase();
    const record = data.pairingCodes.find((p) => p.code === normalized && !p.claimedAt);
    if (!record) return { ok: false, error: "pairing code not found or expired" };
    record.claimedAt = this.now().toISOString();
    const token = `griha_${randomBytes(32).toString("base64url")}`;
    const session: GrihaAuthSession = {
      id: `sess_${randomUUID()}`,
      tokenHash: hashToken(token),
      scopes: record.scopes,
      mode: record.mode,
      createdAt: this.now().toISOString(),
      expiresAt: new Date(
        this.now().getTime() + (options.ttlMs ?? DEFAULT_TOKEN_TTL_MS),
      ).toISOString(),
      device: options.device,
    };
    data.sessions.push(session);
    this.write(data);
    return {
      ok: true,
      sessionId: session.id,
      token,
      scopes: session.scopes,
      mode: session.mode,
      expiresAt: session.expiresAt,
    };
  }

  validateToken(token: string): ValidatedToken | null {
    if (!token) return null;
    const hash = hashToken(token);
    const data = this.read();
    const now = this.now().getTime();
    const session = data.sessions.find((s) => s.tokenHash === hash);
    if (!session) return null;
    if (session.revokedAt) return null;
    if (new Date(session.expiresAt).getTime() <= now) return null;
    return {
      sessionId: session.id,
      scopes: session.scopes,
      mode: session.mode,
      expiresAt: session.expiresAt,
    };
  }

  listSessions(): Array<Omit<GrihaAuthSession, "tokenHash">> {
    const data = this.read();
    this.prune(data);
    return data.sessions.map(({ tokenHash: _tokenHash, ...rest }) => rest);
  }

  revoke(sessionId: string): boolean {
    const data = this.read();
    const session = data.sessions.find((s) => s.id === sessionId);
    if (!session || session.revokedAt) return false;
    session.revokedAt = this.now().toISOString();
    this.write(data);
    return true;
  }

  revokeAll(): number {
    const data = this.read();
    let count = 0;
    for (const session of data.sessions) {
      if (!session.revokedAt) {
        session.revokedAt = this.now().toISOString();
        count++;
      }
    }
    this.write(data);
    return count;
  }
}
