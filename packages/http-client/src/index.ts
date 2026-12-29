import dns from "node:dns/promises";
import fs from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import path from "node:path";

export interface HttpToolPolicy {
  allowHttp: boolean;
  allowPrivate: boolean;
  allowedHosts: string[];
  allowedPrivateHosts: string[];
  allowedPrivateCidrs: string[];
  allowedSecretRefs: string[];
  allowedSecretRoots: string[];
  allowedPorts: number[];
  maxTimeoutMs: number;
  maxBytes: number;
  maxRedirects: number;
  rateLimitPerMin: number;
}

export interface HttpAuthInput {
  type: "bearer" | "header";
  secretRef: string;
  header?: string;
}

export interface HttpRequestInput {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  query?: Record<string, string | number | boolean | undefined>;
  json?: unknown;
  body?: string;
  bodyEncoding?: "text" | "base64";
  auth?: HttpAuthInput;
  timeoutMs?: number;
  maxBytes?: number;
  followRedirects?: boolean;
  responseFormat?: "auto" | "text" | "json" | "base64";
}

export interface HttpRequestResult {
  ok: true;
  url: string;
  status: number;
  statusText: string;
  headers: Record<string, string>;
  body: string;
  bodyEncoding: "text" | "base64";
  truncated: boolean;
  bytes: number;
  durationMs: number;
  redirects: string[];
}

export class HttpToolError extends Error {
  readonly code: string;
  readonly status?: number;
  readonly retryable: boolean;

  constructor(code: string, message: string, options: { status?: number; retryable?: boolean } = {}) {
    super(message);
    this.name = "HttpToolError";
    this.code = code;
    this.status = options.status;
    this.retryable = options.retryable ?? false;
  }
}

export type HttpSecretResolver = (
  ref: string,
  context: { targetHost: string },
) => Promise<string | null | undefined> | string | null | undefined;

/**
 * D5/CON-03: sentinel for a secret the server resolved itself (e.g. the 6.7 Coffee token
 * read from GRIHA_COFFEE_TOKEN). Never resolvable from model-supplied arguments.
 */
export const SERVER_TRUSTED_SECRET_REF = "server:trusted";

export interface HttpToolRequestOptions {
  secretResolver?: HttpSecretResolver;
  /**
   * Server-only value for `auth.secretRef === SERVER_TRUSTED_SECRET_REF`.
   * Passed as a separate request option by trusted server code; `HttpRequestInput`
   * (i.e. tool arguments) deliberately has no such field.
   */
  resolvedSecret?: string;
}

export interface HttpToolClientOptions {
  policy?: Partial<HttpToolPolicy>;
  env?: NodeJS.ProcessEnv;
  lookup?: (hostname: string) => Promise<Array<{ address: string; family: number }>>;
  now?: () => number;
  secretResolver?: HttpSecretResolver;
}

const ALLOWED_METHODS: Record<string, true> = { GET: true, POST: true, PUT: true, PATCH: true, DELETE: true, HEAD: true };
const SENSITIVE_REQUEST_HEADERS: Record<string, true> = {
  authorization: true,
  cookie: true,
  "proxy-authorization": true,
  "x-api-key": true,
  "api-key": true,
};
const FORBIDDEN_HEADERS: Record<string, true> = {
  host: true,
  "content-length": true,
  "transfer-encoding": true,
  connection: true,
  upgrade: true,
};
const SENSITIVE_RESPONSE_HEADERS: Record<string, true> = {
  "set-cookie": true,
  authorization: true,
  "proxy-authorization": true,
};

/**
 * CON-03: env: secretRefs must never expose process credentials.
 * Sensitive names are refused even when explicitly listed in GRIHA_HTTP_ALLOWED_SECRET_REFS.
 */
const FORBIDDEN_ENV_SECRET_NAME = /^GRIHA_|_KEY$|_SECRET$|_TOKEN$|_PASSWORD$|MASTER/i;

