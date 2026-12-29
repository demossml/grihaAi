import { randomBytes } from "node:crypto";
import type { ConnectorRecord, User } from "@griha/secretary-core";
import type { SecretaryStore } from "@griha/secretary-data";
import { decryptSecret, encryptSecret, providerKeyAad } from "@griha/providers";
import type { SecretaryAppConfig } from "../config.js";
import { AppError } from "../errors.js";

export interface ConnectorDefinition {
  provider: string;
  title: string;
  description: string;
  scopes: string[];
  authUrl: string;
  tokenUrl: string;
  apiBase?: string;
  clientIdEnv: string;
  clientSecretEnv: string;
  supportsCalendar?: boolean;
  supportsEmail?: boolean;
  mock?: boolean;
}

export const CONNECTOR_DEFINITIONS: Record<string, ConnectorDefinition> = {
  google_calendar: {
    provider: "google_calendar",
    title: "Google Calendar",
    description: "Чтение событий календаря (read-only)",
    scopes: ["https://www.googleapis.com/auth/calendar.readonly"],
    authUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: "https://oauth2.googleapis.com/token",
    apiBase: "https://www.googleapis.com/calendar/v3",
    clientIdEnv: "GRIHA_GOOGLE_CLIENT_ID",
    clientSecretEnv: "GRIHA_GOOGLE_CLIENT_SECRET",
    supportsCalendar: true,
  },
  gmail: {
    provider: "gmail",
    title: "Gmail",
    description: "Сводка последних писем (read-only)",
    scopes: ["https://www.googleapis.com/auth/gmail.readonly"],
    authUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: "https://oauth2.googleapis.com/token",
    apiBase: "https://gmail.googleapis.com/gmail/v1",
    clientIdEnv: "GRIHA_GOOGLE_CLIENT_ID",
    clientSecretEnv: "GRIHA_GOOGLE_CLIENT_SECRET",
    supportsEmail: true,
  },
  mock: {
    provider: "mock",
    title: "Mock OAuth",
    description: "Локальный коннектор для dev/тестов",
    scopes: ["calendar.read", "email.read"],
    authUrl: "/api/app/connectors/mock/authorize",
    tokenUrl: "/api/app/connectors/mock/token",
    apiBase: "https://mock.invalid",
    clientIdEnv: "GRIHA_OAUTH_MOCK",
    clientSecretEnv: "GRIHA_OAUTH_MOCK",
    supportsCalendar: true,
    supportsEmail: true,
    mock: true,
  },
};

export interface ConnectorSummary {
  provider: string;
  title: string;
  description: string;
  configured: boolean;
  connected: boolean;
  status: ConnectorRecord["status"] | "disconnected";
  scopes: string[];
  accountLabel?: string;
  updatedAt?: string;
  supportsCalendar: boolean;
  supportsEmail: boolean;
}

export interface OAuthTokenSet {
  accessToken: string;
  refreshToken?: string;
  expiresIn?: number;
  accountLabel?: string;
}

export interface CalendarEvent {
  id: string;
  title: string;
  start: string;
  end: string;
  location?: string;
  description?: string;
}

export interface EmailSummaryItem {
  id: string;
  subject: string;
  from: string;
  date: string;
}

function isValidEmailTarget(raw: unknown): raw is { id: string } {
  return Boolean(raw) && typeof raw === "object" && "id" in (raw as Record<string, unknown>) && typeof (raw as { id?: unknown }).id === "string";
}

export class ConnectorService {
  private readonly fetchImpl: typeof fetch;
  private readonly env: NodeJS.ProcessEnv;

