/**
 * Outbound secret/PII boundary guard (inspired by OpenJarvis BoundaryGuard,
 * implemented in TypeScript for Griha). It complements prompt-guard.ts, which
 * handles prompt injection; this module only handles data leaving the device.
 */

export type BoundaryMode = "off" | "warn" | "redact" | "block";
export type BoundaryLabel = "SECRET" | "PII";

export interface BoundaryFinding {
  label: BoundaryLabel;
  kind: string;
}

export interface BoundaryResult {
  content: string;
  mode: BoundaryMode;
  findings: BoundaryFinding[];
  blocked: boolean;
  redacted: boolean;
}

interface PatternRule {
  label: BoundaryLabel;
  kind: string;
  pattern: RegExp;
}

const SECRET_RULES: PatternRule[] = [
  { label: "SECRET", kind: "api_key", pattern: /\b(?:sk|pk|api|rk)[_-][A-Za-z0-9_-]{16,}\b/g },
  { label: "SECRET", kind: "github_token", pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{20,}\b/g },
  { label: "SECRET", kind: "slack_token", pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g },
  { label: "SECRET", kind: "private_key", pattern: /-----BEGIN (?:RSA |EC |DSA |OPENSSH )?PRIVATE KEY-----/g },
  { label: "SECRET", kind: "bearer_token", pattern: /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}\b/gi },
  { label: "SECRET", kind: "secret_assignment", pattern: /\b(?:password|passwd|secret|api[_-]?key|token)\s*[=:]\s*["']?[^\s"']{10,}/gi },
];

const PII_RULES: PatternRule[] = [
  { label: "PII", kind: "email", pattern: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g },
  { label: "PII", kind: "ssn", pattern: /\b\d{3}-\d{2}-\d{4}\b/g },
  { label: "PII", kind: "card", pattern: /\b(?:\d[ -]?){13,16}\b/g },
];

export function detectBoundaryFindings(content: string): BoundaryFinding[] {
  const findings: BoundaryFinding[] = [];
  for (const rule of [...SECRET_RULES, ...PII_RULES]) {
    rule.pattern.lastIndex = 0;
    if (rule.pattern.test(content)) findings.push({ label: rule.label, kind: rule.kind });
    rule.pattern.lastIndex = 0;
  }
  return findings;
}

function redactRules(content: string, rules: PatternRule[]): string {
  let out = content;
  for (const rule of rules) {
    rule.pattern.lastIndex = 0;
    out = out.replace(rule.pattern, `[REDACTED:${rule.label}]`);
  }
  return out;
}

export interface BoundaryGuardOptions {
  mode?: BoundaryMode;
  /** Optional destinations where block mode refuses outbound content. */
  blockSinks?: readonly string[];
  enabled?: boolean;
}

export class BoundaryGuard {
  readonly mode: BoundaryMode;
  readonly blockSinks: ReadonlySet<string>;
  readonly enabled: boolean;

  constructor(options: BoundaryGuardOptions = {}) {
    const raw = (options.mode ?? process.env.GRIHA_BOUNDARY_MODE ?? "warn").trim().toLowerCase();
    this.mode = raw === "off" || raw === "redact" || raw === "block" ? raw : "warn";
    this.enabled = options.enabled !== false && this.mode !== "off";
    const defaultSinks = (process.env.GRIHA_BOUNDARY_BLOCK_SINKS ?? "llm_cloud,http_request,web_*,mcp_call_tool,cli_tool_call,browser_*,coffee_*,tgcli_send,host_exec")
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
    this.blockSinks = new Set(options.blockSinks ?? defaultSinks);
  }

  scanOutbound(content: string, destination: string): BoundaryResult {
    if (!this.enabled || !content) {
      return { content, mode: this.mode, findings: [], blocked: false, redacted: false };
    }
    const findings = detectBoundaryFindings(content);
    if (findings.length === 0) {
      return { content, mode: this.mode, findings, blocked: false, redacted: false };
    }
    const shouldBlock = this.mode === "block" && (this.blockSinks.size === 0 || this.isBlockedSink(destination));
    if (shouldBlock) {
      return { content, mode: this.mode, findings, blocked: true, redacted: false };
    }
    if (this.mode === "redact") {
      const redacted = redactRules(redactRules(content, SECRET_RULES), PII_RULES);
      return { content: redacted, mode: this.mode, findings, blocked: false, redacted: redacted !== content };
    }
    return { content, mode: this.mode, findings, blocked: false, redacted: false };
  }

  /** Совпадение по точному имени или по шаблону `prefix_*`. */
  isBlockedSink(destination: string): boolean {
    for (const sink of this.blockSinks) {
      if (sink === destination) return true;
      if (sink.endsWith("*") && destination.startsWith(sink.slice(0, -1))) return true;
    }
    return false;
  }
}

export function scanBoundaryText(content: string, destination: string, options?: BoundaryGuardOptions): BoundaryResult {
  return new BoundaryGuard(options).scanOutbound(content, destination);
}
