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

function isPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost") || host === "::1") return true;
  if (host.startsWith("127.") || host.startsWith("10.") || host.startsWith("192.168.")) return true;
  if (host.startsWith("169.254.") || host.startsWith("0.")) return true;
  const match = /^172\.(\d+)\./.exec(host);
  if (match) {
    const octet = Number(match[1]);
    if (octet >= 16 && octet <= 31) return true;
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
