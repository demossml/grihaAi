/**
 * Telegram-хендлеры онбординга: my_chat_member → safe_default + DM с кнопками;
 * callback cs:... → пресет/skip/custom/confirm/cancel; custom-текст в DM.
 * Логика пермишенов: canManage ИЛИ original addedByUserId.
 */
import type { InlineButton } from "../../../src/utils/telegram/session-files.js";
import type { ChatSetupService } from "./ChatSetupService.js";
import {
  assertCanConfigureGroup,
  type ChatMemberStatus,
} from "../telegram-bot/chat-auth.js";
import {
  buildConfirmKeyboard,
  buildOnboardingKeyboard,
  buildOnboardingText,
  dedupeByKey,
  describeRules,
  parseCustomRulesText,
  PRESETS,
  type PresetId,
  type PresetRule,
} from "./RulePresets.js";
import { extractPolicyPatch, policyPatchToRules } from "./policy-extraction.js";
import { getScenario } from "../scenarios/registry.js";

export interface MyChatMemberEvent {
  oldStatus: string;
  newStatus: string;
  chat: { id: number; type?: string; title?: string };
  from: { id: number };
}

export type SetupSendMessage = (
  chatId: number,
  text: string,
  extra?: { parseMode?: "HTML"; inlineButtons?: InlineButton[][] },
) => Promise<unknown>;

export interface SetupCallbackContext {
  from?: { id?: number };
  data?: string;
  answerCallbackQuery(text?: string, extra?: { showAlert?: boolean }): Promise<unknown>;
  editMessageText(text: string, extra?: { removeKeyboard?: boolean }): Promise<unknown>;
}

export interface SetupDeps {
  setup: ChatSetupService;
  users: { canManage(userId: string | number): Promise<boolean> };
  sendMessage: SetupSendMessage;
  /** Пакет B: реальный статус actor в чате (getChatMember). Отсутствует → fail closed. */
  getChatMember?: (chatId: string, userId: string) => Promise<ChatMemberStatus>;
}

/** Группа ли это: по chatType записи или по отрицательному chatId. */
function isGroupChat(rec: { chatType?: string } | null | undefined, chatId: string): boolean {
  return rec?.chatType === "group" || rec?.chatType === "supergroup" || chatId.startsWith("-");
}

/** Пакет B: мутирующие действия над ГРУППОЙ требуют creator/administrator. */
async function checkGroupAuthority(
  chatId: string,
  actorId: string,
  rec: { chatType?: string } | null | undefined,
  deps: SetupDeps,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (!isGroupChat(rec, chatId)) return { ok: true };
  if (!deps.getChatMember) {
    return { ok: false, reason: "Не удалось проверить права, попробуйте позже." };
  }
  return assertCanConfigureGroup({
    chatId,
    userId: actorId,
    getChatMember: deps.getChatMember,
    users: deps.users,
  });
}

function wasAddedToChat(event: MyChatMemberEvent): boolean {
  const { oldStatus, newStatus } = event;
  return (
    (oldStatus === "left" || oldStatus === "kicked") &&
    (newStatus === "member" || newStatus === "administrator")
  );
}

/** S2: бот ушёл из чата (left/kicked — kicked покрывает и banned). */
export function isRemovalStatus(newStatus: string): boolean {
  return newStatus === "left" || newStatus === "kicked";
}

/** S2: бота кикнули/выгнали → markArchived (данные НЕ удаляются). */
export async function onChatMemberRemoved(
  event: MyChatMemberEvent,
  deps: { setup: ChatSetupService },
): Promise<void> {
  if (event.chat.type === "private") return;
  await deps.setup.markArchived(String(event.chat.id));
}

