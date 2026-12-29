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
const DEFAULT_AUTH_CODE_TTL_MS = 5 * 60 * 1000;

export interface OAuthCodeRecord {
  code: string;
  codeChallenge: string;
  codeChallengeMethod: "S256";
  scopes: GrihaSessionScope[];
  mode: GrihaRuntimeMode;
  redirectUri?: string;
  createdAt: string;
  expiresAt: string;
  claimedAt?: string;
}

interface AuthFile {
  version: 1;
  pairingCodes: GrihaPairingCode[];
  sessions: GrihaAuthSession[];
  authorizationCodes?: OAuthCodeRecord[];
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
        authorizationCodes: Array.isArray(raw.authorizationCodes) ? raw.authorizationCodes : [],
      };
    } catch {
      return { version: 1, pairingCodes: [], sessions: [], authorizationCodes: [] };
    }
  }

  private write(data: AuthFile): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, this.filePath);
  }

  /**
   * AUTH-07: короткая межпроцессная блокировка вокруг claim-операций (`O_EXCL` lock-файл),
   * чтобы два процесса на общем GRISH_AI_HOME не обменяли одноразовый код дважды.
   */
  private acquireLock(): (() => void) | null {
    const lockPath = `${this.filePath}.lock`;
    fs.mkdirSync(path.dirname(lockPath), { recursive: true });
    const deadline = Date.now() + 1000;
    for (;;) {
      try {
        const fd = fs.openSync(lockPath, "wx", 0o600);
        return () => {
          try {
            fs.closeSync(fd);
          } catch {
            /* уже закрыт */
          }
          try {
            fs.unlinkSync(lockPath);
          } catch {
            /* уже удалён */
          }
        };
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== "EEXIST") return null;
        try {
          const stat = fs.statSync(lockPath);
          if (Date.now() - stat.mtimeMs > 5000) {
            fs.unlinkSync(lockPath);
            continue;
          }
        } catch {
          continue;
        }
        if (Date.now() >= deadline) return null;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
      }
    }
  }

  private prune(data: AuthFile): void {
    const now = this.now().getTime();
    data.pairingCodes = data.pairingCodes.filter(
      (p) => !p.claimedAt && new Date(p.expiresAt).getTime() > now,
    );
    data.sessions = data.sessions.filter(
      (s) => !s.revokedAt && new Date(s.expiresAt).getTime() > now,
    );
    data.authorizationCodes = (data.authorizationCodes ?? []).filter(
      (c) => !c.claimedAt && new Date(c.expiresAt).getTime() > now,
    );
  }

  private issueSession(
    data: AuthFile,
    options: {
      scopes: GrihaSessionScope[];
      mode: GrihaRuntimeMode;
      device?: string;
      ttlMs?: number;
    },
  ): Omit<PairingClaimResult, "ok"> & { token: string } {
    const token = `griha_${randomBytes(32).toString("base64url")}`;
    const session: GrihaAuthSession = {
      id: `sess_${randomUUID()}`,
      tokenHash: hashToken(token),
      scopes: options.scopes,
      mode: options.mode,
      createdAt: this.now().toISOString(),
      expiresAt: new Date(
        this.now().getTime() + (options.ttlMs ?? DEFAULT_TOKEN_TTL_MS),
      ).toISOString(),
      device: options.device,
    };
    data.sessions.push(session);
    return {
      token,
      sessionId: session.id,
      scopes: session.scopes,
      mode: session.mode,
      expiresAt: session.expiresAt,
    };
  }

  /** Start an OAuth 2.1 authorization-code + PKCE flow. */
  createAuthorizationCode(options: {
    codeChallenge: string;
    codeChallengeMethod?: "S256";
    scopes?: GrihaSessionScope[];
    mode?: GrihaRuntimeMode;
    redirectUri?: string;
    ttlMs?: number;
  }): OAuthCodeRecord {
    if (!options.codeChallenge || options.codeChallenge.length < 43) {
      throw new Error("PKCE code_challenge must be at least 43 characters");
    }
    if (options.codeChallengeMethod && options.codeChallengeMethod !== "S256") {
      throw new Error("only PKCE S256 is supported");
    }
    const data = this.read();
    this.prune(data);
    const createdAt = this.now();
    const record: OAuthCodeRecord = {
      code: randomBytes(24).toString("base64url"),
      codeChallenge: options.codeChallenge,
      codeChallengeMethod: "S256",
      scopes: options.scopes ?? ["read"],
      mode: options.mode ?? "standard",
      redirectUri: options.redirectUri,
      createdAt: createdAt.toISOString(),
      expiresAt: new Date(
        createdAt.getTime() + (options.ttlMs ?? DEFAULT_AUTH_CODE_TTL_MS),
      ).toISOString(),
    };
    data.authorizationCodes = [...(data.authorizationCodes ?? []), record];
    this.write(data);
    return record;
  }

  /** Exchange an OAuth authorization code after verifying PKCE S256. */
  claimAuthorizationCode(
    code: string,
    codeVerifier: string,
    options: { device?: string; ttlMs?: number } = {},
  ): PairingClaimResult {
    const release = this.acquireLock();
    if (!release) return { ok: false, error: "auth_store_busy" };
    try {
      const data = this.read();
      this.prune(data);
      const record = (data.authorizationCodes ?? []).find(
        (c) => c.code === code && !c.claimedAt,
      );
      if (!record) return { ok: false, error: "authorization code not found or expired" };
      const expected = createHash("sha256").update(codeVerifier).digest("base64url");
      if (expected !== record.codeChallenge) {
        return { ok: false, error: "PKCE code_verifier mismatch" };
      }
      record.claimedAt = this.now().toISOString();
      const issued = this.issueSession(data, {
        scopes: record.scopes,
        mode: record.mode,
        device: options.device,
        ttlMs: options.ttlMs,
      });
      this.write(data);
      return { ok: true, ...issued };
    } finally {
      release();
    }
  }

  createPairingCode(options: {
    scopes?: GrihaSessionScope[];
    mode?: GrihaRuntimeMode;
    ttlMs?: number;
  } = {}): GrihaPairingCode {
    const data = this.read();
    this.prune(data);
    const createdAt = this.now();
    // R-29: 8 random bytes (16 hex chars) instead of 4 bytes (8 chars).
    const code = randomBytes(8).toString("hex").toUpperCase();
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
    const release = this.acquireLock();
    if (!release) return { ok: false, error: "auth_store_busy" };
    try {
      const data = this.read();
      this.prune(data);
      const normalized = code.trim().toUpperCase();
      const record = data.pairingCodes.find((p) => p.code === normalized && !p.claimedAt);
      if (!record) return { ok: false, error: "pairing code not found or expired" };
      record.claimedAt = this.now().toISOString();
      const issued = this.issueSession(data, {
        scopes: record.scopes,
        mode: record.mode,
        device: options.device,
        ttlMs: options.ttlMs,
      });
      this.write(data);
      return { ok: true, ...issued };
    } finally {
      release();
    }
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
