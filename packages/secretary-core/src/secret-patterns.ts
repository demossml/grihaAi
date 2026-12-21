/**
 * Shared secret detector for text that must never be persisted as memory.
 * Catches explicit credentials as well as opaque prefixed/long token shapes
 * such as `scx_...`, `agt_...` and provider-generated tokens.
 */
export const SECRET_TEXT_PATTERN =
  /sk-[a-z0-9_-]{8,}|(?:scx|agt)_[a-z0-9_-]{6,}|api[_ -]?key|password|пароль|bearer\s+[a-z0-9._-]{12,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:token|secret|пин|pin)\s*[:=]\s*\S{4,}|\b(?=[A-Za-z0-9_-]{24,}\b)(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]+\b/i;

export function looksLikeSecretText(text: string): boolean {
  return SECRET_TEXT_PATTERN.test(text);
}