  constructor(
    private readonly store: SecretaryStore,
    private readonly config: SecretaryAppConfig,
    options: { fetchImpl?: typeof fetch; env?: NodeJS.ProcessEnv; now?: () => Date } = {},
  ) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.env = options.env ?? process.env;
    this.now = options.now ?? (() => new Date());
  }

  private readonly now: () => Date;

  private definition(provider: string): ConnectorDefinition {
    const def = CONNECTOR_DEFINITIONS[provider];
    if (!def) throw new AppError(404, "connector_unknown");
    return def;
  }

  private isConfigured(def: ConnectorDefinition): boolean {
    if (def.mock) return this.env.GRIHA_OAUTH_MOCK === "1";
    return Boolean(this.env[def.clientIdEnv]?.trim() && this.env[def.clientSecretEnv]?.trim());
  }

  private redirectUri(provider: string, origin: string): string {
    const explicit = this.env.GRIHA_OAUTH_REDIRECT_BASE?.trim();
    if (explicit) return `${explicit.replace(/\/+$/, "")}/api/app/connectors/${provider}/callback`;
    if (this.config.appBaseUrl) {
      try {
        return `${new URL(this.config.appBaseUrl).origin}/api/app/connectors/${provider}/callback`;
      } catch {
        /* fallback to request origin */
      }
    }
    return `${origin.replace(/\/+$/, "")}/api/app/connectors/${provider}/callback`;
  }

  private connectorAad(user: User, provider: string): string {
    return providerKeyAad(user.tenantId, user.id, `connector:${provider}`);
  }

  private encrypt(user: User, provider: string, value: string): string {
    return encryptSecret(value, this.config.masterKey, this.connectorAad(user, provider));
  }

  private decrypt(user: User, provider: string, value: string): string {
    return decryptSecret(value, this.config.masterKey, this.connectorAad(user, provider));
  }

  list(user: User): ConnectorSummary[] {
    const connected = new Map(this.store.listConnectors(user.tenantId, user.id).map((item) => [item.provider, item]));
    const definitions = Object.values(CONNECTOR_DEFINITIONS).filter((def) => !def.mock || this.env.GRIHA_OAUTH_MOCK === "1");
    return definitions.map((def) => {
      const record = connected.get(def.provider);
      return {
        provider: def.provider,
        title: def.title,
        description: def.description,
        configured: this.isConfigured(def),
        connected: Boolean(record && record.status === "connected"),
        status: record?.status ?? "disconnected",
        scopes: record?.scopes ?? def.scopes,
        ...(record?.accountLabel ? { accountLabel: record.accountLabel } : {}),
        ...(record?.updatedAt ? { updatedAt: record.updatedAt } : {}),
        supportsCalendar: Boolean(def.supportsCalendar),
        supportsEmail: Boolean(def.supportsEmail),
      };
    });
  }

  start(user: User, provider: string, origin: string): { url: string; state: string; redirectUri: string } {
    const def = this.definition(provider);
    if (!this.isConfigured(def)) throw new AppError(503, "connector_not_configured", { provider });
    const state = randomBytes(24).toString("hex");
    const expiresAt = new Date(this.now().getTime() + 10 * 60_000).toISOString();
    const redirectUri = this.redirectUri(provider, origin);
    this.store.createOAuthState({
      state,
      tenantId: user.tenantId,
      userId: user.id,
      provider,
      scopes: def.scopes,
      expiresAt,
    });
    if (def.mock) {
      return { url: `${redirectUri}?code=mock-code&state=${encodeURIComponent(state)}`, state, redirectUri };
    }
    const params = new URLSearchParams({
      client_id: this.env[def.clientIdEnv]?.trim() ?? "",
      redirect_uri: redirectUri,
      response_type: "code",
      scope: def.scopes.join(" "),
      state,
      access_type: "offline",
      prompt: "consent",
      include_granted_scopes: "true",
    });
    return { url: `${def.authUrl}?${params.toString()}`, state, redirectUri };
  }

  private async exchangeCode(def: ConnectorDefinition, code: string, redirectUri: string): Promise<OAuthTokenSet> {
    if (def.mock) {
      return {
        accessToken: `mock-access-${randomBytes(8).toString("hex")}`,
        refreshToken: `mock-refresh-${randomBytes(8).toString("hex")}`,
        expiresIn: 3600,
        accountLabel: "mock@example.com",
      };
    }
    const body = new URLSearchParams({
      code,
      client_id: this.env[def.clientIdEnv]?.trim() ?? "",
      client_secret: this.env[def.clientSecretEnv]?.trim() ?? "",
      redirect_uri: redirectUri,
      grant_type: "authorization_code",
    });
    let res: Response;
    try {
      res = await this.fetchImpl(def.tokenUrl, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: body.toString(),
      });
    } catch {
      throw new AppError(502, "oauth_token_exchange_failed");
    }
    if (!res.ok) throw new AppError(502, "oauth_token_exchange_failed", { status: res.status });
    let data: unknown;
    try {
      data = await res.json();
    } catch {
      throw new AppError(502, "oauth_token_exchange_invalid");
    }
    if (!data || typeof data !== "object" || !("access_token" in data) || typeof data.access_token !== "string") {
      throw new AppError(502, "oauth_token_exchange_invalid");
    }
    const refreshToken = "refresh_token" in data && typeof data.refresh_token === "string" ? data.refresh_token : undefined;
    const expiresIn = "expires_in" in data && typeof data.expires_in === "number" ? data.expires_in : undefined;
    return {
      accessToken: data.access_token,
      ...(refreshToken ? { refreshToken } : {}),
      ...(expiresIn !== undefined ? { expiresIn } : {}),
      accountLabel: (await this.fetchAccountLabel(def, data.access_token)) ?? def.title,
    };
  }

  /** CON-07: подключённый аккаунт (email/id), а не название провайдера; при недоступности — undefined. */
  private async fetchAccountLabel(def: ConnectorDefinition, accessToken: string): Promise<string | undefined> {
    let url: string;
    let pick: (data: unknown) => unknown;
    if (def.provider === "gmail") {
      url = `${def.apiBase}/users/me/profile`;
      pick = (data) => (data && typeof data === "object" && "emailAddress" in data ? (data as { emailAddress?: unknown }).emailAddress : undefined);
    } else if (def.provider === "google_calendar") {
      url = "https://www.googleapis.com/calendar/v3/users/me/calendarList/primary";
      pick = (data) => (data && typeof data === "object" && "id" in data ? (data as { id?: unknown }).id : undefined);
    } else {
      return undefined;
    }
    try {
      const res = await this.fetchImpl(url, {
        headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
      });
      if (!res.ok) return undefined;
      const data: unknown = await res.json().catch(() => null);
      const value = pick(data);
      return typeof value === "string" && value.trim() ? value.trim() : undefined;
    } catch {
      return undefined;
    }
  }

  private publicConnector(record: ConnectorRecord, def: ConnectorDefinition): Record<string, unknown> {
    return {
      provider: record.provider,
      title: def.title,
      status: record.status,
      scopes: record.scopes,
      ...(record.accountLabel ? { accountLabel: record.accountLabel } : {}),
      ...(record.tokenExpiresAt ? { tokenExpiresAt: record.tokenExpiresAt } : {}),
      updatedAt: record.updatedAt,
    };
  }

  async completeCallback(
    user: User,
    provider: string,
    input: { code?: string; state?: string; error?: string },
    origin: string,
  ): Promise<Record<string, unknown>> {
    const def = this.definition(provider);
    if (input.error) throw new AppError(400, "oauth_denied", { error: input.error });
    if (!input.code || !input.state) throw new AppError(400, "oauth_code_or_state_missing");
    const saved = this.store.consumeOAuthState(input.state);
    if (!saved || saved.tenantId !== user.tenantId || saved.userId !== user.id || saved.provider !== provider) {
      throw new AppError(400, "oauth_state_invalid");
    }
    const tokens = await this.exchangeCode(def, input.code, this.redirectUri(provider, origin));
    const expiresAt =
      tokens.expiresIn !== undefined
        ? new Date(this.now().getTime() + Math.max(0, tokens.expiresIn) * 1000).toISOString()
        : undefined;
    const record = this.store.upsertConnector({
      tenantId: user.tenantId,
      userId: user.id,
      provider,
      status: "connected",
      scopes: def.scopes,
      accessTokenEncrypted: this.encrypt(user, provider, tokens.accessToken),
      ...(tokens.refreshToken
        ? { refreshTokenEncrypted: this.encrypt(user, provider, tokens.refreshToken) }
        : {}),
      ...(expiresAt ? { tokenExpiresAt: expiresAt } : {}),
      ...(tokens.accountLabel ? { accountLabel: tokens.accountLabel } : {}),
    });
    this.store.appendAudit({
      tenantId: user.tenantId,
      userId: user.id,
      action: "connector.connect",
      targetType: "connector",
      targetId: provider,
      meta: { scopes: def.scopes },
    });
    return this.publicConnector(record, def);
  }

  disconnect(user: User, provider: string): boolean {
    this.definition(provider);
    const deleted = this.store.deleteConnector(user.tenantId, user.id, provider);
    if (deleted) {
      this.store.appendAudit({
        tenantId: user.tenantId,
        userId: user.id,
        action: "connector.disconnect",
        targetType: "connector",
        targetId: provider,
      });
    }
    return deleted;
  }

  private async refreshAccessToken(
    user: User,
    provider: string,
    record: ConnectorRecord,
    def: ConnectorDefinition,
  ): Promise<string> {
    if (!record.refreshTokenEncrypted) throw new AppError(409, "connector_refresh_unavailable");
    const refreshToken = this.decrypt(user, provider, record.refreshTokenEncrypted);
    if (def.mock) {
      const accessToken = `mock-access-${randomBytes(8).toString("hex")}`;
      this.store.upsertConnector({
        tenantId: user.tenantId,
        userId: user.id,
        provider,
        status: "connected",
        scopes: record.scopes,
        accessTokenEncrypted: this.encrypt(user, provider, accessToken),
        refreshTokenEncrypted: record.refreshTokenEncrypted,
        tokenExpiresAt: new Date(this.now().getTime() + 3600_000).toISOString(),
        ...(record.accountLabel ? { accountLabel: record.accountLabel } : {}),
      });
      return accessToken;
    }
    const body = new URLSearchParams({
      refresh_token: refreshToken,
      client_id: this.env[def.clientIdEnv]?.trim() ?? "",
      client_secret: this.env[def.clientSecretEnv]?.trim() ?? "",
      grant_type: "refresh_token",
    });
    let res: Response;
    try {
      res = await this.fetchImpl(def.tokenUrl, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: body.toString(),
      });
    } catch {
      throw new AppError(502, "oauth_refresh_failed");
    }
    if (!res.ok) throw new AppError(502, "oauth_refresh_failed", { status: res.status });
    let data: unknown;
    try {
      data = await res.json();
    } catch {
      throw new AppError(502, "oauth_refresh_invalid");
    }
    if (!data || typeof data !== "object" || !("access_token" in data) || typeof data.access_token !== "string") {
      throw new AppError(502, "oauth_refresh_invalid");
    }
    const expiresIn = "expires_in" in data && typeof data.expires_in === "number" ? data.expires_in : undefined;
    const rotatedRefresh =
      "refresh_token" in data && typeof data.refresh_token === "string"
        ? this.encrypt(user, provider, data.refresh_token)
        : record.refreshTokenEncrypted;
    this.store.upsertConnector({
      tenantId: user.tenantId,
      userId: user.id,
      provider,
      status: "connected",
      scopes: record.scopes,
      accessTokenEncrypted: this.encrypt(user, provider, data.access_token),
      refreshTokenEncrypted: rotatedRefresh,
      ...(expiresIn !== undefined
        ? { tokenExpiresAt: new Date(this.now().getTime() + expiresIn * 1000).toISOString() }
        : {}),
      ...(record.accountLabel ? { accountLabel: record.accountLabel } : {}),
    });
    return data.access_token;
  }

  async getAccessToken(user: User, provider: string): Promise<string> {
    const def = this.definition(provider);
    const record = this.store.getConnector(user.tenantId, user.id, provider);
    if (!record || record.status !== "connected") throw new AppError(409, "connector_not_connected", { provider });
    if (!record.accessTokenEncrypted) throw new AppError(409, "connector_token_missing", { provider });
    const expiresAt = record.tokenExpiresAt ? Date.parse(record.tokenExpiresAt) : 0;
    if (expiresAt > 0 && expiresAt <= this.now().getTime() + 30_000 && record.refreshTokenEncrypted) {
      return this.refreshAccessToken(user, provider, record, def);
    }
    return this.decrypt(user, provider, record.accessTokenEncrypted);
  }

  private async authorizedJson(
    user: User,
    provider: string,
    url: string,
  ): Promise<unknown> {
    const def = this.definition(provider);
    const token = await this.getAccessToken(user, provider);
    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      });
    } catch {
      throw new AppError(502, "connector_request_failed", { provider });
    }
    if (res.status === 401) {
      const record = this.store.getConnector(user.tenantId, user.id, provider);
      if (record) {
        const fresh = await this.refreshAccessToken(user, provider, record, def);
        try {
          res = await this.fetchImpl(url, {
            headers: { Authorization: `Bearer ${fresh}`, Accept: "application/json" },
          });
        } catch {
          throw new AppError(502, "connector_request_failed", { provider });
        }
      }
    }
    if (!res.ok) throw new AppError(502, "connector_request_failed", { provider, status: res.status });
    try {
      return await res.json();
    } catch {
      throw new AppError(502, "connector_response_invalid", { provider });
    }
  }

  async calendarEvents(
    user: User,
    input: { provider?: string; from?: string; to?: string; limit?: number } = {},
  ): Promise<{ provider: string; events: CalendarEvent[] }> {
    const provider = input.provider ?? this.findConnectedProvider(user, "supportsCalendar");
    const def = this.definition(provider);
    if (!def.supportsCalendar) throw new AppError(400, "connector_not_calendar", { provider });
    if (def.mock) {
      return {
        provider,
        events: [
          {
            id: "mock-event-1",
            title: "Встреча с командой",
            start: input.from ?? "2026-12-19T10:00:00Z",
            end: input.to ?? "2026-12-19T11:00:00Z",
            location: "Онлайн",
          },
        ],
      };
    }
    const from = input.from ?? new Date(this.now().getTime() - 86_400_000).toISOString();
    const to = input.to ?? new Date(this.now().getTime() + 7 * 86_400_000).toISOString();
    const limit = Math.min(50, Math.max(1, Math.floor(input.limit ?? 10)));
    const params = new URLSearchParams({
      timeMin: from,
      timeMax: to,
      singleEvents: "true",
      orderBy: "startTime",
      maxResults: String(limit),
    });
    const data = await this.authorizedJson(
      user,
      provider,
      `${def.apiBase}/calendars/primary/events?${params.toString()}`,
    );
    if (!data || typeof data !== "object" || !("items" in data) || !Array.isArray(data.items)) {
      return { provider, events: [] };
    }
    const events: CalendarEvent[] = [];
    for (const raw of data.items) {
      if (!raw || typeof raw !== "object") continue;
      const item = raw as Record<string, unknown>;
      const start = item.start && typeof item.start === "object" ? item.start as Record<string, unknown> : {};
      const end = item.end && typeof item.end === "object" ? item.end as Record<string, unknown> : {};
      const startValue = typeof start.dateTime === "string" ? start.dateTime : typeof start.date === "string" ? start.date : "";
      const endValue = typeof end.dateTime === "string" ? end.dateTime : typeof end.date === "string" ? end.date : "";
      if (!startValue || !endValue) continue;
      events.push({
        id: typeof item.id === "string" ? item.id : `event-${events.length}`,
        title: typeof item.summary === "string" ? item.summary : "(без названия)",
        start: startValue,
        end: endValue,
        ...(typeof item.location === "string" ? { location: item.location } : {}),
        ...(typeof item.description === "string" ? { description: item.description } : {}),
      });
    }
    return { provider, events };
  }

  async emailSummary(
    user: User,
    input: { provider?: string; query?: string; limit?: number } = {},
  ): Promise<{ provider: string; messages: EmailSummaryItem[] }> {
    const provider = input.provider ?? this.findConnectedProvider(user, "supportsEmail");
    const def = this.definition(provider);
    if (!def.supportsEmail) throw new AppError(400, "connector_not_email", { provider });
    if (def.mock) {
      return {
        provider,
        messages: [
          { id: "mock-message-1", subject: "Добро пожаловать", from: "noreply@example.com", date: "2026-12-19T09:00:00Z" },
        ],
      };
    }
    const limit = Math.min(10, Math.max(1, Math.floor(input.limit ?? 5)));
    const params = new URLSearchParams({ maxResults: String(limit) });
    if (input.query?.trim()) params.set("q", input.query.trim());
    const listData = await this.authorizedJson(
      user,
      provider,
      `${def.apiBase}/users/me/messages?${params.toString()}`,
    );
    if (!listData || typeof listData !== "object" || !("messages" in listData) || !Array.isArray(listData.messages)) {
      return { provider, messages: [] };
    }
    // CON-08: ограниченно-параллельная загрузка деталей (пул до 4), результат в исходном порядке.
    const targets = listData.messages.slice(0, limit).filter(isValidEmailTarget);
    const messages: EmailSummaryItem[] = new Array<EmailSummaryItem>(targets.length);
    let nextIndex = 0;
    const loadDetail = async (): Promise<void> => {
      for (;;) {
        const index = nextIndex++;
        if (index >= targets.length) return;
        const id = targets[index]!.id;
        const detail = await this.authorizedJson(
          user,
          provider,
          `${def.apiBase}/users/me/messages/${encodeURIComponent(id)}?format=metadata&metadataHeaders=Subject&metadataHeaders=From&metadataHeaders=Date`,
        );
        if (!detail || typeof detail !== "object" || !("payload" in detail)) {
          messages[index] = { id, subject: "(unknown)", from: "", date: "" };
          continue;
        }
        const payload = detail.payload;
        const headers =
          payload && typeof payload === "object" && "headers" in payload && Array.isArray(payload.headers)
            ? payload.headers
            : [];
        const headerMap = new Map<string, string>();
        for (const header of headers) {
          if (header && typeof header === "object" && "name" in header && "value" in header && typeof header.name === "string" && typeof header.value === "string") {
            headerMap.set(header.name.toLowerCase(), header.value);
          }
        }
        messages[index] = {
          id,
          subject: headerMap.get("subject") ?? "(без темы)",
          from: headerMap.get("from") ?? "",
          date: headerMap.get("date") ?? "",
        };
      }
    };
    const workerCount = Math.min(4, targets.length);
    await Promise.all(Array.from({ length: workerCount }, () => loadDetail()));
    return { provider, messages };
  }

  private findConnectedProvider(user: User, feature: "supportsCalendar" | "supportsEmail"): string {
    const records = this.store.listConnectors(user.tenantId, user.id).filter((record) => record.status === "connected");
    for (const record of records) {
      const def = CONNECTOR_DEFINITIONS[record.provider];
      if (def?.[feature]) return record.provider;
    }
    throw new AppError(409, "connector_not_connected", { feature });
  }
}
