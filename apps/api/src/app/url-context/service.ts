import { createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import type { SecretaryStore } from "@griha/secretary-data";
import type { WebFetchService } from "@griha/web-tools";

export interface UrlContextResult {
  ok: boolean;
  error?: string;
  url?: string;
  finalUrl?: string;
  title?: string;
  text?: string;
  cached?: boolean;
  fetchedAt?: string;
}

function isPrivateIpv4(octets: number[]): boolean {
  if (octets.some((value) => !Number.isInteger(value) || value < 0 || value > 255)) return true;
  const [a, b] = octets;
  if (a === 10 || a === 127 || a === 0 || a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true;
  return false;
}

function isPrivateIpv6(host: string): boolean {
  const value = host.toLowerCase();
  if (value === "::1" || value === "::") return true;
  if (value.startsWith("::ffff:")) {
    const mapped = value.slice(7);
    const octets = mapped.split(".").map(Number);
    if (octets.length === 4 && isPrivateIpv4(octets)) return true;
  }
  const first = Number.parseInt(value.split(":")[0] ?? "0", 16);
  if (!Number.isFinite(first)) return true;
  if ((first & 0xfe00) === 0xfc00) return true;
  if ((first & 0xffc0) === 0xfe80) return true;
  if ((first & 0xff00) === 0xff00) return true;
  return false;
}

function isPrivateAddress(address: string): boolean {
  const normalized = address.trim().toLowerCase();
  if (isIP(normalized) === 4) {
    const octets = normalized.split(".").map(Number);
    return isPrivateIpv4(octets);
  }
  if (isIP(normalized) === 6) return isPrivateIpv6(normalized);
  return true;
}

export function validatePublicUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("invalid_url");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("invalid_url_protocol");
  if (url.username || url.password) throw new Error("url_credentials_forbidden");
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) throw new Error("url_host_forbidden");
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4 && isPrivateIpv4([Number(ipv4[1]), Number(ipv4[2]), Number(ipv4[3]), Number(ipv4[4])])) throw new Error("url_ip_forbidden");
  if (host.includes(":") && isPrivateIpv6(host)) throw new Error("url_ip_forbidden");
  return url;
}

export async function validatePublicUrlDns(raw: string): Promise<URL> {
  const url = validatePublicUrl(raw);
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (isIP(host) !== 0) return url;
  const addresses = await lookup(host, { all: true, verbatim: true });
  if (addresses.length === 0) throw new Error("url_dns_empty");
  for (const entry of addresses) {
    if (isPrivateAddress(entry.address)) throw new Error("url_ip_forbidden");
  }
  return url;
}

export async function readUrlContext(input: {
  store: SecretaryStore;
  fetchService: WebFetchService;
  tenantId: string;
  url: string;
  maxChars?: number;
  ttlSeconds?: number;
}): Promise<UrlContextResult> {
  let url: URL;
  try {
    url = await validatePublicUrlDns(input.url.trim());
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "invalid_url" };
  }
  const normalized = url.toString();
  const urlHash = createHash("sha256").update(normalized).digest("hex");
  const cached = input.store.getUrlFetchCache(urlHash, input.tenantId);
  if (cached && (!cached.expires_at || Date.parse(String(cached.expires_at)) > Date.now())) {
    return { ok: true, url: normalized, finalUrl: String(cached.final_url), ...(cached.title ? { title: String(cached.title) } : {}), text: String(cached.content_md), cached: true, fetchedAt: String(cached.fetched_at) };
  }
  const result = await input.fetchService.fetch({ url: normalized, extractMode: "markdown", maxChars: input.maxChars ?? 12_000 });
  if (!result.ok) return { ok: false, error: result.error };
  if (result.text.length > 200_000) return { ok: false, error: "content_too_large" };
  const expiresAt = new Date(Date.now() + (input.ttlSeconds ?? 900) * 1000).toISOString();
  input.store.putUrlFetchCache({ urlHash, tenantId: input.tenantId, url: normalized, finalUrl: result.finalUrl, ...(result.title ? { title: result.title } : {}), contentMd: result.text, ...(result.contentType ? { contentType: result.contentType } : {}), bytes: result.bytes, expiresAt });
  return { ok: true, url: normalized, finalUrl: result.finalUrl, ...(result.title ? { title: result.title } : {}), text: result.text, cached: result.cached ?? false, fetchedAt: result.fetchedAt };
}