function defaultMax(env: NodeJS.ProcessEnv, key: string, fallback: number): number {
  const value = Number(env[key]);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

function listFromEnv(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function portsFromEnv(value: string | undefined): number[] {
  const parsed = listFromEnv(value)
    .map((entry) => Number(entry))
    .filter((entry) => Number.isInteger(entry) && entry > 0 && entry <= 65535);
  return parsed.length ? parsed : [80, 443];
}

export function loadHttpToolPolicy(env: NodeJS.ProcessEnv = process.env): HttpToolPolicy {
  return {
    allowHttp: env.GRIHA_HTTP_ALLOW_HTTP === "1",
    allowPrivate: env.GRIHA_HTTP_ALLOW_PRIVATE === "1",
    allowedHosts: listFromEnv(env.GRIHA_HTTP_ALLOWED_HOSTS),
    allowedPrivateHosts: listFromEnv(env.GRIHA_HTTP_ALLOWED_PRIVATE_HOSTS),
    allowedPrivateCidrs: listFromEnv(env.GRIHA_HTTP_ALLOWED_PRIVATE_CIDRS),
    allowedSecretRefs: listFromEnv(env.GRIHA_HTTP_ALLOWED_SECRET_REFS),
    allowedSecretRoots: (() => {
      const configured = listFromEnv(env.GRIHA_HTTP_SECRET_ROOTS);
      return (configured.length ? configured : ["/run/secrets"]).map((entry) => path.resolve(entry));
    })(),
    allowedPorts: portsFromEnv(env.GRIHA_HTTP_ALLOWED_PORTS),
    maxTimeoutMs: defaultMax(env, "GRIHA_HTTP_MAX_TIMEOUT_MS", 30_000),
    maxBytes: defaultMax(env, "GRIHA_HTTP_MAX_RESPONSE_BYTES", 2_000_000),
    maxRedirects: defaultMax(env, "GRIHA_HTTP_MAX_REDIRECTS", 3),
    rateLimitPerMin: defaultMax(env, "GRIHA_HTTP_RATE_LIMIT_PER_MIN", 30),
  };
}

export function createHttpToolClientFromEnv(env: NodeJS.ProcessEnv = process.env): HttpToolClient {
  return new HttpToolClient({ env, policy: loadHttpToolPolicy(env) });
}

function hostMatchesList(hostname: string, list: readonly string[]): boolean {
  const host = hostname.toLowerCase();
  for (const entry of list) {
    const candidate = entry.toLowerCase();
    if (candidate === host) return true;
    if (candidate.startsWith("*.") && host.endsWith(candidate.slice(1))) return true;
  }
  return false;
}

function ipv4Octets(address: string): number[] | null {
  const parts = address.split(".").map(Number);
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) return null;
  return parts;
}

function isPrivateIpv4(address: string): boolean {
  const p = ipv4Octets(address);
  if (!p) return false;
  if (p[0] === 10 || p[0] === 127 || p[0] === 0) return true;
  if (p[0] === 169 && p[1] === 254) return true;
  if (p[0] === 192 && p[1] === 168) return true;
  if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) return true;
  if (p[0] === 100 && p[1] >= 64 && p[1] <= 127) return true;
  if (p[0] === 198 && (p[1] === 18 || p[1] === 19)) return true;
  if (p[0] >= 224) return true;
  return false;
}

function mappedIpv4(value: string): string | null {
  if (!value.startsWith("::ffff:")) return null;
  const rest = value.slice("::ffff:".length);
  if (/^\d+\.\d+\.\d+\.\d+$/.test(rest)) return rest;
  const parts = rest.split(":");
  if (parts.length !== 2) return null;
  const hi = Number.parseInt(parts[0]!, 16);
  const lo = Number.parseInt(parts[1]!, 16);
  if (!Number.isInteger(hi) || !Number.isInteger(lo) || hi < 0 || hi > 0xffff || lo < 0 || lo > 0xffff) return null;
  return `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`;
}

function isPrivateAddress(address: string): boolean {
  const value = address.toLowerCase();
  if (value === "::1" || value === "::" || value === "localhost") return true;
  if (value.startsWith("fc") || value.startsWith("fd") || value.startsWith("fe") || value.startsWith("ff")) return true;
  const mapped = mappedIpv4(value);
  if (mapped) return isPrivateIpv4(mapped);
  return isPrivateIpv4(value);
}

function ipv4InCidr(address: string, cidr: string): boolean {
  const [network, bitsRaw] = cidr.split("/");
  const bits = Number(bitsRaw);
  const addr = ipv4Octets(address);
  const netOctets = network ? ipv4Octets(network) : null;
  if (!addr || !netOctets || !Number.isInteger(bits) || bits < 0 || bits > 32) return false;
  const toNumber = (octets: number[]) => (((octets[0]! << 24) >>> 0) + (octets[1]! << 16) + (octets[2]! << 8) + octets[3]!) >>> 0;
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return (toNumber(addr) & mask) === (toNumber(netOctets) & mask);
}

