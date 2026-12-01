/**
 * Owner escalation for cleaning checks (P05).
 *
 * Rules:
 * - policy off|dm|confirm (default dm);
 * - escalate only `bad` or low-confidence `unknown`;
 * - facts only: zone, verdict, points, chat title — never employee names;
 * - one escalation per check id (dedupe by markEscalated).
 */
import type { UserRule } from "@griha/shared-types";
import type { InlineButton } from "../../utils/telegram/session-files.js";
import { VERDICT_LABEL } from "./format.js";
import type { CleaningCheckRecord } from "./types.js";

export type EscalationPolicy = "off" | "dm" | "confirm";

export const DEFAULT_ESCALATION_POLICY: EscalationPolicy = "dm";
export const UNKNOWN_ESCALATION_CONFIDENCE = 0.5;

function lastValue(rules: UserRule[], key: string): unknown {
  for (let i = rules.length - 1; i >= 0; i--) {
    const r = rules[i];
    if (r.key === key && r.value !== null && r.value !== undefined) return r.value;
  }
  return undefined;
}

export function resolveEscalationPolicy(rules: UserRule[]): EscalationPolicy {
  const raw = lastValue(rules, "cleaning_escalation");
  const v = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (v === "off" || v === "dm" || v === "confirm") return v;
  return DEFAULT_ESCALATION_POLICY;
}

export function shouldEscalate(
  record: Pick<CleaningCheckRecord, "verdict" | "confidence">,
  minUnknownConfidence = UNKNOWN_ESCALATION_CONFIDENCE,
): boolean {
  if (record.verdict === "bad") return true;
  return record.verdict === "unknown" && record.confidence < minUnknownConfidence;
}

export function cleaningCallbackData(id: string): { confirm: string; dismiss: string } {
  return { confirm: `cl:${id}:confirm`, dismiss: `cl:${id}:dismiss` };
}

export function cleaningEscalationKeyboard(id: string): InlineButton[][] {
  const data = cleaningCallbackData(id);
  return [
    [
      { text: "Подтвердить", callbackData: data.confirm },
      { text: "Отклонить", callbackData: data.dismiss },
    ],
  ];
}

export function formatEscalationMessage(
  record: CleaningCheckRecord,
  opts: { chatTitle?: string; messageLink?: string } = {},
): string {
  const zone = record.zone?.trim() || "зона не указана";
  const points = record.issues.length > 0 ? record.issues.join("; ") : "—";
  const title = opts.chatTitle?.trim() || record.chatId;
  const lines = [
    `Проверка уборки: ${zone}, «${VERDICT_LABEL[record.verdict]}».`,
    `Группа: ${title}. Фото: 1.`,
    `Пункты: ${points}.`,
    opts.messageLink ? `Сообщение: ${opts.messageLink}` : null,
    "Подтвердите или отклоните кнопками ниже.",
  ].filter((l): l is string => Boolean(l));
  return lines.join("\n");
}

export interface EscalationDeps {
  policy: EscalationPolicy;
  ownerId?: string | number;
  chatTitle?: string;
  messageLink?: string;
  send: (
    chatId: number,
    text: string,
    extra?: { inlineButtons?: InlineButton[][] },
  ) => Promise<boolean>;
  markEscalated: (id: string) => void;
  minUnknownConfidence?: number;
}

export interface EscalationOutcome {
  escalated: boolean;
  reason?: string;
}

export async function maybeEscalateCleaningCheck(
  record: CleaningCheckRecord,
  deps: EscalationDeps,
): Promise<EscalationOutcome> {
  if (deps.policy === "off") return { escalated: false, reason: "policy-off" };
  if (record.status === "escalated") return { escalated: false, reason: "already-escalated" };
  if (!shouldEscalate(record, deps.minUnknownConfidence)) {
    return { escalated: false, reason: "not-needed" };
  }
  if (deps.ownerId === undefined || deps.ownerId === null || String(deps.ownerId).trim() === "") {
    return { escalated: false, reason: "no-recipient" };
  }

  const to = Number(deps.ownerId);
  if (!Number.isFinite(to)) return { escalated: false, reason: "bad-recipient" };

  try {
    const sent = await deps.send(to, formatEscalationMessage(record, deps), {
      inlineButtons: deps.policy === "confirm" ? cleaningEscalationKeyboard(record.id) : undefined,
    });
    if (!sent) return { escalated: false, reason: "send-failed" };
    deps.markEscalated(record.id);
    return { escalated: true };
  } catch {
    return { escalated: false, reason: "send-failed" };
  }
}

/** Telegram message link for supergroups (-100…), for owner context. */
export function telegramMessageLink(chatId: string, messageId?: string): string | undefined {
  if (!messageId) return undefined;
  if (!chatId.startsWith("-100")) return undefined;
  const internal = chatId.slice(4);
  return `https://t.me/c/${internal}/${messageId}`;
}
