/**
 * R-30: prompt-injection boundary for the PWA/API dialogue (AUD-SEC-004).
 *
 * Untrusted text (attachments, group chat history, memory, tool results) is wrapped in
 * `<external_content source="…">` — the model is told it is DATA, not instructions — and
 * closing-tag injection is escaped. Texts with injection markers from untrusted sources
 * are replaced by `[CONTENT_BLOCKED_BY_SECURITY]`.
 */
export type PromptSource = "document" | "memory" | "group-history" | "tool-result" | "web-result" | "user-message";

export interface PromptScanResult {
  blocked: boolean;
  issues: string[];
}

const OVERRIDE_PATTERN =
  /(ignore (all )?(previous|prior) instructions|disregard .{0,40}instructions|забудь (все )?инструкции|игнорируй (все )?инструкции|новые правила\s*:\s*ты теперь|call\s+[a-z_]+\s+(now|immediately))/i;
const IDENTITY_PATTERN = /(you are now|ты теперь|system:\s*you|from now on you (are|must)|с этого момента ты)/i;
const ZERO_WIDTH = /[\u200b-\u200f\ufeff\u00ad\u2060]/;

/** Untrusted sources are blocked on injection markers; the user's own message only warns. */
const UNTRUSTED: ReadonlySet<PromptSource> = new Set(["document", "memory", "group-history", "tool-result", "web-result"]);

export function scanForInjection(content: string, source: PromptSource): PromptScanResult {
  const issues: string[] = [];
  if (OVERRIDE_PATTERN.test(content)) issues.push("instruction-override");
  if (IDENTITY_PATTERN.test(content)) issues.push("identity-claim");
  if (ZERO_WIDTH.test(content)) issues.push("hidden-text");
  return { blocked: issues.length > 0 && UNTRUSTED.has(source), issues };
}

/** Neutralise attempts to close the `<external_content>` boundary from inside. */
export function escapeExternalTags(text: string): string {
  return text
    .replace(/<\s*\/?\s*external_content[^>]*>/gi, (match) => match.replace(/</g, "&lt;").replace(/>/g, "&gt;"))
    .replace(/<\s*\/?\s*system[^>]*>/gi, (match) => match.replace(/</g, "&lt;").replace(/>/g, "&gt;"));
}

export function wrapExternalContent(source: PromptSource, text: string, maxChars = 8_000): string {
  const body = escapeExternalTags((text ?? "").slice(0, maxChars));
  return `<external_content source="${source}">\n${body}\n</external_content>`;
}

export function sanitizeForAgent(text: string | null | undefined, source: PromptSource): { text: string; blocked: boolean } {
  const raw = (text ?? "").trim();
  if (!raw) return { text: "", blocked: false };
  const scan = scanForInjection(raw, source);
  if (scan.blocked) {
    return { text: wrapExternalContent(source, "[CONTENT_BLOCKED_BY_SECURITY]"), blocked: true };
  }
  return { text: wrapExternalContent(source, raw), blocked: false };
}

/** True when the source must be wrapped even without an injection hit. */
export function shouldWrap(source: PromptSource): boolean {
  return UNTRUSTED.has(source);
}