function responseHeaders(raw: http.IncomingHttpHeaders): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (SENSITIVE_RESPONSE_HEADERS[key.toLowerCase()]) continue;
    out[key] = Array.isArray(value) ? value.join(", ") : value ?? "";
  }
  return out;
}

interface ResolvedTarget {
  url: URL;
  hostname: string;
  address: string;
  family: number;
  port: number;
}

export class HttpToolClient {
  private readonly policy: HttpToolPolicy;
  private readonly env: NodeJS.ProcessEnv;
  private readonly lookup: (hostname: string) => Promise<Array<{ address: string; family: number }>>;
  private readonly now: () => number;
  private readonly hits: number[] = [];
  private readonly secretResolver?: HttpSecretResolver;

  constructor(options: HttpToolClientOptions = {}) {
    this.env = options.env ?? process.env;
    this.policy = { ...loadHttpToolPolicy(this.env), ...(options.policy ?? {}) };
    this.lookup = options.lookup ?? (async (hostname) => dns.lookup(hostname, { all: true }));
    this.now = options.now ?? (() => Date.now());
    this.secretResolver = options.secretResolver;
  }

  private checkRateLimit(): void {
    const now = this.now();
    while (this.hits.length > 0 && this.hits[0]! <= now - 60_000) this.hits.shift();
    if (this.hits.length >= this.policy.rateLimitPerMin) {
      throw new HttpToolError("rate_limited", `HTTP tool rate limit exceeded (${this.policy.rateLimitPerMin}/min)`);
    }
    this.hits.push(now);
  }

  private async resolveTarget(url: URL): Promise<ResolvedTarget> {
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new HttpToolError("invalid_url", "Only http/https URLs are supported");
    }
    if (url.username || url.password) throw new HttpToolError("invalid_url", "Credentials in URL are forbidden");
    const hostname = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
    if (!hostname) throw new HttpToolError("invalid_url", "URL hostname is required");
    if (url.protocol === "http:" && !this.policy.allowHttp) {
      throw new HttpToolError("policy_denied", "Plain http is disabled; use https", { retryable: false });
    }
    if (this.policy.allowedHosts.length > 0 && !hostMatchesList(hostname, this.policy.allowedHosts)) {
      throw new HttpToolError("policy_denied", `Host is not in allowlist: ${hostname}`);
    }
    const port = url.port ? Number(url.port) : url.protocol === "https:" ? 443 : 80;
    if (!this.policy.allowedPorts.includes(port)) {
      throw new HttpToolError("policy_denied", `Port is not allowed: ${port}`);
    }

    let resolved: Array<{ address: string; family: number }>;
    if (net.isIP(hostname) !== 0) {
      resolved = [{ address: hostname, family: net.isIP(hostname) }];
    } else {
      try {
        resolved = await this.lookup(hostname);
      } catch {
        throw new HttpToolError("dns_failed", `DNS lookup failed: ${hostname}`, { retryable: true });
      }
    }
    if (resolved.length === 0) throw new HttpToolError("dns_failed", `No DNS addresses: ${hostname}`, { retryable: true });

