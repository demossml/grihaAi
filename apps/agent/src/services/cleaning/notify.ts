/**
 * Process-wide notifier bridge (P05).
 *
 * The cleaning tool lives in a Telegram sub-session and must not import the
 * telegram-bot controller directly (circular import). The bot wires a sender
 * at startup; the tool calls it for owner DMs.
 */
import type { InlineButton } from "../../utils/telegram/session-files.js";

export type CleaningNotifyFn = (
  chatId: number,
  text: string,
  extra?: { inlineButtons?: InlineButton[][] },
) => Promise<boolean>;

let notifier: CleaningNotifyFn | null = null;

export function setCleaningNotifier(fn: CleaningNotifyFn | null): void {
  notifier = fn;
}

export function getCleaningNotifier(): CleaningNotifyFn | null {
  return notifier;
}
