import type { RuleKind, UserRule } from "@griha/shared-types";

/** Heuristic kind detection for new rules (client may override via the tool). */
export function detectKind(text: string): RuleKind {
  const lower = text.toLowerCase();
  const hardSignals = [
    "только на мои",
    "только мне",
    "только мои сообщения",
    "игнорируй",
    "не отвечай",
    "молч",
    "только от",
    "only my",
    "only me",
    "ignore others",
    "don't reply",
  ];
  if (hardSignals.some((s) => lower.includes(s))) return "hard";
  return "soft";
}

/** True when the rule is an "answer only to me / owner" restriction. */
export function isOnlyOwnerRule(rule: UserRule): boolean {
  const lower = (rule.text ?? "").toLowerCase();
  return /(только (на )?мои|только мне|только от меня|отвечай только|only my|only me|only reply to me|ignore others|игнорируй других)/i.test(
    lower,
  );
}

/** Текст начинается с @username (не самого бота) — для ignore_if_other_mention. */
export function startsWithMentionOfOtherUser(text: string, botUsername?: string): boolean {
  const match = /^\s*@([A-Za-z0-9_]+)/.exec(text);
  if (!match) return false;
  if (botUsername && match[1].toLowerCase() === botUsername.toLowerCase()) return false;
  return true;
}

export function truthy(v: unknown): boolean {
  return v === true || v === "true" || v === 1;
}

/** Последнее (по порядку) значение structured-ключа среди правил. */
export function lastRuleValue(
  rules: UserRule[],
  key: string,
): string | boolean | number | undefined {
  for (let i = rules.length - 1; i >= 0; i--) {
    const r = rules[i];
    if (r.key === key && r.value !== null && r.value !== undefined) return r.value;
  }
  return undefined;
}

export function toPositiveNumber(v: unknown): number | undefined {
  if (typeof v === "number" && Number.isFinite(v) && v > 0) return v;
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) && Number(v) > 0) {
    return Number(v);
  }
  return undefined;
}