/** §4: бота добавили в группу → safe_default + pending + онбординг в группу (и в DM). */
export async function onChatMemberAdded(
  event: MyChatMemberEvent,
  deps: SetupDeps,
): Promise<void> {
  if (!wasAddedToChat(event)) return;
  if (event.chat.type === "private") return; // не для DM

  const chatId = String(event.chat.id);
  const actorId = String(event.from.id);
  const { setup } = deps;

  // P0-2: обновить title (группа могла быть переименована) — best-effort.
  if (event.chat.title !== undefined) {
    try {
      await setup.updateChatMeta(chatId, { title: event.chat.title });
    } catch {
      /* best-effort: не роняем онбординг */
    }
  }

  const existing = await setup.get(chatId);
  if (existing && existing.status === "active") {
    return; // не спамить онбордингом
  }
  if (existing && existing.status === "archived") {
    // Бота удалили и вернули: настройки/правила сохранены, просто реактивация.
    await setup.reactivateFromArchived(chatId);
    console.log(`[chat-setup] chat ${chatId} reactivated from archived — rules preserved`);
    return;
  }

  // Safe defaults немедленно (hard rules чата), статус остаётся pending.
  await setup.applyPreset(chatId, "safe_default", { actorId, silent: true });
  await setup.markPending({
    chatId,
    chatTitle: event.chat.title,
    chatType: event.chat.type ?? "group",
    addedByUserId: actorId,
  });

  // FR-8: группа уже была pending → онбординг уже отправлялся, не спамим дублями.
  if (existing?.status === "pending") {
    console.log(`[chat-setup] chat ${chatId} already pending — onboarding dedupe`);
    return;
  }

  const title = event.chat.title ?? chatId;

  // R-GR-2: онбординг-UI (кнопки пресетов) — ТОЛЬКО в DM. Один короткий fallback
  // в группу — только если DM не доставлен в момент добавления (без кнопок).
  try {
    await deps.sendMessage(Number(actorId), buildOnboardingText(title), {
      parseMode: "HTML",
      inlineButtons: buildOnboardingKeyboard(chatId),
    });
  } catch {
    // DM недоступен (нет /start) — короткая строка в группу, без кнопок пресетов.
    try {
      await deps.sendMessage(
        Number(chatId),
        "Чтобы настроить меня для этой группы, откройте личный чат со мной, нажмите /start и отправьте /setup.",
      );
    } catch {
      /* ignore */
    }
  }
}

function parseCallback(data: string): { chatId: string; action: string; presetId?: string } | null {
  const parts = data.split(":");
  if (parts[0] !== "cs" || parts.length < 3) return null;
  const [, chatId, action, presetId] = parts;
  if (!chatId || !action) return null;
  return { chatId, action, presetId };
}

/** §8: обработка callback cs:... Возвращает true, если callback наш. */
export async function handleSetupCallback(
  data: string,
  ctx: SetupCallbackContext,
  deps: SetupDeps,
): Promise<boolean> {
  const parsed = parseCallback(data);
  if (!parsed) return false;
  const { chatId, action, presetId } = parsed;
  const actorId = String(ctx.from?.id ?? "");

  // Пермишн: canManage ИЛИ original addedByUserId.
  const rec = await deps.setup.get(chatId);
  const allowedByAcl = actorId ? await deps.users.canManage(actorId) : false;
  const isAdder = rec?.addedByUserId === actorId;
  if (!allowedByAcl && !isAdder) {
    await ctx.answerCallbackQuery("Недостаточно прав", { showAlert: true });
    return true;
  }

  // Пакет B: мутирующие действия над группой (p/skip/custom/confirm/cancel) —
  // строгая проверка реального статуса actor в чате (creator/administrator).
  const MUTATING_ACTIONS = new Set(["p", "s", "skip", "custom", "confirm", "cancel"]);
  if (MUTATING_ACTIONS.has(action)) {
    const check = await checkGroupAuthority(chatId, actorId, rec, deps);
    if (!check.ok) {
      await ctx.answerCallbackQuery(check.reason, { showAlert: true });
      return true;
    }
  }

  if (action === "p" && presetId && presetId in PRESETS) {
    await deps.setup.applyPreset(chatId, presetId as PresetId, { actorId });
    await ctx.answerCallbackQuery("Применено");
    await ctx.editMessageText(
      `Готово. Режим «${PRESETS[presetId as PresetId].title}» для чата ${chatId}.`,
      { removeKeyboard: true },
    );
    return true;
  }

  // S3: сценарий (namespace scenarios) — применяет defaultPresetId + record.scenario.
  if (action === "s" && presetId) {
    const scenario = getScenario(presetId);
    if (!scenario) {
      await ctx.answerCallbackQuery("Неизвестный сценарий", { showAlert: true });
      return true;
    }
    await deps.setup.applyScenario(chatId, presetId, { actorId });
    await ctx.answerCallbackQuery("Применено");
    await ctx.editMessageText(
      `Готово. Сценарий «${scenario.title}» для чата ${chatId}.`,
      { removeKeyboard: true },
    );
    return true;
  }

  if (action === "skip") {
    await deps.setup.markSkipped(chatId);
    await ctx.answerCallbackQuery("Ок");
    await ctx.editMessageText("Оставил безопасный режим (только @mention / reply).", {
      removeKeyboard: true,
    });
    return true;
  }

  if (action === "custom") {
    await deps.setup.beginCustom(chatId, actorId);
    await ctx.answerCallbackQuery();
    await ctx.editMessageText(
      "Опишите одним сообщением, как мне работать в этой группе.\n" +
        "Например: «Отвечай только на мои сообщения, кратко и по делу».\n\n" +
        "Я покажу, как понял правила, и попрошу подтверждение.",
      { removeKeyboard: true },
    );
    return true;
  }

  if (action === "confirm") {
    await deps.setup.confirmCustom(chatId, actorId);
    await ctx.answerCallbackQuery("Применено");
    await ctx.editMessageText(`Готово. Пользовательские правила для чата ${chatId} применены.`, {
      removeKeyboard: true,
    });
    return true;
  }

  if (action === "cancel") {
    await deps.setup.cancelCustom(chatId);
    await ctx.answerCallbackQuery("Ок");
    await ctx.editMessageText("Отменил. Остаётся безопасный режим (только @mention / reply).", {
      removeKeyboard: true,
    });
    return true;
  }

  return true;
}

