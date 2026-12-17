/**
 * Durable connector registry + per-user OAuth tokens (connectors.sqlite).
 * Tokens are stored only as TokenVault ciphertext; plaintext never returns
 * from list/status methods.
 */
import path from "node:path";
import type Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { getConfigDir } from "@griha/config";
import { openSqlite, runMigrations } from "../../runtime/storage/sqlite.js";
import type { EncryptedToken } from "./TokenVault.js";

export const CONNECTORS_DB_FILE = "connectors.sqlite";

export function getConnectorsDbPath(): string {
  return process.env.GRISH_AI_CONNECTORS_DB || path.join(getConfigDir(), CONNECTORS_DB_FILE);
}

export interface ConnectorProvider {
  id: string;
  name: string;
  authType: "oauth2" | "api_key" | "mcp";
  authorizeUrl?: string;
  tokenUrl?: string;
  scopes: string[];
  enabled: boolean;
}

export interface UserConnector {
  id: string;
  userId: string;
  provider: string;
  workspaceId?: string;
  status: "active" | "needs_reauth" | "revoked";
  scopes: string[];
  expiresAt?: string;
  hasRefreshToken: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface OAuthStateRecord {
  state: string;
  userId: string;
  provider: string;
  workspaceId?: string;
  redirectUri: string;
  codeVerifier: string;
  scopes: string[];
  expiresAt: string;
}

const MIGRATIONS = [
  {
    id: "001_connectors_oauth",
    up(db: Database.Database) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS connectors (
          id TEXT PRIMARY KEY,
          provider TEXT NOT NULL UNIQUE,
          auth_type TEXT NOT NULL,
          config_json TEXT,
          enabled INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS user_connectors (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          provider TEXT NOT NULL,
          workspace_id TEXT,
          status TEXT NOT NULL DEFAULT 'active',
          scopes_json TEXT NOT NULL DEFAULT '[]',
          token_ciphertext TEXT,
          token_iv TEXT,
          token_tag TEXT,
          refresh_ciphertext TEXT,
          refresh_iv TEXT,
          refresh_tag TEXT,
          expires_at TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_user_connectors_user
          ON user_connectors(user_id, provider);
        CREATE TABLE IF NOT EXISTS oauth_states (
          state TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          provider TEXT NOT NULL,
          workspace_id TEXT,
          redirect_uri TEXT NOT NULL,
          code_verifier TEXT NOT NULL,
          scopes_json TEXT NOT NULL,
          expires_at TEXT NOT NULL
        );
      `);
    },
  },
];

interface UserConnectorRow {
  id: string;
  user_id: string;
  provider: string;
  workspace_id: string | null;
  status: string;
  scopes_json: string;
  expires_at: string | null;
  refresh_ciphertext: string | null;
  created_at: string;
  updated_at: string;
}

function rowToConnector(row: UserConnectorRow): UserConnector {
  return {
    id: row.id,
    userId: row.user_id,
    provider: row.provider,
    ...(row.workspace_id ? { workspaceId: row.workspace_id } : {}),
    status: row.status as UserConnector["status"],
    scopes: JSON.parse(row.scopes_json) as string[],
    ...(row.expires_at ? { expiresAt: row.expires_at } : {}),
    hasRefreshToken: Boolean(row.refresh_ciphertext),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export interface SaveUserConnectorInput {
  userId: string;
  provider: string;
  workspaceId?: string;
  scopes: string[];
  token: EncryptedToken;
  refreshToken?: EncryptedToken;
  expiresAt?: string;
}

export class ConnectorStore {
  private readonly db: Database.Database;

  constructor(
    dbPath: string = getConnectorsDbPath(),
    private readonly now: () => string = () => new Date().toISOString(),
  ) {
    this.db = openSqlite(dbPath);
    runMigrations(this.db, MIGRATIONS, this.now);
  }

  close(): void {
    this.db.close();
  }

  upsertProvider(provider: ConnectorProvider): void {
    const ts = this.now();
    this.db
      .prepare(
        `INSERT INTO connectors (id, provider, auth_type, config_json, enabled, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(provider) DO UPDATE SET
           auth_type = excluded.auth_type,
           config_json = excluded.config_json,
           enabled = excluded.enabled,
           updated_at = excluded.updated_at`,
      )
      .run(
        provider.id,
        provider.id,
        provider.authType,
        JSON.stringify(provider),
        provider.enabled ? 1 : 0,
        ts,
        ts,
      );
  }

  listProviders(): ConnectorProvider[] {
    const rows = this.db.prepare(`SELECT config_json FROM connectors ORDER BY provider`).all() as Array<{
      config_json: string | null;
    }>;
    return rows
      .map((row) => {
        try {
          return row.config_json ? (JSON.parse(row.config_json) as ConnectorProvider) : null;
        } catch {
          return null;
        }
      })
      .filter((p): p is ConnectorProvider => p !== null);
  }

  saveUserConnector(input: SaveUserConnectorInput): UserConnector {
    const ts = this.now();
    const existing = this.db
      .prepare(`SELECT id FROM user_connectors WHERE user_id = ? AND provider = ?`)
      .get(input.userId, input.provider) as { id: string } | undefined;
    const id = existing?.id ?? randomUUID();
    this.db
      .prepare(
        `INSERT INTO user_connectors
         (id, user_id, provider, workspace_id, status, scopes_json,
          token_ciphertext, token_iv, token_tag,
          refresh_ciphertext, refresh_iv, refresh_tag, expires_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           workspace_id = excluded.workspace_id,
           status = 'active',
           scopes_json = excluded.scopes_json,
           token_ciphertext = excluded.token_ciphertext,
           token_iv = excluded.token_iv,
           token_tag = excluded.token_tag,
           refresh_ciphertext = excluded.refresh_ciphertext,
           refresh_iv = excluded.refresh_iv,
           refresh_tag = excluded.refresh_tag,
           expires_at = excluded.expires_at,
           updated_at = excluded.updated_at`,
      )
      .run(
        id,
        input.userId,
        input.provider,
        input.workspaceId ?? null,
        JSON.stringify(input.scopes),
        input.token.ciphertext,
        input.token.iv,
        input.token.tag,
        input.refreshToken?.ciphertext ?? null,
        input.refreshToken?.iv ?? null,
        input.refreshToken?.tag ?? null,
        input.expiresAt ?? null,
        ts,
        ts,
      );
    return this.getUserConnector(input.userId, input.provider)!;
  }

  getUserConnector(userId: string, provider: string): UserConnector | undefined {
    const row = this.db
      .prepare(`SELECT * FROM user_connectors WHERE user_id = ? AND provider = ?`)
      .get(userId, provider) as UserConnectorRow | undefined;
    return row ? rowToConnector(row) : undefined;
  }

  listUserConnectors(userId: string): UserConnector[] {
    const rows = this.db
      .prepare(`SELECT * FROM user_connectors WHERE user_id = ? ORDER BY provider`)
      .all(userId) as UserConnectorRow[];
    return rows.map(rowToConnector);
  }

  getEncryptedToken(userId: string, provider: string): { access?: EncryptedToken; refresh?: EncryptedToken } {
    const row = this.db
      .prepare(`SELECT * FROM user_connectors WHERE user_id = ? AND provider = ?`)
      .get(userId, provider) as
      | (UserConnectorRow & {
          token_ciphertext: string | null;
          token_iv: string | null;
          token_tag: string | null;
          refresh_iv: string | null;
          refresh_tag: string | null;
        })
      | undefined;
    if (!row) return {};
    const access =
      row.token_ciphertext && row.token_iv && row.token_tag
        ? { ciphertext: row.token_ciphertext, iv: row.token_iv, tag: row.token_tag }
        : undefined;
    const refresh =
      row.refresh_ciphertext && row.refresh_iv && row.refresh_tag
        ? { ciphertext: row.refresh_ciphertext, iv: row.refresh_iv, tag: row.refresh_tag }
        : undefined;
    return {
      ...(access ? { access } : {}),
      ...(refresh ? { refresh } : {}),
    };
  }

  setStatus(userId: string, provider: string, status: UserConnector["status"]): boolean {
    const result = this.db
      .prepare(`UPDATE user_connectors SET status = ?, updated_at = ? WHERE user_id = ? AND provider = ?`)
      .run(status, this.now(), userId, provider);
    return result.changes > 0;
  }

  deleteUserConnector(userId: string, provider: string): boolean {
    const result = this.db
      .prepare(`DELETE FROM user_connectors WHERE user_id = ? AND provider = ?`)
      .run(userId, provider);
    return result.changes > 0;
  }

  saveOAuthState(record: OAuthStateRecord): void {
    this.db
      .prepare(
        `INSERT INTO oauth_states
         (state, user_id, provider, workspace_id, redirect_uri, code_verifier, scopes_json, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.state,
        record.userId,
        record.provider,
        record.workspaceId ?? null,
        record.redirectUri,
        record.codeVerifier,
        JSON.stringify(record.scopes),
        record.expiresAt,
      );
  }

  consumeOAuthState(state: string): OAuthStateRecord | undefined {
    const row = this.db.prepare(`SELECT * FROM oauth_states WHERE state = ?`).get(state) as
      | {
          state: string;
          user_id: string;
          provider: string;
          workspace_id: string | null;
          redirect_uri: string;
          code_verifier: string;
          scopes_json: string;
          expires_at: string;
        }
      | undefined;
    if (!row) return undefined;
    this.db.prepare(`DELETE FROM oauth_states WHERE state = ?`).run(state);
    if (new Date(row.expires_at).getTime() <= new Date(this.now()).getTime()) return undefined;
    return {
      state: row.state,
      userId: row.user_id,
      provider: row.provider,
      ...(row.workspace_id ? { workspaceId: row.workspace_id } : {}),
      redirectUri: row.redirect_uri,
      codeVerifier: row.code_verifier,
      scopes: JSON.parse(row.scopes_json) as string[],
      expiresAt: row.expires_at,
    };
  }
}
