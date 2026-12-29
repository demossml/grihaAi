/**
 * Telegram-native invitation flow.
 *
 * - Owner sends /invite in the bot DM → gets a single-use Grisha invite code
 *   (default TTL 24h) plus a PWA link `GRIHA_APP_URL/app/#invite=<code>`.
 * - Invitee opens the PWA link in a browser (no Telegram required), enters the
 *   code and their name and is registered immediately via /auth/invite/claim.
 * - The same code also works through the bot: `/start inv_<CODE>` or
 *   `/register <CODE>` registers the user AND grants bot ACL access.
 */
import { canGrantRole } from "@griha/secretary-core";
import type { SecretaryStore } from "@griha/secretary-data";
import type { UserRole } from "../../types/users.js";
import type { UsersService } from "../UsersService.js";

export type InviteRole = "admin" | "member";

const ROLE_ALIASES: Record<string, InviteRole> = {
  admin: "admin",
  админ: "admin",
  администратор: "admin",
  user: "member",
  пользователь: "member",
  member: "member",
  участник: "member",
};

const ROLE_LABELS: Record<InviteRole, string> = {
  admin: "Администратор",
  member: "Пользователь",
};

const SECRETARY_ROLE_LABELS: Record<string, string> = {
  owner: "Владелец",
  admin: "Администратор",
  employee: "Сотрудник",
  member: "Пользователь",
  viewer: "Только чтение",
};

const DEFAULT_ROLE: InviteRole = "member";
const DEFAULT_TTL_HOURS = 24;
const MAX_TTL_HOURS = 24 * 30;

export const INVITE_USAGE = [
  "Как пригласить в Гришу: /invite [роль] [часов]",
  "Роли: user (по умолчанию), admin.",
  "Срок: 1–720 часов, по умолчанию 24 (1 день).",
  "Примеры: /invite · /invite admin 2 · /invite user 24",
].join("\n");

export type ParsedInviteCommand =
  | { kind: "create"; role: InviteRole; ttlHours: number }
  | { kind: "help"; text: string };

export interface TelegramInviteDeps {
  openStore: () => SecretaryStore;
  users: Pick<UsersService, "get" | "add">;
  pwaEnabled: boolean;
  appBaseUrl?: string;
}

export interface TelegramInviteActor {
  userId: string;
  displayName?: string;
}

const BLOCKED_REPLY = "Ваш доступ к Грише заблокирован. Обратитесь к владельцу.";
const INVALID_INVITE_REPLY =
  "Код приглашения недействителен, истёк или уже использован. Попросите владельца создать новый: он отправит ссылку или код.";

export function parseInviteCommand(args: string): ParsedInviteCommand {
  const tokens = args.trim().split(/\s+/).filter(Boolean);
  let role: InviteRole = DEFAULT_ROLE;
  let ttlHours = DEFAULT_TTL_HOURS;
  let sawRole = false;
  let sawTtl = false;
  for (const token of tokens) {
    const normalized = token.toLowerCase();
    if (!sawRole && Object.hasOwn(ROLE_ALIASES, normalized)) {
      role = ROLE_ALIASES[normalized]!;
      sawRole = true;
      continue;
    }
    if (!sawTtl && /^\d+$/.test(normalized)) {
      ttlHours = Number(normalized);
      sawTtl = true;
      continue;
    }
    return { kind: "help", text: INVITE_USAGE };
  }
  if (ttlHours < 1 || ttlHours > MAX_TTL_HOURS) return { kind: "help", text: INVITE_USAGE };
  return { kind: "create", role, ttlHours };
}

/** Public PWA URL: GRIHA_APP_URL may be an origin (https://host) or already include /app. */
export function buildPwaAppUrl(appBaseUrl: string | undefined): string | null {
  const raw = (appBaseUrl ?? "").trim().replace(/\/+$/, "");
  if (!raw) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.pathname === "" || parsed.pathname === "/") return `${parsed.origin}/app/`;
  if (/\/app$/i.test(parsed.pathname)) return `${parsed.origin}${parsed.pathname}/`;
  return `${raw}/`;
}

export function buildPwaInviteUrl(appBaseUrl: string | undefined, code: string): string | null {
  const url = buildPwaAppUrl(appBaseUrl);
  if (!url) return null;
  const hashIndex = url.indexOf("#");
  const base = hashIndex >= 0 ? url.slice(0, hashIndex) : url;
  return `${base}#invite=${encodeURIComponent(code)}`;
}

function pwaAccessLine(store: SecretaryStore, userId: string, deps: TelegramInviteDeps): string | null {
  if (!deps.pwaEnabled) return null;
  const url = buildPwaAppUrl(deps.appBaseUrl);
  if (!url) return null;
  const pair = store.createPairCode(userId);
  return `Веб-кабинет (необязательно): ${url} — одноразовый код: ${pair.code} (действует 5 минут).`;
}