/** §8.1: custom-текст в DM (waitingCustom) → parse + кнопки подтверждения. */
export async function tryHandleCustomText(
  input: { userId: string; chatId: string; text: string; isPrivate: boolean },
  deps: {
    setup: ChatSetupService;
    /** PROMPT 06: LLM structured extraction (опционально; fallback — regex). */
    llmExtract?: (prompt: string) => Promise<string>;
  },
  send: (chatId: number, text: string, extra?: { inlineButtons?: InlineButton[][] }) => Promise<void>,
): Promise<boolean> {
  if (!input.isPrivate) return false;
  const rec = await deps.setup.getWaitingForActor(input.userId);
  if (!rec) return false;

  // PROMPT 06: LLM → structured JSON → validation; при неудаче — детерминированный regex.
  let rules: PresetRule[];
  if (deps.llmExtract) {
    const patch = await extractPolicyPatch(input.text, deps.llmExtract);
    rules = patch
      ? dedupeByKey([...PRESETS.safe_default.rules, ...policyPatchToRules(patch)])
      : parseCustomRulesText(input.text, input.userId);
  } else {
    rules = parseCustomRulesText(input.text, input.userId);
  }
  await deps.setup.setPendingRules(rec.chatId, rules);
  await send(Number(input.chatId), describeRules(rules), {
    inlineButtons: buildConfirmKeyboard(rec.chatId),
  });
  return true;
}

/** §11 (D5): /setup — DM-only, пересылает keyboard пресетов. */
export async function runSetupCommand(
  args: string,
  ctx: { chatId: string; userId: string; isPrivate: boolean },
  deps: SetupDeps,
): Promise<string> {
  if (!ctx.isPrivate) {
    // R-GR-2: онбординг-UI — только в DM. В группе /setup не отправляет keyboard.
    return "Настройка групп — только в личных сообщениях с ботом. Откройте DM и отправьте /setup.";
  }
  if (!(await deps.users.canManage(ctx.userId))) {
    return "Недостаточно прав. Нужна роль owner или admin.";
  }

  const arg = args.trim();
  const pending = (await deps.setup.list()).filter((c) => c.status === "pending");

  if (arg) {
    const chatId = arg.split(/\s+/)[0];
    const rec = await deps.setup.get(chatId);
    if (!rec || rec.status !== "pending") {
      return `Чат ${chatId} не в статусе pending.`;
    }
    // Пакет B: отправка keyboard для конкретной группы — только если actor
    // сейчас creator/administrator этой группы (getChatMember).
    const check = await checkGroupAuthority(chatId, ctx.userId, rec, deps);
    if (!check.ok) return check.reason;
    const title = rec.chatTitle ?? chatId;
    await deps.sendMessage(Number(ctx.userId), buildOnboardingText(title), {
      parseMode: "HTML",
      inlineButtons: buildOnboardingKeyboard(chatId),
    });
    return `Отправил меню настройки для «${title}».`;
  }

  if (pending.length === 0) return "Нет групп, ожидающих настройки.";

  // Отправляем keyboard'ы (лимит 5 — не спамить).
  const batch = pending.slice(0, 5);
  for (const c of batch) {
    await deps.sendMessage(Number(ctx.userId), buildOnboardingText(c.chatTitle ?? c.chatId), {
      parseMode: "HTML",
      inlineButtons: buildOnboardingKeyboard(c.chatId),
    });
  }
  return (
    `Групп в ожидании: ${pending.length}. Меню отправил в этот чат` +
    (pending.length > 5 ? ` (первые 5). Остальные: /setup <chatId>` : ".")
  );
}
