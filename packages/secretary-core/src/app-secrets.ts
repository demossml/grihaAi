/**
 * User-scoped API secrets: encrypted at rest in secretary.sqlite and exposed
 * to the agent only as opaque `secret:NAME` references.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

export const APP_SECRET_NAME_PATTERN = /^[A-Z][A-Z0-9_]{1,63}$/;
export const APP_SECRET_REF_PREFIX = "secret:";
export type SecretUsageMode = "reusable" | "single_use";

export interface AppSecretMetadata {
  id: string;
  tenantId: string;
  userId: string;
  name: string;
  host?: string;
  hint?: string;
  usageMode?: SecretUsageMode;
  usedAt?: string;
  revokedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface AppSecretRecord extends AppSecretMetadata {
  ciphertext: string;
}

export interface CapturedSecret {
  token: string;
  name: string;
  host?: string;
  hint?: string;
  usageMode?: SecretUsageMode;
}

export interface SecretCaptureResult {
  text: string;
  secrets: CapturedSecret[];
}

export function appSecretRef(name: string): string {
  return `${APP_SECRET_REF_PREFIX}${name}`;
}

export function appSecretAad(tenantId: string, userId: string, name: string): string {
  return `app-secret:${tenantId}:${userId}:${name}`;
}

export function encryptAppSecret(plain: string, masterKey: Buffer, aad: string): string {
  if (masterKey.length !== 32) throw new Error("master key must be 32 bytes");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", masterKey, iv);
  cipher.setAAD(Buffer.from(aad, "utf8"));
  const encrypted = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, encrypted]).toString("base64");
}

export function decryptAppSecret(token: string, masterKey: Buffer, aad: string): string {
  if (masterKey.length !== 32) throw new Error("master key must be 32 bytes");
  const buf = Buffer.from(token, "base64");
  if (buf.length < 12 + 16 + 1) throw new Error("encrypted secret is too short");
  const iv = buf.subarray(0, 12);
  const tag = buf.subarray(12, 28);
  const data = buf.subarray(28);
  const decipher = createDecipheriv("aes-256-gcm", masterKey, iv);
  decipher.setAAD(Buffer.from(aad, "utf8"));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
}

interface TokenPattern {
  re: RegExp;
  group?: number;
  requireDigit?: boolean;
  skipHostname?: boolean;
}

const TOKEN_PATTERNS: readonly TokenPattern[] = [
  { re: /(?<![A-Za-z0-9_-])(?:scx|agt|sk|pk|rk|ghp|gho|ghu|ghs|github_pat|xox[abprs]|glpat|AIza|AKIA|npm_|pypi-)[A-Za-z0-9_-]{8,}(?![A-Za-z0-9_-])/g },
  { re: /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?![A-Za-z0-9_-])/g },
  { re: /(?<![A-Za-z0-9_-])(?=[A-Za-z0-9_-]{24,}(?![A-Za-z0-9_-]))(?=[A-Za-z0-9_-]*[A-Za-z])(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{24,}/g },
  {
    re: /(?:токен|token|api[\s_-]?key|ключ|secret)\s*(?:для\s+[^\s:]+)?\s*[:=]\s*["'«`]?([A-Za-z0-9._~+/-]{8,})["'»`]?/gi,
    group: 1,
    requireDigit: true,
    skipHostname: true,
  },
  {
    re: /(?:вот\s+тебе\s+токен|держи\s+токен|токен)\s+["'«`]?([A-Za-z0-9._~+/-]{12,})["'»`]?(?=\s|$|[.,;!?])/gi,
    group: 1,
    requireDigit: true,
    skipHostname: true,
  },
];

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HOSTNAME_PATTERN = /^(?:[a-z0-9-]+\.)+[a-z]{2,24}$/i;

function insideUrl(text: string, index: number): boolean {
  const before = text.slice(Math.max(0, index - 300), index);
  const boundary = Math.max(
    before.lastIndexOf(" "),
    before.lastIndexOf("\n"),
    before.lastIndexOf("\t"),
    before.lastIndexOf('"'),
    before.lastIndexOf("<"),
  );
  const chunk = before.slice(boundary + 1);
  return /^https?:\/\//i.test(chunk);
}

/** Raw secret-looking tokens found in a user message, in order of appearance. */
export function extractSecretTokens(text: string): string[] {
  if (!text) return [];
  const hits: Array<{ index: number; token: string }> = [];
  const seen = new Set<string>();
  for (const pattern of TOKEN_PATTERNS) {
    pattern.re.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.re.exec(text)) !== null) {
      const token = (pattern.group ? match[pattern.group] : match[0]) ?? "";
      const tokenIndex = match.index + match[0].indexOf(token);
      // FU-COF-01: never capture URL fragments as secrets (e.g. `https://host:`).
      if (/^\/\//.test(token) || token.includes("://")) continue;
      if (!token || seen.has(token) || UUID_PATTERN.test(token) || insideUrl(text, tokenIndex)) continue;
      if (pattern.requireDigit && (!/[0-9]/.test(token) || !/[A-Za-z]/.test(token))) continue;
      if (pattern.skipHostname && HOSTNAME_PATTERN.test(token)) continue;
      seen.add(token);
      hits.push({ index: tokenIndex, token });
    }
  }
  hits.sort((a, b) => a.index - b.index);
  return hits.map((hit) => hit.token);
}

export function containsSecretToken(text: string): boolean {
  return extractSecretTokens(text).length > 0;
}

