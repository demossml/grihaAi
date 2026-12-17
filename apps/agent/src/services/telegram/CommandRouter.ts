import type { TelegramCommand } from "@griha/shared-types";

export interface CommandAccessInput {
  command: TelegramCommand;
  chatType: string;
  chatId: string;
  userId: string;
  /** Only for managed chats; undefined for private. */
  groupConfigured?: boolean;
  aclAllowed?: boolean;
  canManage?: boolean;
  /** When true, management commands require canManage (default true). */
  enforceManagement?: boolean;
}

export interface CommandAccessDecision {
  allowed: boolean;
  reason?: string;
  message?: string;
}

const MANAGEMENT_COMMANDS: Record<string, true> = {
  setup: true,
  groups: true,
  group: true,
  users: true,
  update: true,
  usage: true,
  status: true,
  diagnose: true,
  visibility: true,
  settings: true,
  invite: true,
  managed: true,
};

const ACL_ONLY_COMMANDS: Record<string, true> = {
  new: true,
  cancel: true,
  queue: true,
  rules: true,
  pin: true,
  dashboard: true,
  poll: true,
};

function normalizedBotUsername(botUsername?: string): string | undefined {
  return botUsername ? botUsername.replace(/^@/, "").toLowerCase() : undefined;
}

/**
 * Parse `/cmd`, `/cmd@bot`, `/cmd args`. A command explicitly addressed to
 * another bot is marked `addressedToOther` and must not be executed.
 */
export function parseBotCommand(
  text: string,
  botUsername?: string,
): TelegramCommand | null {
  const match = /^\/([A-Za-z0-9_]+)(?:@([A-Za-z0-9_]+))?(?:\s+([\s\S]*))?$/.exec(text.trim());
  if (!match) return null;
  const rawName = match[1] ?? "";
  const name = rawName.toLowerCase();
  const mention = match[2];
  const args = (match[3] ?? "").trim();
  const self = normalizedBotUsername(botUsername);
  const addressedToOther = Boolean(
    mention && self && mention.toLowerCase() !== self,
  );
  const normalized = addressedToOther
    ? text
    : `/${name}${args ? ` ${args}` : ""}`;
  return { name, args, addressedToOther, normalized };
}

/** Returns normalized command text only when it is safe to dispatch. */
export function normalizeBotCommandText(text: string, botUsername?: string): string {
  const parsed = parseBotCommand(text, botUsername);
  return parsed && !parsed.addressedToOther ? parsed.normalized : text;
}

export function isManagementCommand(name: string): boolean {
  return MANAGEMENT_COMMANDS[name] === true;
}

export function isAclOnlyCommand(name: string): boolean {
  return ACL_ONLY_COMMANDS[name] === true;
}

/**
 * Single command authorization gate. Default behavior (no gate configured in
 * TelegramBridge) is unchanged; production wires this to UsersService and
 * ChatRegistry.
 */
export function authorizeCommand(input: CommandAccessInput): CommandAccessDecision {
  const { command } = input;
  const isPrivate = input.chatType === "private";

  if (command.addressedToOther) {
    return { allowed: false, reason: "other-bot" };
  }

  if (!isPrivate && input.groupConfigured !== true) {
    return {
      allowed: false,
      reason: "group-not-configured",
      message: "Группа ещё не настроена. Настройка — в личном чате с ботом: /setup.",
    };
  }

  if (
    input.enforceManagement !== false &&
    MANAGEMENT_COMMANDS[command.name] === true &&
    input.canManage !== true
  ) {
    return {
      allowed: false,
      reason: "not-manager",
      message: "Недостаточно прав. Нужна роль owner или admin.",
    };
  }

  if (ACL_ONLY_COMMANDS[command.name] === true && input.aclAllowed !== true) {
    return { allowed: false, reason: "acl-denied" };
  }
  return { allowed: true };
}