    const hostAllowedPrivate =
      this.policy.allowPrivate ||
      hostMatchesList(hostname, this.policy.allowedPrivateHosts) ||
      this.policy.allowedPrivateCidrs.some((cidr) => ipv4InCidr(hostname, cidr));
    const cidrAllowed = (address: string): boolean => this.policy.allowedPrivateCidrs.some((cidr) => ipv4InCidr(address, cidr));
    const privateEntry = resolved.find((entry) => isPrivateAddress(entry.address));
    if (privateEntry && !hostAllowedPrivate && !cidrAllowed(privateEntry.address)) {
      throw new HttpToolError("dns_private_forbidden", `Host resolves to a private/loopback address: ${hostname}`);
    }
    const chosen = resolved.find((entry) => !isPrivateAddress(entry.address)) ?? resolved[0]!;
    return { url, hostname, address: chosen.address, family: chosen.family, port };
  }

  private async resolveSecret(
    ref: string,
    targetHost: string,
    resolver?: HttpSecretResolver,
  ): Promise<string> {
    if (ref.startsWith("secret:")) {
      const name = ref.slice("secret:".length).trim();
      if (!/^[A-Z][A-Z0-9_]{1,63}$/.test(name)) {
        throw new HttpToolError("invalid_secret_ref", "Invalid secret reference; expected secret:NAME");
      }
      if (
        this.policy.allowedSecretRefs.length > 0 &&
        !this.policy.allowedSecretRefs.includes(ref) &&
        !this.policy.allowedSecretRefs.includes("secret:*")
      ) {
        throw new HttpToolError("secret_not_allowed", "Secret reference is not in GRIHA_HTTP_ALLOWED_SECRET_REFS");
      }
      const resolve = resolver ?? this.secretResolver;
      if (!resolve) {
        throw new HttpToolError("secret_not_found", `Secret store is not available for: ${name}`);
      }
      let value: string | null | undefined;
      try {
        value = await resolve(ref, { targetHost });
      } catch (error) {
        if (error instanceof HttpToolError) throw error;
        const code = (error as { code?: unknown } | null)?.code;
        const message = error instanceof Error ? error.message : "Secret resolution failed";
        throw new HttpToolError(typeof code === "string" ? code : "secret_resolution_failed", message);
      }
      if (!value) throw new HttpToolError("secret_not_found", `Secret is not configured: ${name}`);
      if (/[\r\n]/.test(value)) throw new HttpToolError("invalid_secret", "Secret contains forbidden control characters");
      return value;
    }
    if (ref.startsWith("env:")) {
      const name = ref.slice(4).trim();
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new HttpToolError("invalid_secret_ref", "Invalid env secret ref");
      // CON-03: env: refs are opt-in only, and never resolve credentials — even if listed.
      if (FORBIDDEN_ENV_SECRET_NAME.test(name)) {
        throw new HttpToolError("secret_not_allowed", "Env secret refs must not target sensitive process variables");
      }
      if (!this.policy.allowedSecretRefs.includes(ref)) {
        throw new HttpToolError("secret_not_allowed", "Env secret reference is not listed in GRIHA_HTTP_ALLOWED_SECRET_REFS");
      }
      const value = this.env[name];
      if (!value) throw new HttpToolError("secret_not_found", `Secret env is not configured: ${name}`);
      if (/[\r\n]/.test(value)) throw new HttpToolError("invalid_secret", "Secret contains forbidden control characters");
      return value;
    }
    if (this.policy.allowedSecretRefs.length > 0 && !this.policy.allowedSecretRefs.includes(ref)) {
      throw new HttpToolError("secret_not_allowed", "Secret reference is not in GRIHA_HTTP_ALLOWED_SECRET_REFS");
    }
    if (ref.startsWith("file:")) {
      const filePath = ref.slice(5).trim();
      if (!path.isAbsolute(filePath)) throw new HttpToolError("invalid_secret_ref", "Secret file path must be absolute");
      let realPath = path.resolve(filePath);
      try {
        realPath = await fs.realpath(realPath);
      } catch {
        throw new HttpToolError("secret_not_found", "Secret file is not readable");
      }
      let allowedRoot = false;
      for (const root of this.policy.allowedSecretRoots) {
        const lexical = path.resolve(root);
        let realRoot = lexical;
        try {
          realRoot = await fs.realpath(lexical);
        } catch {
          /* root may not exist */
        }
        if (realPath === lexical || realPath === realRoot || realPath.startsWith(`${lexical}${path.sep}`) || realPath.startsWith(`${realRoot}${path.sep}`)) {
          allowedRoot = true;
          break;
        }
      }
      if (!allowedRoot) throw new HttpToolError("secret_not_allowed", "Secret file is outside GRIHA_HTTP_SECRET_ROOTS");
      const value = (await fs.readFile(realPath, "utf8")).trim();
      if (/[\r\n]/.test(value)) throw new HttpToolError("invalid_secret", "Secret contains forbidden control characters");
      return value;
    }
    if (ref === SERVER_TRUSTED_SECRET_REF) {
      throw new HttpToolError("secret_not_allowed", "server:trusted is only available to trusted server callers");
    }
    throw new HttpToolError("invalid_secret_ref", "Use env:NAME, file:/absolute/path or secret:NAME");
  }

  private useResolvedSecret(value: string | undefined): string {
    if (value === undefined || value.length === 0) {
      throw new HttpToolError("secret_not_allowed", "server:trusted requires a server-resolved secret");
    }
    if (/[\r\n]/.test(value)) throw new HttpToolError("invalid_secret", "Secret contains forbidden control characters");
    return value;
  }

  private async sendOnce(
    target: ResolvedTarget,
    method: string,
    headers: Record<string, string>,
    body: Buffer | undefined,
    timeoutMs: number,
    maxBytes: number,
  ): Promise<{ status: number; statusText: string; headers: Record<string, string>; body: Buffer }> {
    const { promise, resolve, reject } = Promise.withResolvers<{ status: number; statusText: string; headers: Record<string, string>; body: Buffer }>();
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    const lib = target.url.protocol === "https:" ? https : http;
    const requestOptions: https.RequestOptions = {
      hostname: target.address,
      port: target.port,
      path: `${target.url.pathname}${target.url.search}`,
      method,
      headers: {
        Host: target.url.host,
        "User-Agent": "griha-http/1.0",
        "Accept-Encoding": "identity",
        ...headers,
        ...(body ? { "Content-Length": String(body.length) } : {}),
      },
      ...(target.url.protocol === "https:" && net.isIP(target.hostname) === 0 ? { servername: target.hostname } : {}),
    };
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (error instanceof HttpToolError) reject(error);
      else {
        const code = (error as { code?: string } | null)?.code;
        reject(new HttpToolError(code && /CERT|TLS|SSL/i.test(code) ? "tls_error" : "request_failed", error instanceof Error ? error.message : "HTTP request failed", { retryable: true }));
      }
    };
    const req = lib.request(requestOptions, (res) => {
      const status = res.statusCode ?? 0;
      const statusText = res.statusMessage ?? "";
      const headersOut = responseHeaders(res.headers);
      const chunks: Buffer[] = [];
      let bytes = 0;
      res.on("data", (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > maxBytes) {
          res.destroy(new HttpToolError("response_too_large", `Response exceeds ${maxBytes} bytes`));
          return;
        }
        chunks.push(chunk);
      });
      res.on("end", () => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        resolve({ status, statusText, headers: headersOut, body: Buffer.concat(chunks) });
      });
      res.on("error", fail);
    });
    timer = setTimeout(() => req.destroy(new HttpToolError("timeout", `HTTP request timed out after ${timeoutMs}ms`, { retryable: true })), timeoutMs);
    req.on("error", fail);
    if (body && method !== "GET" && method !== "HEAD") req.write(body);
    req.end();
    return promise;
  }

  async request(input: HttpRequestInput, requestOptions: HttpToolRequestOptions = {}): Promise<HttpRequestResult> {
    if (!input || typeof input.url !== "string" || !input.url.trim()) {
      throw new HttpToolError("invalid_url", "url is required");
    }
    const started = this.now();
    this.checkRateLimit();

    let method = (input.method ?? "GET").toUpperCase();
    if (!ALLOWED_METHODS[method]) throw new HttpToolError("policy_denied", `Method is not allowed: ${method}`);
    const timeoutMs = Math.min(Math.max(input.timeoutMs ?? this.policy.maxTimeoutMs, 1), this.policy.maxTimeoutMs);
    const maxBytes = Math.min(Math.max(input.maxBytes ?? this.policy.maxBytes, 1), this.policy.maxBytes);
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(input.headers ?? {})) {
      if (!/^[A-Za-z0-9-]+$/.test(key) || /[\r\n]/.test(value)) throw new HttpToolError("invalid_header", `Invalid header: ${key}`);
      if (FORBIDDEN_HEADERS[key.toLowerCase()] || SENSITIVE_REQUEST_HEADERS[key.toLowerCase()]) {
        throw new HttpToolError("policy_denied", `Header is forbidden; use auth.secretRef instead: ${key}`);
      }
      headers[key] = value;
    }

    const secrets: string[] = [];
    const sensitiveHeaders = new Set<string>();
    if (input.auth) {
      if (input.auth.type !== "bearer" && input.auth.type !== "header") throw new HttpToolError("invalid_auth", "auth.type must be bearer or header");
      let targetHost = "";
      try {
        targetHost = new URL(input.url).hostname.toLowerCase();
      } catch {
        /* invalid_url is reported by resolveTarget */
      }
      const secret =
        input.auth.secretRef === SERVER_TRUSTED_SECRET_REF
          ? this.useResolvedSecret(requestOptions.resolvedSecret)
          : await this.resolveSecret(input.auth.secretRef, targetHost, requestOptions.secretResolver);
      secrets.push(secret);
      if (input.auth.type === "bearer") {
        headers.Authorization = `Bearer ${secret}`;
        sensitiveHeaders.add("authorization");
      } else {
        const headerName = input.auth.header?.trim() ?? "";
        if (!/^[A-Za-z0-9-]+$/.test(headerName) || FORBIDDEN_HEADERS[headerName.toLowerCase()]) {
          throw new HttpToolError("invalid_auth", "auth.header is invalid");
        }
        headers[headerName] = secret;
        sensitiveHeaders.add(headerName.toLowerCase());
      }
    }

    let body: Buffer | undefined;
    if (input.json !== undefined) {
      if (input.body !== undefined) throw new HttpToolError("invalid_body", "Use either json or body, not both");
      body = Buffer.from(JSON.stringify(input.json), "utf8");
      if (!Object.keys(headers).some((h) => h.toLowerCase() === "content-type")) headers["Content-Type"] = "application/json";
    } else if (input.body !== undefined) {
      body = input.bodyEncoding === "base64" ? Buffer.from(input.body, "base64") : Buffer.from(input.body, "utf8");
    }

    let current = new URL(input.url);
    if (input.query) {
      for (const [key, value] of Object.entries(input.query)) {
        if (value !== undefined) current.searchParams.append(key, String(value));
      }
    }
    const redirects: string[] = [];
    const followRedirects = input.followRedirects === true;

    for (let hop = 0; hop <= this.policy.maxRedirects; hop++) {
      const target = await this.resolveTarget(current);
      const response = await this.sendOnce(target, method, headers, body, timeoutMs, maxBytes);
      if (followRedirects && response.status >= 300 && response.status < 400 && response.headers.location) {
        if (redirects.length >= this.policy.maxRedirects) {
          throw new HttpToolError("redirect_blocked", `Too many redirects (max ${this.policy.maxRedirects})`);
        }
        const next = new URL(response.headers.location, current);
        if (next.origin !== current.origin) {
          for (const key of Object.keys(headers)) {
            if (sensitiveHeaders.has(key.toLowerCase()) || SENSITIVE_REQUEST_HEADERS[key.toLowerCase()]) delete headers[key];
          }
        }
        redirects.push(next.href);
        if (response.status === 303 || ((response.status === 301 || response.status === 302) && method !== "GET" && method !== "HEAD")) {
          method = "GET";
          body = undefined;
          delete headers["Content-Type"];
          delete headers["Content-Length"];
        }
        current = next;
        continue;
      }
      if (response.body.length > maxBytes) throw new HttpToolError("response_too_large", `Response exceeds ${maxBytes} bytes`);
      const contentType = (response.headers["content-type"] ?? "").toLowerCase();
      const requestedFormat = input.responseFormat ?? "auto";
      const encoding: "text" | "base64" =
        requestedFormat === "base64"
          ? "base64"
          : requestedFormat === "text" || requestedFormat === "json"
            ? "text"
            : contentType === "" || contentType.startsWith("text/") || contentType.includes("json") || contentType.includes("xml") || contentType.includes("javascript")
              ? "text"
              : "base64";
      let outBody = encoding === "base64" ? response.body.toString("base64") : response.body.toString("utf8");
      for (const secret of secrets) {
        if (secret) outBody = outBody.split(secret).join("[REDACTED]");
      }
      const outHeaders: Record<string, string> = {};
      for (const [key, value] of Object.entries(response.headers)) {
        let redacted = value;
        for (const secret of secrets) {
          if (secret) redacted = redacted.split(secret).join("[REDACTED]");
        }
        outHeaders[key] = redacted;
      }
      return {
        ok: true,
        url: current.href,
        status: response.status,
        statusText: response.statusText,
        headers: outHeaders,
        body: outBody,
        bodyEncoding: encoding,
        truncated: false,
        bytes: response.body.length,
        durationMs: this.now() - started,
        redirects,
      };
    }

    throw new HttpToolError("redirect_blocked", `Too many redirects (max ${this.policy.maxRedirects})`);
  }
}