/** Owner command: create a single-use Grisha invite and return the PWA link + code. */
export async function handleTelegramInviteCommand(
  deps: TelegramInviteDeps,
  args: string,
  actor: TelegramInviteActor,
): Promise<string> {
  const parsed = parseInviteCommand(args);
  if (parsed.kind === "help") return parsed.text;
  let store: SecretaryStore | null = null;
  try {
    store = deps.openStore();
    const owner = store.ensureOwner(String(actor.userId), actor.displayName?.trim() || "Owner");
    if (!canGrantRole(owner.role, parsed.role)) return "Недостаточно прав для этой роли.";
    const invite = store.createInvite({
      tenantId: owner.tenantId,
      createdBy: owner.id,
      role: parsed.role,
      ttlMs: parsed.ttlHours * 3_600_000,
    });
    const link = buildPwaInviteUrl(deps.appBaseUrl, invite.code);
    const lines = [
      "Приглашение в Гришу создано.",
      `Роль: ${ROLE_LABELS[parsed.role]} · действует ${parsed.ttlHours} ч.`,
    ];
    if (link) {
      lines.push(`Ссылка: ${link}`);
      lines.push(`Код: ${invite.code}`);
      lines.push("Отправьте ссылку и код человеку: он откроет её в браузере, укажет имя и сразу войдёт.");
    } else {
      lines.push(`Код: ${invite.code}`);
      lines.push("Отправьте человеку код и адрес приложения: он введёт код, укажет имя и войдёт.");
    }
    lines.push("Код одноразовый. Другие роли и срок: /invite [user|admin] [часов].");
    return lines.join("\n");
  } catch (error) {
    return `Не удалось создать приглашение: ${error instanceof Error ? error.message : String(error)}`;
  } finally {
    store?.close();
  }
}

/** Invitee flow through the bot: /start inv_<CODE> or /register <CODE>. No open registration. */
export async function handleTelegramJoinCommand(
  deps: TelegramInviteDeps,
  rawCode: string,
  actor: TelegramInviteActor,
): Promise<string> {
  const telegramId = String(actor.userId);
  const displayName = actor.displayName?.trim() || "User";
  const code = rawCode.trim();
  const existingBotUser = await deps.users.get(telegramId);
  if (existingBotUser?.role === "blocked") return BLOCKED_REPLY;

  let store: SecretaryStore | null = null;
  try {
    store = deps.openStore();
    let user = store.getUserByTelegramId(telegramId);
    let joinedNow = false;
    let claimedInvite: { id: string; tenantId: string; role: string; valid: boolean; spaceId?: string } | null = null;
    if (!user) {
      if (!code) {
        return [
          "Чтобы войти в Гришу, нужен одноразовый код приглашения от владельца.",
          "Отправьте: /register КОД — или откройте ссылку-приглашение в браузере.",
        ].join("\n");
      }
      claimedInvite = store.peekInvite(code);
      if (!claimedInvite?.valid) return INVALID_INVITE_REPLY;
      user = store.redeemInvite(code, telegramId, displayName);
      if (!user) return INVALID_INVITE_REPLY;
      joinedNow = true;
      try {
        store.notifyInviteClaimed({
          tenantId: user.tenantId,
          userId: user.id,
          ...(user.displayName ? { displayName: user.displayName } : {}),
          ...(claimedInvite.id ? { inviteId: claimedInvite.id } : {}),
          ...(claimedInvite.spaceId ? { spaceId: claimedInvite.spaceId } : {}),
          ...(deps.appBaseUrl ? { appBaseUrl: deps.appBaseUrl } : {}),
        });
      } catch {
        // Notification is best effort: the member already joined.
      }
    }

    if (!existingBotUser) {
      const botRole: UserRole = user.role === "admin" ? "admin" : "user";
      await deps.users.add({
        id: telegramId,
        displayName,
        role: botRole,
        note: "Grisha invite",
        actorId: "invite",
      });
    }

    const lines = [
      joinedNow ? "Добро пожаловать в Гришу! Вы добавлены." : "Вы уже в Грише.",
      `Роль: ${SECRETARY_ROLE_LABELS[user.role] ?? user.role}.`,
      "Можно писать сюда прямо сейчас — Гриша ответит в этом чате.",
    ];
    const pwaLine = pwaAccessLine(store, user.id, deps);
    if (pwaLine) lines.push(pwaLine);
    return lines.join("\n");
  } catch (error) {
    return `Не удалось войти: ${error instanceof Error ? error.message : String(error)}`;
  } finally {
    store?.close();
  }
}
