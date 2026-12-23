export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export const TGCLI_SECRET_API_ID = "TGCLI_API_ID";
export const TGCLI_SECRET_API_HASH = "TGCLI_API_HASH";
export const TGCLI_SECRET_SESSION = "TGCLI_SESSION";
export const TGCLI_SECRET_AUTH_STATE = "TGCLI_AUTH_STATE";

export interface TgCliSecretStore {
  get(name: string): string | undefined;
  set(name: string, value: string, options?: { hint?: string }): void;
  delete(name: string): boolean;
}

export interface TgCliVaultLike {
  resolveRef(input: { tenantId: string; userId: string; ref: string; targetHost?: string }): string | undefined;
  save(input: {
    tenantId: string;
    userId: string;
    name: string;
    value: string;
    hint?: string;
    usageMode?: "reusable" | "single_use";
  }): unknown;
  delete(tenantId: string, userId: string, name: string): boolean;
}

export interface TgCliCredentials {
  apiId: number;
  apiHash: string;
}

export interface TgCliPendingAuth {
  stage: "code" | "password";
  apiId: number;
  apiHash: string;
  phoneNumber: string;
  phoneCodeHash?: string;
  session: string;
  isCodeViaApp?: boolean;
  passwordHint?: string;
  createdAt: string;
  expiresAt: string;
}

export interface TgCliUser {
  id: string;
  name: string;
  firstName?: string;
  lastName?: string;
  username?: string;
}

export interface TgCliChat {
  id: string;
  name: string;
  type: "user" | "group" | "supergroup" | "channel" | "unknown";
  unread: number;
}

export interface TgCliMessage {
  id: number;
  date: string;
  sender: string;
  text: string;
}

export interface TgCliSearchResult {
  chatId: string;
  chatName: string;
  messageId: number;
  date: string;
  text: string;
}

export interface TgCliErrorResult {
  ok: false;
  error: string;
  message?: string;
  hint?: string;
}

export type TgCliSuccess<T extends object> = { ok: true } & T;
export type TgCliResult<T extends object> = TgCliSuccess<T> | TgCliErrorResult;

export interface TgCliClient {
  connect(): Promise<boolean | void>;
  disconnect(): Promise<void>;
  checkAuthorization(): Promise<boolean>;
  sendCode(
    apiCredentials: TgCliCredentials,
    phoneNumber: string,
    forceSMS?: boolean,
  ): Promise<{ phoneCodeHash: string; isCodeViaApp: boolean }>;
  invoke(request: unknown): Promise<unknown>;
  signInWithPassword(
    apiCredentials: TgCliCredentials,
    authParams: {
      password: (hint?: string) => Promise<string>;
      onError: (err: Error) => Promise<boolean> | boolean | void;
    },
  ): Promise<unknown>;
  getDialogs(params?: { limit?: number }): Promise<Iterable<unknown>>;
  getEntity(chat: string): Promise<unknown>;
  getMessages(entity: unknown, params?: Record<string, unknown>): Promise<Array<Record<string, unknown>>>;
  sendMessage(entity: unknown, params: Record<string, unknown>): Promise<Record<string, unknown>>;
  getMe(inputPeer?: false): Promise<unknown>;
  session: { save(): string };
}

export type TgCliClientFactory = (input: { apiId: number; apiHash: string; session: string }) => TgCliClient;
