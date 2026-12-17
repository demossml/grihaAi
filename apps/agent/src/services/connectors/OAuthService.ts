/**
 * Per-user OAuth2 PKCE service. Network exchange is injected (`fetchImpl`) so
 * tests run offline; production uses global fetch. Tokens are encrypted by
 * TokenVault before reaching ConnectorStore.
 */
import { createHash, randomBytes } from "node:crypto";
import type { ConnectorProvider, ConnectorStore, UserConnector } from "./ConnectorStore.js";
import type { TokenVault } from "./TokenVault.js";

export const DEFAULT_OAUTH_PROVIDERS: ConnectorProvider[] = [
  {
    id: "google",
    name: "Google (Gmail / Calendar / Sheets)",
    authType: "oauth2",
    authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: "https://oauth2.googleapis.com/token",
    scopes: ["openid", "email"],
    enabled: true,
  },
  {
    id: "notion",
    name: "Notion",
    authType: "oauth2",
    authorizeUrl: "https://api.notion.com/v1/oauth/authorize",
    tokenUrl: "https://api.notion.com/v1/oauth/token",
    scopes: [],
    enabled: true,
  },
  {
    id: "jira",
    name: "Jira",
    authType: "oauth2",
    authorizeUrl: "https://auth.atlassian.com/authorize",
    tokenUrl: "https://auth.atlassian.com/oauth/token",
    scopes: ["read:jira-work"],
    enabled: true,
  },
];

export interface OAuthAuthorizeInput {
  provider: string;
  userId: string;
  redirectUri: string;
  scopes?: string[];
  workspaceId?: string;
}

export interface OAuthAuthorizeResult {
  url: string;
  state: string;
  expiresAt: string;
}

export interface OAuthCallbackInput {
  code: string;
  state: string;
}

export interface OAuthFetchResponse {
  ok: boolean;
  status: number;
  json(): Promise<Record<string, unknown>>;
}

export type OAuthFetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string },
) => Promise<OAuthFetchResponse>;

export function pkceChallenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

export class OAuthService {
  private readonly providers = new Map<string, ConnectorProvider>();

  constructor(
    private readonly store: ConnectorStore,
    private readonly vault: TokenVault,
    options: {
      providers?: ConnectorProvider[];
      fetchImpl?: OAuthFetch;
      clientId?: string;
      clientSecret?: string;
      now?: () => Date;
    } = {},
  ) {
    for (const provider of options.providers ?? DEFAULT_OAUTH_PROVIDERS) {
      this.providers.set(provider.id, provider);
      this.store.upsertProvider(provider);
    }
    this.fetchImpl = options.fetchImpl ?? (globalThis.fetch as unknown as OAuthFetch);
    this.clientId = options.clientId ?? process.env.GRIHA_OAUTH_CLIENT_ID ?? "";
    this.clientSecret = options.clientSecret ?? process.env.GRIHA_OAUTH_CLIENT_SECRET;
    this.now = options.now ?? (() => new Date());
  }

  private readonly fetchImpl: OAuthFetch;
  private readonly clientId: string;
  private readonly clientSecret?: string;
  private readonly now: () => Date;

  listProviders(): ConnectorProvider[] {
    return [...this.providers.values(), ...this.store.listProviders().filter((p) => !this.providers.has(p.id))];
  }

  createAuthorizationUrl(input: OAuthAuthorizeInput): OAuthAuthorizeResult {
    const provider = this.providers.get(input.provider) ?? this.store.listProviders().find((p) => p.id === input.provider);
    if (!provider || provider.authType !== "oauth2" || !provider.authorizeUrl || !provider.tokenUrl) {
      throw new Error(`OAuth provider not configured: ${input.provider}`);
    }
    const state = randomBytes(24).toString("base64url");
    const verifier = randomBytes(48).toString("base64url");
    const challenge = pkceChallenge(verifier);
    const scopes = input.scopes && input.scopes.length > 0 ? input.scopes : provider.scopes;
    const expiresAt = new Date(this.now().getTime() + 10 * 60 * 1000).toISOString();
    this.store.saveOAuthState({
      state,
      userId: input.userId,
      provider: provider.id,
      workspaceId: input.workspaceId,
      redirectUri: input.redirectUri,
      codeVerifier: verifier,
      scopes,
      expiresAt,
    });
    const params = new URLSearchParams({
      response_type: "code",
      client_id: this.clientId,
      redirect_uri: input.redirectUri,
      scope: scopes.join(" "),
      state,
      code_challenge: challenge,
      code_challenge_method: "S256",
    });
    const separator = provider.authorizeUrl.includes("?") ? "&" : "?";
    return { url: `${provider.authorizeUrl}${separator}${params.toString()}`, state, expiresAt };
  }

  async handleCallback(input: OAuthCallbackInput): Promise<UserConnector> {
    const pending = this.store.consumeOAuthState(input.state);
    if (!pending) throw new Error("OAuth state is unknown, expired or replayed");
    const provider = this.providers.get(pending.provider);
    if (!provider?.tokenUrl) throw new Error(`OAuth provider not configured: ${pending.provider}`);
    const body = new URLSearchParams({
      grant_type: "authorization_code",
      code: input.code,
      redirect_uri: pending.redirectUri,
      code_verifier: pending.codeVerifier,
      client_id: this.clientId,
    });
    if (this.clientSecret) body.set("client_secret", this.clientSecret);
    const response = await this.fetchImpl(provider.tokenUrl, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: body.toString(),
    });
    if (!response.ok) throw new Error(`OAuth token exchange failed: HTTP ${response.status}`);
    const json = await response.json();
    const accessToken = typeof json.access_token === "string" ? json.access_token : undefined;
    if (!accessToken) throw new Error("OAuth token response has no access_token");
    const refreshToken = typeof json.refresh_token === "string" ? json.refresh_token : undefined;
    const expiresIn = typeof json.expires_in === "number" ? json.expires_in : undefined;
    const expiresAt = expiresIn
      ? new Date(this.now().getTime() + expiresIn * 1000).toISOString()
      : undefined;
    return this.store.saveUserConnector({
      userId: pending.userId,
      provider: pending.provider,
      workspaceId: pending.workspaceId,
      scopes: pending.scopes,
      token: this.vault.encrypt(accessToken),
      ...(refreshToken ? { refreshToken: this.vault.encrypt(refreshToken) } : {}),
      ...(expiresAt ? { expiresAt } : {}),
    });
  }

  /** Decrypt an access token for an internal caller; never expose via API/tools. */
  getAccessToken(userId: string, provider: string): string | undefined {
    const encrypted = this.store.getEncryptedToken(userId, provider).access;
    return encrypted ? this.vault.decrypt(encrypted) : undefined;
  }
}
