import { Api, TelegramClient } from "teleproto";
import { StringSession } from "teleproto/sessions/index.js";
import { TGCLI_SETUP_GUIDE_RU } from "./guide.js";
import {
  TGCLI_SECRET_API_HASH,
  TGCLI_SECRET_API_ID,
  TGCLI_SECRET_AUTH_STATE,
  TGCLI_SECRET_SESSION,
  type TgCliChat,
  type TgCliClient,
  type TgCliClientFactory,
  type TgCliCredentials,
  type TgCliErrorResult,
  type TgCliMessage,
  type TgCliPendingAuth,
  type TgCliResult,
  type TgCliSearchResult,
  type TgCliSecretStore,
  type TgCliUser,
  isRecord,
} from "./types.js";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 200;
const AUTH_TTL_MS = 10 * 60_000;
const SEND_PACING_MS = 700;
const lastSendAt = new Map<string, number>();
const floodBlockedUntil = new Map<string, number>();

class TgCliError extends Error {
  readonly code: string;
  readonly hint?: string;

  constructor(code: string, message: string, hint?: string) {
    super(message);
    this.name = "TgCliError";
    this.code = code;
    this.hint = hint;
  }
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : value === undefined || value === null ? "" : String(value);
}

function clampLimit(value: unknown, fallback = DEFAULT_LIMIT): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.min(MAX_LIMIT, Math.max(1, Math.floor(parsed)));
}

function normalizePhone(value: unknown): string {
  const raw = asString(value).trim();
  const compact = raw.replace(/[\s().-]/g, "");
  const withPlus = compact.startsWith("+") ? compact : `+${compact}`;
  if (!/^\+\d{7,15}$/.test(withPlus)) {
    throw new TgCliError("tgcli_phone_invalid", "Номер должен быть в международном формате, например +79991234567");
  }
  return withPlus;
}

function parseApiId(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number(asString(value).trim());
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new TgCliError("tgcli_api_id_invalid", "api_id должен быть положительным целым числом");
  }
  return parsed;
}

function resolveInputSecret(value: unknown, store: TgCliSecretStore): string | undefined {
  const raw = asString(value).trim();
  if (!raw) return undefined;
  if (raw.startsWith("secret:")) {
    const name = raw.slice("secret:".length).trim();
    const resolved = store.get(name);
    if (resolved === undefined) throw new TgCliError("secret_not_found", `Секрет не найден: ${name}`);
    return resolved;
  }
  return raw;
}

function readStoredNumber(name: string, store: TgCliSecretStore): number | undefined {
  const raw = store.get(name);
  if (!raw) return undefined;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
}

