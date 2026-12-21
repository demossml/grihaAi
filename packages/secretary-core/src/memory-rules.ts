import type { MemoryKind } from "./index.js";

export interface MemoryCaptureCandidate {
  text: string;
  kind: MemoryKind;
  confidence: number;
  scope: "personal" | "group";
  reason: string;
}

export interface MemoryCaptureInput {
  userText: string;
  assistantText?: string;
  isGroupChat?: boolean;
}

const SENSITIVE_PATTERN =
  /(?:sk-[a-z0-9_-]{8,}|пароль|password|api[_ -]?key|bearer\s+[a-z0-9._-]{12,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:token|secret|пин|pin)\s*[:=]\s*\S{4,})/i;
const FINANCE_RECEIPT_PATTERN = /(?:чек|квитанц|расход|сч[её]т|invoice|receipt|оплат[а-я]*)/i;
const PREFERENCE_PATTERN = /(?:^|\b)(?:я\s+(?:люблю|предпочитаю|обожаю|не\s+люблю|ненавижу)|мне\s+(?:нравится|не\s+нравится)|предпочитаю\b)/i;
const DECISION_PATTERN = /(?:^|\b)(?:мы\s+)?(?:решили|договорились|выбрали|постановили)/iu;
const EXPLICIT_PATTERN = /(?:^|\s)(?:запомни|запомните|remember)[,:]?\s*(?:(?:что|это)\s+)?(.+)$/iu;

function cleanCandidate(raw: string): string {
  return raw
    .replace(/^[,:\s-]+/, "")
    .replace(/\s+/g, " ")
    .replace(/[.!?;]+$/, "")
    .trim();
}

function classify(text: string): MemoryKind {
  if (PREFERENCE_PATTERN.test(text)) return "preference";
  if (DECISION_PATTERN.test(text)) return "decision";
  return "fact";
}

function validCandidate(text: string): boolean {
  if (text.length < 4 || text.length > 300) return false;
  if (SENSITIVE_PATTERN.test(text)) return false;
  if (FINANCE_RECEIPT_PATTERN.test(text)) return false;
  return true;
}

/**
 * Rule-based memory capture. Conservative by design:
 * - never captures secrets or financial/expense records;
 * - explicit "запомни/remember" has priority;
 * - group chats capture only explicit/decision memory, scoped to the group;
 * - assistant text is intentionally not used as a source of user facts.
 */
export function extractMemoryCandidates(input: MemoryCaptureInput): MemoryCaptureCandidate[] {
  void input.assistantText;
  const text = input.userText.replace(/\s+/g, " ").trim();
  if (!text || text.length > 2000) return [];
  if (SENSITIVE_PATTERN.test(text)) return [];
  const isGroup = input.isGroupChat === true;
  const explicit = EXPLICIT_PATTERN.exec(text);
  if (explicit) {
    const candidate = cleanCandidate(explicit[1] ?? "");
    if (!validCandidate(candidate)) return [];
    const kind = classify(candidate);
    return [
      {
        text: candidate,
        kind,
        confidence: 0.95,
        scope: isGroup && kind === "decision" ? "group" : "personal",
        reason: "explicit_remember",
      },
    ];
  }
  if (isGroup) {
    if (!DECISION_PATTERN.test(text)) return [];
    const candidate = cleanCandidate(text);
    if (!validCandidate(candidate)) return [];
    return [{ text: candidate, kind: "decision", confidence: 0.85, scope: "group", reason: "group_decision_rule" }];
  }
  if (PREFERENCE_PATTERN.test(text)) {
    const candidate = cleanCandidate(text);
    if (!validCandidate(candidate)) return [];
    return [{ text: candidate, kind: "preference", confidence: 0.82, scope: "personal", reason: "preference_rule" }];
  }
  if (DECISION_PATTERN.test(text)) {
    const candidate = cleanCandidate(text);
    if (!validCandidate(candidate)) return [];
    return [{ text: candidate, kind: "decision", confidence: 0.82, scope: "personal", reason: "decision_rule" }];
  }
  return [];
}
