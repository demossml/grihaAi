import { promises as dns } from "node:dns";
import type { ProviderKind } from "@griha/secretary-core";

export interface ProviderUrlPolicy {
  allowHttp: boolean;
  allowPrivate: boolean;
  allowedHosts?: string[];
}

export class ProviderUrlError extends Error {
  readonly code: string;
  constructor(code: string, message = code) {
    super(message);
    this.name = "ProviderUrlError";
    this.code = code;
  }
}

export function defaultProviderUrlPolicy(env: NodeJS.ProcessEnv = process.env): ProviderUrlPolicy {
  const allowedHosts = (env.GRIHA_PROVIDER_ALLOWED_HOSTS ?? "")
    .split(",")
    .map((host) => host.trim().toLowerCase())
    .filter(Boolean);
  return {
    allowHttp: env.GRIHA_PROVIDER_ALLOW_HTTP === "1",
    allowPrivate: env.GRIHA_PROVIDER_ALLOW_PRIVATE === "1",
    ...(allowedHosts.length ? { allowedHosts } : {}),
  };
}

function isPrivateIpv4(host: string): boolean {
  const parts = host.split(".").map((part) => Number(part));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b] = parts as [number, number, number, number];
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

function isPrivateIpv6(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, "").toLowerCase();
  if (h === "::" || h === "::1" || h === "0:0:0:0:0:0:0:1") return true;
  if (h.startsWith("fc") || h.startsWith("fd") || h.startsWith("fe8") || h.startsWith("fe9") || h.startsWith("fea") || h.startsWith("feb") || h.startsWith("ff")) {
    return true;
  }
  if (h.startsWith("::ffff:")) {
    const mapped = h.slice("::ffff:".length);
    return mapped === "127.0.0.1" || mapped.startsWith("10.") || mapped.startsWith("192.168.") || mapped.startsWith("169.254.") || isPrivateIpv4(mapped);
  }
  return false;
}

function isBlockedHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/\.$/, "");
  if (!h) return true;
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h === "metadata.google.internal" || h === "metadata") return true;
  if (h.includes(":")) return isPrivateIpv6(h);
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(h)) return isPrivateIpv4(h);
  return false;
}

function hostAllowed(hostname: string, allowed: string[]): boolean {
  const h = hostname.toLowerCase();
  return allowed.some((entry) => h === entry || h.endsWith(`.${entry.replace(/^\./, "")}`));
}

export function validateProviderBaseUrl(raw: string, policy: ProviderUrlPolicy = defaultProviderUrlPolicy()): string {
  const trimmed = raw.trim();
  if (!trimmed) throw new ProviderUrlError("base_url_required", "base_url_required");
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new ProviderUrlError("base_url_invalid", "base_url_invalid");
  }
  if (url.username || url.password) throw new ProviderUrlError("base_url_credentials_forbidden", "credentials in base URL are forbidden");
  if (url.protocol !== "https:" && !(url.protocol === "http:" && policy.allowHttp)) {
    throw new ProviderUrlError("base_url_scheme_forbidden", "only https base URLs are allowed");
  }
  if (url.hash) throw new ProviderUrlError("base_url_invalid", "fragment is not allowed");
  if (policy.allowedHosts?.length && !hostAllowed(url.hostname, policy.allowedHosts)) {
    throw new ProviderUrlError("base_url_host_forbidden", "host is not in allowlist");
  }
  if (!policy.allowPrivate && isBlockedHost(url.hostname)) {
    throw new ProviderUrlError("base_url_private_forbidden", "private/loopback host is not allowed");
  }
  return trimmed.replace(/\/+$/, "");
}


export function providerUrlPolicyForKind(kind: ProviderKind, env: NodeJS.ProcessEnv = process.env): ProviderUrlPolicy {
  const base = defaultProviderUrlPolicy(env);
  const allowLocal = env.GRIHA_OLLAMA_ALLOW_LOCAL === "1" && kind === "ollama";
  return {
    ...base,
    allowHttp: base.allowHttp || allowLocal,
    allowPrivate: base.allowPrivate || allowLocal,
  };
}

function isBlockedAddress(address: string): boolean {
  return isBlockedHost(address);
}

/**
 * R-31: DNS-level SSRF check. A public hostname may resolve to a private/loopback/
 * link-local/metadata address. Unresolvable hosts are allowed here (the fetch itself
 * will fail); GRIHA_SSRF_DNS=0 disables the check.
 */
export async function assertPublicHostResolution(
  hostname: string,
  lookup: (host: string, options: { all: true }) => Promise<Array<{ address: string }>> = (host, options) => dns.lookup(host, options),
): Promise<void> {
  if (process.env.GRIHA_SSRF_DNS === "0") return;
  const host = hostname.replace(/^\[|\]$/g, "").trim();
  if (!host) return;
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.includes(":")) {
    // Literal IP: already checked by validateProviderBaseUrl.
    return;
  }
  let addresses: Array<{ address: string }>;
  try {
    addresses = await lookup(host, { all: true });
  } catch {
    return;
  }
  for (const entry of addresses) {
    if (isBlockedAddress(entry.address)) {
      throw new ProviderUrlError("base_url_private_forbidden", "host resolves to a private/loopback address");
    }
  }
}