function sanitizeNamePart(value: string, maxLen = 40): string {
  const cleaned = value
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return cleaned.slice(0, maxLen).replace(/_+$/g, "");
}

function nameForToken(textWithoutTokens: string, token: string): { name: string; host?: string; hint?: string } {
  const hostMatch =
    /https?:\/\/([a-z0-9.-]+)/i.exec(textWithoutTokens) ??
    /\b((?:[a-z0-9-]+\.)+[a-z]{2,})\b/i.exec(textWithoutTokens);
  let host = hostMatch?.[1]?.toLowerCase().replace(/^www\./, "");
  const labelMatch =
    /(?:токен|ключ|token|key|api[\s_-]?key)\s*(?:для|от|of|for)\s+["'«]?([A-Za-z0-9][A-Za-z0-9._-]{1,30})/i.exec(
      textWithoutTokens,
    );
  const label = labelMatch?.[1]?.replace(/[.,;:]+$/, "");
  const hintSource = (label ?? host ?? textWithoutTokens.replace(token, " ")).replace(/\s+/g, " ").trim();
  const hint = hintSource ? hintSource.slice(0, 100) : undefined;
  let base: string;
  if (host && /(^|\.)67coffee\.ru$/i.test(host)) {
    // COF-09 + SEC-07: worker looks for exactly API_APP_67COFFEE_RU bound to app.67coffee.ru.
    base = "API_APP_67COFFEE_RU";
    host = "app.67coffee.ru";
  } else if (host) {
    base = `API_${sanitizeNamePart(host)}`;
  } else if (label) {
    base = `API_${sanitizeNamePart(label)}`;
  } else {
    base = `SECRET_${createHash("sha256").update(token).digest("hex").slice(0, 8).toUpperCase()}`;
  }
  // External API keys (scx_...) get a distinct name so they never overwrite the
  // agent token (agt_...) bound to the same host (e.g. API_APP_67COFFEE_RU).
  if (/^scx_/i.test(token)) base = `${base}_EXTERNAL`.slice(0, 64).replace(/_+$/g, "");
  if (!base || !APP_SECRET_NAME_PATTERN.test(base)) {
    base = `SECRET_${createHash("sha256").update(token).digest("hex").slice(0, 12).toUpperCase()}`;
  }
  return {
    name: base,
    ...(host ? { host } : {}),
    ...(hint ? { hint } : {}),
  };
}

/**
 * Detect and redact secret tokens in a user message. Tokens are never returned
 * verbatim by the placeholder text; the caller persists them to the encrypted
 * secret vault.
 */
export function captureSecretsInText(text: string): SecretCaptureResult {
  const tokens = extractSecretTokens(text);
  if (tokens.length === 0) return { text, secrets: [] };
  let redacted = text;
  const withoutTokens = tokens.reduce((acc, token) => acc.split(token).join(" "), text);
  const usedNames = new Map<string, number>();
  const secrets: CapturedSecret[] = [];
  const singleUseHint = /(одноразов|на\s+один\s+запрос|single[- ]?use|one[- ]?time)/i.test(text);
  const reusableHint = /(не\s+одноразов|многоразов|не\s+на\s+один\s+запрос|reusable|повторн)/i.test(text);
  const usageMode: SecretUsageMode = singleUseHint && !reusableHint ? "single_use" : "reusable";
  for (const token of tokens) {
    const identity = nameForToken(withoutTokens, token);
    const count = usedNames.get(identity.name) ?? 0;
    usedNames.set(identity.name, count + 1);
    const name = count === 0 ? identity.name : `${identity.name}_${count + 1}`.slice(0, 64);
    secrets.push({ token, name, ...(identity.host ? { host: identity.host } : {}), ...(identity.hint ? { hint: identity.hint } : {}), usageMode });
    redacted = redacted.split(token).join(`[секрет сохранён: ${appSecretRef(name)}]`);
  }
  return { text: redacted, secrets };
}

/** Remove secret-looking tokens without claiming they were stored. */
export function redactSecretTokens(text: string): { text: string; count: number } {
  const tokens = extractSecretTokens(text);
  if (tokens.length === 0) return { text, count: 0 };
  let redacted = text;
  for (const token of tokens) redacted = redacted.split(token).join("[секрет скрыт]");
  return { text: redacted, count: tokens.length };
}

export function formatSavedSecretsForPrompt(
  secrets: ReadonlyArray<Pick<AppSecretMetadata, "name" | "host" | "hint" | "usageMode" | "usedAt" | "revokedAt">>,
): string {
  const lines = [
    "## Сохранённые API-секреты (зашифрованное хранилище)",
    'Используй их только через `http_request.auth.secretRef: "secret:NAME"`. Никогда не выводи значение секрета и не придумывай другое имя; если пользователь прислал новый токен, он уже сохранён автоматически.',
    "Одноразовый ключ (single_use) расходуется первым HTTP-вызовом: не делай с ним несколько запросов и не используй для предварительных /me или /stores. Если ключ уже использован — попроси у пользователя новый.",
  ];
  for (const secret of secrets) {
    const host = secret.host ? ` · host: ${secret.host}` : "";
    const hint = secret.hint ? ` · заметка: ${secret.hint.slice(0, 80)}` : "";
    const usage = secret.usageMode === "single_use"
      ? ` · одноразовый${secret.usedAt ? " (использован)" : ""}${secret.revokedAt ? " (отозван)" : ""}`
      : "";
    lines.push(`- ${appSecretRef(secret.name)}${host}${usage}${hint}`);
  }
  return lines.join("\n");
}
