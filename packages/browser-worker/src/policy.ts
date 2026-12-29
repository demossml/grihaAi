export interface BrowserPolicy {
  readonly allowedDomains: readonly string[];
  readonly blockedDomains: readonly string[];
  readonly allowPrivateHosts: boolean;
  readonly maxPages: number;
  readonly maxSessionsPerTenant: number;
  readonly maxDownloadsBytes: number;
  readonly maxOutputBytes: number;
  readonly requireApprovalForMutations: boolean;
  readonly redactScreenshots: boolean;
  readonly timeoutMs: number;
}

export const DEFAULT_BROWSER_POLICY: BrowserPolicy = {
  allowedDomains: [],
  blockedDomains: [],
  allowPrivateHosts: false,
  maxPages: 20,
  maxSessionsPerTenant: 8,
  maxDownloadsBytes: 5 * 1024 * 1024,
  maxOutputBytes: 64 * 1024,
  requireApprovalForMutations: true,
  redactScreenshots: true,
  timeoutMs: 30_000,
};

export type BrowserPolicyErrorCode =
  | "browser_domain_denied"
  | "browser_blocked_domain"
  | "browser_protocol_denied"
  | "browser_private_host_denied"
  | "browser_page_limit"
  | "browser_download_too_large"
  | "browser_mutation_approval_required"
  | "browser_capability_denied"
  | "browser_path_traversal"
  | "browser_screenshot_redaction_unavailable"
  | "browser_session_limit";

export class BrowserPolicyError extends Error {
  constructor(readonly code: BrowserPolicyErrorCode, message: string) {
    super(message);
    this.name = "BrowserPolicyError";
  }
}

function isPrivateIpv4(host: string): boolean {
  const parts = host.split(".");
  if (parts.length !== 4) return false;
  const octets = parts.map((part) => Number(part));
  if (octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) return false;
  const [a, b] = octets as [number, number, number, number];
  if (a === 127 || a === 10 || a === 0) return true;
  if (a === 192 && b === 168) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  return false;
}

function isPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host === "::1" || host === "::") return true;
  if (isPrivateIpv4(host)) return true;
  // SEC-08: IPv4-mapped IPv6 literals (`::ffff:7f00:1` and `::ffff:127.0.0.1`).
  const mapped = /^::ffff:(.+)$/.exec(host);
  if (mapped) {
    const tail = mapped[1]!;
    if (tail.includes(".")) return isPrivateIpv4(tail);
    const hex = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(tail);
    if (hex) {
      const high = parseInt(hex[1]!, 16);
      const low = parseInt(hex[2]!, 16);
      return isPrivateIpv4(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`);
    }
  }
  if (host.startsWith("fc") || host.startsWith("fd") || host.startsWith("fe80:")) return true;
  return false;
}

function domainMatches(host: string, pattern: string): boolean {
  const normalized = pattern.toLowerCase().replace(/^\./, "");
  if (!normalized) return false;
  if (normalized.startsWith("*.")) {
    const suffix = normalized.slice(1);
    return host === normalized.slice(2) || host.endsWith(suffix);
  }
  return host === normalized || host.endsWith(`.${normalized}`);
}

export function validateBrowserUrl(raw: string, policy: BrowserPolicy): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new BrowserPolicyError("browser_protocol_denied", "invalid_url");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new BrowserPolicyError("browser_protocol_denied", `protocol ${url.protocol} is not allowed`);
  }
  const host = url.hostname.toLowerCase();
  if (policy.blockedDomains.some((pattern) => domainMatches(host, pattern))) {
    throw new BrowserPolicyError("browser_blocked_domain", `domain ${host} is blocked`);
  }
  if (!policy.allowPrivateHosts && isPrivateHost(host)) {
    throw new BrowserPolicyError("browser_private_host_denied", `private host ${host} is denied`);
  }
  if (policy.allowedDomains.length === 0 || !policy.allowedDomains.some((pattern) => domainMatches(host, pattern))) {
    throw new BrowserPolicyError("browser_domain_denied", `domain ${host} is not in allowlist`);
  }
  return url;
}

export function assertBrowserCapability(scopes: readonly string[], capability: "browser:read" | "browser:write"): void {
  if (scopes.includes("*") || scopes.includes(capability)) return;
  throw new BrowserPolicyError("browser_capability_denied", `missing capability ${capability}`);
}

export function assertSafeDownloadName(name: string): string {
  const normalized = name.trim();
  if (!normalized || normalized.includes("/") || normalized.includes("\\") || normalized.includes("..") || normalized.startsWith(".")) {
    throw new BrowserPolicyError("browser_path_traversal", "unsafe download file name");
  }
  return normalized.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 120);
}

export function assertDownloadSize(size: number, policy: BrowserPolicy): void {
  if (size > policy.maxDownloadsBytes) {
    throw new BrowserPolicyError("browser_download_too_large", `download ${size} exceeds ${policy.maxDownloadsBytes}`);
  }
}

export function assertMutationApproval(input: { readonly requireApproval: boolean; readonly approval?: { readonly approved: boolean; readonly approvalId: string } }): void {
  if (!input.requireApproval) return;
  if (!input.approval?.approved || !input.approval.approvalId) {
    throw new BrowserPolicyError("browser_mutation_approval_required", "browser mutation requires explicit approval");
  }
}