function rpcErrorCode(error: unknown): string | undefined {
  if (!isRecord(error) && !(error instanceof Error)) return undefined;
  const withCode = error as { errorMessage?: unknown; message?: unknown };
  const raw = typeof withCode.errorMessage === "string" ? withCode.errorMessage : typeof withCode.message === "string" ? withCode.message : "";
  const match = /(?:^|\s)([A-Z][A-Z0-9_]+)(?:$|\s|[:(])/.exec(raw);
  return match?.[1];
}

function errorResult(error: unknown, fallback: string): TgCliErrorResult {
  if (error instanceof TgCliError) {
    return {
      ok: false,
      error: error.code,
      message: error.message,
      ...(error.hint ? { hint: error.hint } : {}),
    };
  }
  const rpc = rpcErrorCode(error);
  const message = error instanceof Error ? error.message : String(error);
  if (rpc === "PHONE_CODE_INVALID") return { ok: false, error: "tgcli_code_invalid", message: "Неверный код подтверждения" };
  if (rpc === "PHONE_CODE_EXPIRED") return { ok: false, error: "tgcli_code_expired", message: "Код подтверждения истёк" };
  if (rpc === "PHONE_NUMBER_INVALID") return { ok: false, error: "tgcli_phone_invalid", message: "Telegram не принял номер телефона" };
  if (rpc === "API_ID_INVALID" || rpc === "API_ID_PUBLISHED_FLOOD") return { ok: false, error: "tgcli_api_invalid", message: "Telegram не принял api_id/api_hash" };
  if (rpc === "PASSWORD_HASH_INVALID") return { ok: false, error: "tgcli_password_invalid", message: "Неверный пароль 2FA" };
  if (rpc === "AUTH_KEY_UNREGISTERED" || rpc === "AUTH_KEY_INVALID") return { ok: false, error: "tgcli_session_invalid", message: "Сессия Telegram CLI недействительна" };
  if (rpc?.startsWith("FLOOD_WAIT")) return { ok: false, error: "tgcli_flood_wait", message, hint: "Telegram просит подождать перед повтором." };
  return { ok: false, error: fallback, message };
}

function userFrom(raw: unknown): TgCliUser {
  const record = isRecord(raw) ? raw : {};
  const firstName = asString(record.firstName).trim();
  const lastName = asString(record.lastName).trim();
  const username = asString(record.username).trim();
  const id = asString(record.id);
  const name = [firstName, lastName].filter(Boolean).join(" ") || username || id || "Telegram user";
  return {
    id,
    name,
    ...(firstName ? { firstName } : {}),
    ...(lastName ? { lastName } : {}),
    ...(username ? { username } : {}),
  };
}

function entityName(entity: unknown): string {
  if (entity instanceof Api.User) {
    return [entity.firstName, entity.lastName].filter(Boolean).join(" ") || entity.username || entity.id.toString();
  }
  if (entity instanceof Api.Chat) return entity.title;
  if (entity instanceof Api.Channel) return entity.title;
  if (isRecord(entity)) {
    const title = asString(entity.title).trim();
    if (title) return title;
    const first = asString(entity.firstName).trim();
    const last = asString(entity.lastName).trim();
    const name = [first, last].filter(Boolean).join(" ");
    if (name) return name;
    if (typeof entity.username === "string" && entity.username) return entity.username;
  }
  return "Unknown";
}

function entityId(entity: unknown): string {
  if (isRecord(entity) && entity.id !== undefined && entity.id !== null) return String(entity.id);
  return "";
}

function chatType(entity: unknown): TgCliChat["type"] {
  if (entity instanceof Api.User) return "user";
  if (entity instanceof Api.Chat) return "group";
  if (entity instanceof Api.Channel) return entity.megagroup ? "supergroup" : "channel";
  if (isRecord(entity)) {
    if (entity.megagroup === true) return "supergroup";
    if (entity.title !== undefined) return "group";
    if (entity.firstName !== undefined || entity.username !== undefined) return "user";
  }
  return "unknown";
}

function messageFrom(raw: unknown): TgCliMessage {
  const msg = isRecord(raw) ? raw : {};
  const senderRaw = msg.sender;
  let sender = "Unknown";
  if (senderRaw instanceof Api.User) {
    sender = [senderRaw.firstName, senderRaw.lastName].filter(Boolean).join(" ") || senderRaw.username || "Unknown";
  } else if (senderRaw instanceof Api.Chat || senderRaw instanceof Api.Channel) {
    sender = senderRaw.title;
  } else if (isRecord(senderRaw)) {
    sender = entityName(senderRaw);
  }
  const dateRaw = typeof msg.date === "number" ? msg.date : Number(msg.date);
  return {
    id: Number(msg.id ?? 0),
    date: Number.isFinite(dateRaw) && dateRaw > 0 ? new Date(dateRaw * 1000).toISOString().slice(0, 16).replace("T", " ") : "",
    sender,
    text: typeof msg.message === "string" && msg.message ? msg.message : "[media/other]",
  };
}

function peerIdFrom(peer: unknown): string {
  if (peer instanceof Api.PeerUser) return peer.userId.toString();
  if (peer instanceof Api.PeerChat) return peer.chatId.toString();
  if (peer instanceof Api.PeerChannel) return peer.channelId.toString();
  if (isRecord(peer)) {
    if (peer.userId !== undefined) return String(peer.userId);
    if (peer.chatId !== undefined) return String(peer.chatId);
    if (peer.channelId !== undefined) return String(peer.channelId);
  }
  return "";
}

function chatMapFromSearchResult(result: Record<string, unknown>): Map<string, string> {
  const map = new Map<string, string>();
  if (Array.isArray(result.chats)) {
    for (const chat of result.chats) {
      if (isRecord(chat) && chat.id !== undefined) {
        map.set(String(chat.id), asString(chat.title) || String(chat.id));
      }
    }
  }
  if (Array.isArray(result.users)) {
    for (const user of result.users) {
      if (isRecord(user) && user.id !== undefined) {
        map.set(String(user.id), entityName(user));
      }
    }
  }
  return map;
}

function defaultClientFactory(input: { apiId: number; apiHash: string; session: string }): TgCliClient {
  const client = new TelegramClient(new StringSession(input.session), input.apiId, input.apiHash, {
    connectionRetries: 3,
  });
  return client as unknown as TgCliClient;
}

export interface CreateTgCliServiceOptions {
  store: TgCliSecretStore;
  clientFactory?: TgCliClientFactory;
  now?: () => Date;
}

export interface TgCliAuthStartInput {
  apiId: number | string;
  apiHash?: string;
  apiHashSecretRef?: string;
  phoneNumber: string;
}

export interface TgCliAuthCodeInput {
  code: string;
}

export interface TgCliAuthPasswordInput {
  password: string;
}

export interface TgCliChatsInput {
  archived?: boolean;
  limit?: number;
}

export interface TgCliMessagesInput {
  chat: string;
  limit?: number;
}

export interface TgCliSearchInput {
  query: string;
  chat?: string;
  global?: boolean;
  limit?: number;
}

export interface TgCliSendInput {
  chat: string;
  message: string;
}

export interface TgCliService {
  status(): Promise<TgCliResult<Record<string, unknown>>>;
  authStart(input: TgCliAuthStartInput): Promise<TgCliResult<Record<string, unknown>>>;
  authCode(input: TgCliAuthCodeInput): Promise<TgCliResult<Record<string, unknown>>>;
  authPassword(input: TgCliAuthPasswordInput): Promise<TgCliResult<Record<string, unknown>>>;
  logout(): Promise<TgCliResult<Record<string, unknown>>>;
  chats(input?: TgCliChatsInput): Promise<TgCliResult<{ chats: TgCliChat[]; count: number }>>;
  messages(input: TgCliMessagesInput): Promise<TgCliResult<{ messages: TgCliMessage[]; count: number }>>;
  search(input: TgCliSearchInput): Promise<TgCliResult<{ results: TgCliSearchResult[]; count: number }>>;
  send(input: TgCliSendInput): Promise<TgCliResult<{ success: boolean; messageId: number; chatId: string; text: string }>>;
}

export function createTgCliService(options: CreateTgCliServiceOptions): TgCliService {
  const store = options.store;
  const clientFactory = options.clientFactory ?? defaultClientFactory;
  const now = options.now ?? (() => new Date());

  const pendingKey = TGCLI_SECRET_AUTH_STATE;

  function savePending(pending: TgCliPendingAuth): void {
    store.set(pendingKey, JSON.stringify(pending), { hint: "Telegram CLI (tgcli) pending auth (internal)" });
  }

  function readPending(): TgCliPendingAuth | undefined {
    const raw = store.get(pendingKey);
    if (!raw) return undefined;
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!isRecord(parsed)) return undefined;
      if (parsed.stage !== "code" && parsed.stage !== "password") return undefined;
      if (typeof parsed.apiId !== "number" || typeof parsed.apiHash !== "string") return undefined;
      if (typeof parsed.phoneNumber !== "string" || typeof parsed.session !== "string") return undefined;
      if (typeof parsed.createdAt !== "string" || typeof parsed.expiresAt !== "string") return undefined;
      return parsed as unknown as TgCliPendingAuth;
    } catch {
      return undefined;
    }
  }

  function requirePending(): TgCliPendingAuth {
    const pending = readPending();
    if (!pending) {
      throw new TgCliError("tgcli_auth_not_started", "Авторизация Telegram CLI не начата", "Начни с tgcli_auth_start: api_id, api_hash и номер телефона.");
    }
    if (Date.parse(pending.expiresAt) <= now().getTime()) {
      store.delete(pendingKey);
      throw new TgCliError("tgcli_auth_expired", "Сессия авторизации истекла", "Запусти авторизацию заново через tgcli_auth_start.");
    }
    return pending;
  }

  function storedCredentials(): TgCliCredentials | undefined {
    const apiId = readStoredNumber(TGCLI_SECRET_API_ID, store);
    const apiHash = store.get(TGCLI_SECRET_API_HASH)?.trim();
    return apiId && apiHash ? { apiId, apiHash } : undefined;
  }

  async function withAuthorized<T>(fn: (client: TgCliClient, credentials: TgCliCredentials) => Promise<T>): Promise<T> {
    const credentials = storedCredentials();
    if (!credentials) {
      throw new TgCliError(
        "tgcli_not_configured",
        "Telegram CLI не настроен",
        "Попроси пользователя прислать api_id, api_hash и номер телефона в чат и вызови tgcli_auth_start.",
      );
    }
    const session = store.get(TGCLI_SECRET_SESSION);
    if (!session) {
      throw new TgCliError(
        "tgcli_not_authorized",
        "Telegram CLI не авторизован",
        "Попроси пользователя пройти подключение через tgcli_auth_start.",
      );
    }
    const client = clientFactory({ ...credentials, session });
    await client.connect();
    try {
      if (!(await client.checkAuthorization())) {
        throw new TgCliError(
          "tgcli_session_invalid",
          "Сессия Telegram CLI недействительна",
          "Попроси пользователя повторить подключение Telegram CLI.",
        );
      }
      return await fn(client, credentials);
    } finally {
      await client.disconnect().catch(() => undefined);
    }
  }

  async function status(): Promise<TgCliResult<Record<string, unknown>>> {
    try {
      const pending = readPending();
      if (pending) {
        if (Date.parse(pending.expiresAt) <= now().getTime()) {
          store.delete(pendingKey);
        } else {
          return {
            ok: true,
            configured: Boolean(storedCredentials()),
            authorized: false,
            state: pending.stage === "password" ? "password_required" : "code_required",
            ...(pending.stage === "password" && pending.passwordHint ? { passwordHint: pending.passwordHint } : {}),
            hint: pending.stage === "password"
              ? "Нужен пароль 2FA. Попроси пользователя прислать его в чат и вызови tgcli_auth_password."
              : "Нужен код подтверждения из Telegram. Попроси пользователя прислать его в чат и вызови tgcli_auth_code.",
          };
        }
      }
      const credentials = storedCredentials();
      const session = store.get(TGCLI_SECRET_SESSION);
      if (!credentials || !session) {
        return {
          ok: true,
          configured: Boolean(credentials),
          authorized: false,
          state: "unconfigured",
          hint: "Telegram CLI не подключён. Покажи пользователю пошаговую инструкцию ниже и попроси прислать api_id, api_hash и телефон в чат.",
          setupGuide: TGCLI_SETUP_GUIDE_RU,
        };
      }
      const client = clientFactory({ ...credentials, session });
      await client.connect();
      try {
        const authorized = await client.checkAuthorization();
        if (!authorized) {
          return {
            ok: true,
            configured: true,
            authorized: false,
            state: "session_invalid",
            hint: "Сессия Telegram CLI истекла. Попроси пользователя повторить подключение.",
          };
        }
        const me = userFrom(await client.getMe());
        return { ok: true, configured: true, authorized: true, state: "authorized", user: me };
      } finally {
        await client.disconnect().catch(() => undefined);
      }
    } catch (error) {
      return errorResult(error, "tgcli_status_failed");
    }
  }

  async function authStart(input: TgCliAuthStartInput): Promise<TgCliResult<Record<string, unknown>>> {
    try {
      const apiId = parseApiId(input.apiId);
      const apiHashSource = input.apiHashSecretRef ?? input.apiHash;
      const apiHash = resolveInputSecret(apiHashSource, store)?.trim();
      if (!apiHash || apiHash.length < 8) {
        throw new TgCliError("tgcli_api_hash_invalid", "api_hash не указан или слишком короткий");
      }
      const phoneNumber = normalizePhone(input.phoneNumber);
      const client = clientFactory({ apiId, apiHash, session: "" });
      await client.connect();
      try {
        const sent = await client.sendCode({ apiId, apiHash }, phoneNumber);
        const session = client.session.save();
        const createdAt = now().toISOString();
        const pending: TgCliPendingAuth = {
          stage: "code",
          apiId,
          apiHash,
          phoneNumber,
          phoneCodeHash: sent.phoneCodeHash,
          session,
          isCodeViaApp: sent.isCodeViaApp,
          createdAt,
          expiresAt: new Date(now().getTime() + AUTH_TTL_MS).toISOString(),
        };
        store.set(TGCLI_SECRET_API_ID, String(apiId), { hint: "Telegram CLI api_id (internal)" });
        store.set(TGCLI_SECRET_API_HASH, apiHash, { hint: "Telegram CLI api_hash (internal)" });
        savePending(pending);
        return {
          ok: true,
          state: "code_required",
          phoneNumber,
          isCodeViaApp: sent.isCodeViaApp,
          expiresAt: pending.expiresAt,
          hint: sent.isCodeViaApp
            ? "Код отправлен в Telegram. Попроси пользователя прислать его в чат и вызови tgcli_auth_code."
            : "Код отправлен по SMS. Попроси пользователя прислать его в чат и вызови tgcli_auth_code.",
        };
      } finally {
        await client.disconnect().catch(() => undefined);
      }
    } catch (error) {
      return errorResult(error, "tgcli_auth_start_failed");
    }
  }

  async function authCode(input: TgCliAuthCodeInput): Promise<TgCliResult<Record<string, unknown>>> {
    try {
      const pending = requirePending();
      if (pending.stage !== "code") {
        throw new TgCliError("tgcli_password_required", "Сначала нужен пароль 2FA", "Вызови tgcli_auth_password.");
      }
      const code = asString(input.code).trim().replace(/\s+/g, "");
      if (!code) throw new TgCliError("tgcli_code_invalid", "Код подтверждения не указан");
      const client = clientFactory({ apiId: pending.apiId, apiHash: pending.apiHash, session: pending.session });
      await client.connect();
      try {
        const result = await client.invoke(
          new Api.auth.SignIn({
            phoneNumber: pending.phoneNumber,
            phoneCodeHash: pending.phoneCodeHash ?? "",
            phoneCode: code,
          }),
        );
        if (result instanceof Api.auth.AuthorizationSignUpRequired) {
          throw new TgCliError(
            "tgcli_signup_required",
            "Для этого номера в Telegram ещё нет аккаунта — автоматическая регистрация не поддерживается",
          );
        }
        const session = client.session.save();
        const rawUser = isRecord(result) ? result.user : undefined;
        store.set(TGCLI_SECRET_SESSION, session, { hint: "Telegram CLI session (internal)" });
        store.delete(pendingKey);
        return { ok: true, state: "authorized", user: userFrom(rawUser) };
      } catch (error) {
        if (error instanceof TgCliError) throw error;
        const rpc = rpcErrorCode(error);
        if (rpc === "SESSION_PASSWORD_NEEDED") {
          const updated: TgCliPendingAuth = {
            ...pending,
            stage: "password",
            session: client.session.save(),
          };
          savePending(updated);
          return {
            ok: true,
            state: "password_required",
            hint: "На аккаунте включён пароль 2FA. Попроси пользователя прислать пароль в чат и вызови tgcli_auth_password.",
          };
        }
        throw error;
      } finally {
        await client.disconnect().catch(() => undefined);
      }
    } catch (error) {
      return errorResult(error, "tgcli_auth_code_failed");
    }
  }

  async function authPassword(input: TgCliAuthPasswordInput): Promise<TgCliResult<Record<string, unknown>>> {
    try {
      const pending = requirePending();
      if (pending.stage !== "password") {
        throw new TgCliError("tgcli_code_required", "Сначала нужен код подтверждения", "Вызови tgcli_auth_code.");
      }
      const password = resolveInputSecret(input.password, store);
      if (!password) throw new TgCliError("tgcli_password_invalid", "Пароль 2FA не указан");
      const client = clientFactory({ apiId: pending.apiId, apiHash: pending.apiHash, session: pending.session });
      await client.connect();
      try {
        const result = await client.signInWithPassword(
          { apiId: pending.apiId, apiHash: pending.apiHash },
          {
            password: async () => password,
            onError: async (error) => {
              throw error;
            },
          },
        );
        const session = client.session.save();
        store.set(TGCLI_SECRET_SESSION, session, { hint: "Telegram CLI session (internal)" });
        store.delete(pendingKey);
        return { ok: true, state: "authorized", user: userFrom(result) };
      } finally {
        await client.disconnect().catch(() => undefined);
      }
    } catch (error) {
      return errorResult(error, "tgcli_auth_password_failed");
    }
  }

  async function logout(): Promise<TgCliResult<Record<string, unknown>>> {
    store.delete(TGCLI_SECRET_SESSION);
    store.delete(pendingKey);
    return { ok: true, loggedOut: true };
  }

  async function chats(input: TgCliChatsInput = {}): Promise<TgCliResult<{ chats: TgCliChat[]; count: number }>> {
    try {
      const list = await withAuthorized(async (client) => {
        const dialogs = await client.getDialogs({ limit: clampLimit(input.limit, 100) });
        const result: TgCliChat[] = [];
        for (const raw of dialogs) {
          if (!isRecord(raw)) continue;
          if (!input.archived && raw.archived === true) continue;
          const entity = raw.entity;
          const name = entityName(entity) || asString(raw.title) || "Unknown";
          const chat: TgCliChat = {
            id: entityId(entity),
            name,
            type: chatType(entity),
            unread: typeof raw.unreadCount === "number" ? raw.unreadCount : 0,
          };
          result.push(chat);
        }
        return result;
      });
      return { ok: true, chats: list, count: list.length };
    } catch (error) {
      return errorResult(error, "tgcli_chats_failed");
    }
  }

  async function messages(input: TgCliMessagesInput): Promise<TgCliResult<{ messages: TgCliMessage[]; count: number }>> {
    try {
      const chat = asString(input.chat).trim();
      if (!chat) throw new TgCliError("validation_error", "Параметр chat обязателен");
      const limit = clampLimit(input.limit);
      const result = await withAuthorized(async (client) => {
        const entity = await client.getEntity(chat);
        const rawMessages = await client.getMessages(entity, { limit });
        return rawMessages.map(messageFrom).reverse();
      });
      return { ok: true, messages: result, count: result.length };
    } catch (error) {
      return errorResult(error, "tgcli_messages_failed");
    }
  }

  async function search(input: TgCliSearchInput): Promise<TgCliResult<{ results: TgCliSearchResult[]; count: number }>> {
    try {
      const query = asString(input.query).trim();
      if (!query) throw new TgCliError("validation_error", "Параметр query обязателен");
      const limit = clampLimit(input.limit);
      const chat = asString(input.chat).trim();
      const results = await withAuthorized(async (client) => {
        const out: TgCliSearchResult[] = [];
        if (chat) {
          const entity = await client.getEntity(chat);
          const rawMessages = await client.getMessages(entity, { search: query, limit });
          const chatName = entityName(entity);
          const chatId = entityId(entity);
          for (const raw of rawMessages) {
            const msg = messageFrom(raw);
            out.push({
              chatId,
              chatName,
              messageId: msg.id,
              date: msg.date,
              text: msg.text,
            });
          }
          return out;
        }
        const result = await client.invoke(
          new Api.messages.SearchGlobal({
            q: query,
            filter: new Api.InputMessagesFilterEmpty(),
            minDate: 0,
            maxDate: 0,
            offsetRate: 0,
            offsetPeer: new Api.InputPeerEmpty(),
            offsetId: 0,
            limit,
          }),
        );
        if (!isRecord(result)) return out;
        const chatsMap = chatMapFromSearchResult(result);
        const rawMessages = Array.isArray(result.messages) ? result.messages : [];
        for (const raw of rawMessages) {
          if (!(raw instanceof Api.Message) && !isRecord(raw)) continue;
          const msg = messageFrom(raw);
          const peerId = isRecord(raw) ? peerIdFrom(raw.peerId) : "";
          out.push({
            chatId: peerId,
            chatName: chatsMap.get(peerId) || "Unknown",
            messageId: msg.id,
            date: msg.date,
            text: msg.text,
          });
        }
        return out;
      });
      return { ok: true, results, count: results.length };
    } catch (error) {
      return errorResult(error, "tgcli_search_failed");
    }
  }

  async function send(input: TgCliSendInput): Promise<TgCliResult<{ success: boolean; messageId: number; chatId: string; text: string }>> {
    try {
      const chat = asString(input.chat).trim();
      const message = asString(input.message);
      if (!chat) throw new TgCliError("validation_error", "Параметр chat обязателен");
      if (!message.trim()) throw new TgCliError("validation_error", "Параметр message обязателен");
      const pacingKey = `${store.get(TGCLI_SECRET_API_ID) ?? ""}:${(store.get(TGCLI_SECRET_SESSION) ?? "").slice(0, 24)}`;
      const blockedUntil = floodBlockedUntil.get(pacingKey) ?? 0;
      if (blockedUntil > Date.now()) {
        return {
          ok: false,
          error: "tgcli_flood_wait",
          message: `Telegram попросил подождать ещё ${Math.ceil((blockedUntil - Date.now()) / 1000)} сек.`,
          hint: "Повтори отправку позже; не спамь одинаковыми сообщениями.",
        };
      }
      const paceWait = Math.max(0, SEND_PACING_MS - (Date.now() - (lastSendAt.get(pacingKey) ?? 0)));
      if (paceWait > 0) {
        const { promise, resolve } = Promise.withResolvers<void>();
        setTimeout(resolve, paceWait + Math.floor(Math.random() * 250));
        await promise;
      }
      lastSendAt.set(pacingKey, Date.now());
      const result = await withAuthorized(async (client) => {
        const entity = await client.getEntity(chat);
        const sent = await client.sendMessage(entity, { message });
        return {
          success: true,
          messageId: Number(sent.id ?? 0),
          chatId: entityId(entity),
          text: message,
        };
      });
      return { ok: true, ...result };
    } catch (error) {
      const rpc = rpcErrorCode(error);
      if (rpc?.startsWith("FLOOD_WAIT")) {
        const seconds = Number(rpc.slice("FLOOD_WAIT_".length));
        const pacingKey = `${store.get(TGCLI_SECRET_API_ID) ?? ""}:${(store.get(TGCLI_SECRET_SESSION) ?? "").slice(0, 24)}`;
        if (Number.isFinite(seconds) && seconds > 0) floodBlockedUntil.set(pacingKey, Date.now() + seconds * 1000);
      }
      return errorResult(error, "tgcli_send_failed");
    }
  }

  return { status, authStart, authCode, authPassword, logout, chats, messages, search, send };
}
