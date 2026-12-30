const PATTERNS: Array<[RegExp, string]> = [
  [/(api[_-]?key|apikey|api[_-]?secret)\s*[:=]\s*['"]?[^\s'"]+/gi, "$1=<REDACTED>"],
  [/(access[_-]?token|refresh[_-]?token|auth[_-]?token)\s*[:=]\s*['"]?[^\s'"]+/gi, "$1=<REDACTED>"],
  [/(password|passwd|pwd)\s*[:=]\s*['"]?[^\s'"]+/gi, "$1=<REDACTED>"],
  [/(secret|private[_-]?key)\s*[:=]\s*['"]?[^\s'"]+/gi, "$1=<REDACTED>"],
  [/bearer\s+[a-z0-9\-._~+/]+=*/gi, "Bearer <REDACTED>"],
  [/sk-[a-zA-Z0-9]{20,}/g, "sk-<REDACTED>"],
  [/ghp_[a-zA-Z0-9]{20,}/g, "ghp_<REDACTED>"],
  [/github_pat_[a-zA-Z0-9_]{20,}/g, "github_pat_<REDACTED>"],
  [/gh[ousr]_[A-Za-z0-9]{20,}/g, "gh_<REDACTED>"],
  [/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/g, "jwt_<REDACTED>"],
  [/AKIA[0-9A-Z]{16}/g, "AKIA<REDACTED>"],
  [/ASIA[0-9A-Z]{16}/g, "ASIA<REDACTED>"],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, "<REDACTED_PEM>"],
  [/(authorization)\s*:\s*(basic|bearer)\s+[A-Za-z0-9+/=._-]+/gi, "$1: $2 <REDACTED>"],
  [/[a-z][a-z0-9+.-]*:\/\/[^\s:@/]+:[^\s@/]+@[^\s]+/gi, "<REDACTED_DSN>"],
  [/(token|secret|password|passwd|pwd|api[_-]?key)\s*[=:]\s*['"]?[^\s'",;}]{6,}/gi, "$1=<REDACTED>"],
  [/\b[0-9a-f]{40,}\b/gi, "<REDACTED_HEX>"],
];

const SENSITIVE_KEYS = new Set([
  "password",
  "secret",
  "token",
  "api_key",
  "apikey",
  "authorization",
  "access_token",
  "refresh_token",
  "private_key",
  "cookie",
]);

export class SecretFilter {
  redactText(text: string | null | undefined): string {
    if (!text) return "";
    let result = text;
    for (const [pat, repl] of PATTERNS) {
      result = result.replace(pat, repl);
    }
    return result;
  }

  redactDict(data: Record<string, unknown>): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(data)) {
      const lower = k.toLowerCase();
      if (
        SENSITIVE_KEYS.has(lower) ||
        lower.includes("secret") ||
        lower.includes("token") ||
        lower.includes("password") ||
        (lower.includes("key") && lower !== "monkey")
      ) {
        out[k] = "<REDACTED>";
      } else if (typeof v === "string") {
        out[k] = this.redactText(v);
      } else if (v && typeof v === "object" && !Array.isArray(v)) {
        out[k] = this.redactDict(v as Record<string, unknown>);
      } else if (Array.isArray(v)) {
        out[k] = v.map((i) =>
          i && typeof i === "object" && !Array.isArray(i)
            ? this.redactDict(i as Record<string, unknown>)
            : typeof i === "string"
              ? this.redactText(i)
              : i,
        );
      } else {
        out[k] = v;
      }
    }
    return out;
  }
}
