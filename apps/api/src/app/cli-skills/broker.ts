import type { AppSecretVault } from "@griha/secretary-data";
import type { HttpSecretResolver, HttpToolClient, HttpToolPolicy } from "@griha/http-client";
import { isPrivateHostname, validateJsonSchema, type CliSkillManifestV2, type SkillOperationV2 } from "@griha/skills";

const SECRET_VALUE_PATTERNS = [
  /\bBearer\s+[a-z0-9._~+/=-]{8,}/gi,
  /\bsk-[a-z0-9_-]{8,}\b/gi,
  /\bghp_[a-z0-9]{8,}\b/gi,
  /\bgithub_pat_[a-z0-9_]{8,}\b/gi,
];

export interface BrokerCallContext {
  tenantId: string;
  userId: string;
  /** When true, authorization checks by the caller already happened (e.g. approved replay/revert). */
  approved?: boolean;
}

export interface BrokerOperationResult {
  ok: boolean;
  status?: number;
  body?: unknown;
  error?: string;
  errorCode?: string;
  message?: string;
  durationMs: number;
  bytes: number;
  redacted?: boolean;
  /** Host-only metadata, stripped before reaching the sandbox. */
  hostSecret?: string;
}

export interface HostBrokerOptions {
  now?: () => number;
  testBaseUrl?: string;
  testMode?: boolean;
  maxBytes?: number;
  timeoutMs?: number;
}

export function buildSkillOperationRequest(
  manifest: CliSkillManifestV2,
  operation: SkillOperationV2,
  input: Record<string, unknown>,
): { url: string; method: string; query?: Record<string, string | number | boolean>; json?: unknown } {
  const used = new Set<string>();
  const pathWithValues = operation.path.replace(/\{([a-zA-Z0-9_]+)\}/g, (_match, name: string) => {
    const value = input[name];
    if (value === undefined || value === null || String(value).trim() === "") throw new BrokerError("validation-error", `missing path parameter: ${name}`);
    used.add(name);
    return encodeURIComponent(String(value));
  });
  const url = new URL(`${manifest.base_url.replace(/\/+$/u, "")}${pathWithValues.startsWith("/") ? pathWithValues : `/${pathWithValues}`}`);
  const query: Record<string, string | number | boolean> = {};
  const body: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (used.has(key) || value === undefined) continue;
    if (operation.method === "GET" || operation.method === "HEAD") {
      if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") query[key] = value;
      else query[key] = JSON.stringify(value);
    } else {
      body[key] = value;
    }
  }
  if (operation.method === "GET" || operation.method === "HEAD") {
    return { url: url.toString(), method: operation.method, ...(Object.keys(query).length ? { query } : {}) };
  }
  return { url: url.toString(), method: operation.method, ...(Object.keys(body).length ? { json: body } : {}) };
}

export class BrokerError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "BrokerError";
  }
}

function redactString(value: string, secret?: string): { value: string; redacted: boolean } {
  let out = value;
  let redacted = false;
  if (secret && secret.length >= 6 && out.includes(secret)) {
    out = out.split(secret).join("<REDACTED>");
    redacted = true;
  }
  for (const pattern of SECRET_VALUE_PATTERNS) {
    if (pattern.test(out)) {
      pattern.lastIndex = 0;
      out = out.replace(pattern, "<REDACTED>");
      redacted = true;
    }
    pattern.lastIndex = 0;
  }
  return { value: out, redacted };
}

function redactValue(value: unknown, secret?: string): { value: unknown; redacted: boolean } {
  if (typeof value === "string") return redactString(value, secret);
  if (Array.isArray(value)) {
    let redacted = false;
    const out = value.map((item) => {
      const next = redactValue(item, secret);
      redacted ||= next.redacted;
      return next.value;
    });
    return { value: out, redacted };
  }
  if (value && typeof value === "object") {
    let redacted = false;
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (/^(?:authorization|proxy-authorization|cookie|set-cookie)$/i.test(key)) {
        out[key] = "<REDACTED>";
        redacted = true;
        continue;
      }
      const next = redactValue(child, secret);
      redacted ||= next.redacted;
      out[key] = next.value;
    }
    return { value: out, redacted };
  }
  return { value, redacted: false };
}

/**
 * Host-side secret / HTTP broker.
 *
 * The sandboxed CLI never sees API secrets and never performs network calls.
 * Every operation resolves its `secret:NAME` reference per request and goes
 * through host-side host/SSRF policy.
 */
export class HostSecretBroker {
  private readonly now: () => number;
  private readonly testMode: boolean;
  private readonly testBaseUrl: string;
  private readonly maxBytes: number;
  private readonly timeoutMs: number;

  constructor(
    private readonly vault: AppSecretVault,
    private readonly httpClient: HttpToolClient,
    opts: HostBrokerOptions = {},
  ) {
    this.now = opts.now ?? Date.now;
    this.testMode = opts.testMode ?? process.env.GRIHA_CLI_SKILL_TEST_MODE === "1";
    this.testBaseUrl = opts.testBaseUrl ?? (process.env.GRIHA_CLI_SKILL_TEST_BASE_URL ?? "");
    this.maxBytes = opts.maxBytes ?? 256_000;
    this.timeoutMs = opts.timeoutMs ?? 15_000;
  }

  private secretResolver(tenantId: string, userId: string, captured: { value?: string }): HttpSecretResolver {
    return (ref, context) => {
      if (!ref.startsWith("secret:")) return null;
      try {
        const meta = this.vault.metadata({ tenantId, userId, ref });
        if (!meta) return null;
        const value =
          meta.usageMode === "single_use"
            ? this.vault.claimForRequest({ tenantId, userId, ref, targetHost: context.targetHost }).value
            : this.vault.resolveRef({ tenantId, userId, ref, targetHost: context.targetHost });
        if (!value) return null;
        captured.value = value;
        return value;
      } catch {
        return null;
      }
    };
  }

  async executeOperation(manifest: CliSkillManifestV2, operationId: string, input: Record<string, unknown>, ctx: BrokerCallContext): Promise<BrokerOperationResult> {
    const started = this.now();
    const operation = manifest.operations.find((op) => op.id === operationId);
    if (!operation) {
      return { ok: false, error: "skill-operation-not-found", errorCode: "skill-operation-not-found", durationMs: 0, bytes: 0 };
    }
    const inputErrors = validateJsonSchema(operation.input_schema, input);
    if (inputErrors.length > 0) {
      return {
        ok: false,
        error: "validation-error",
        errorCode: "validation-error",
        message: inputErrors.slice(0, 5).join("; "),
        durationMs: this.now() - started,
        bytes: 0,
      };
    }
    const write = operation.method !== "GET" && operation.method !== "HEAD";
    if (operation.idempotency_key === "required" && write) {
      const key = input.idempotency_key;
      if (typeof key !== "string" || !key.trim()) {
        return {
          ok: false,
          error: "validation-error",
          errorCode: "validation-error",
          message: "idempotency_key is required for this write operation",
          durationMs: this.now() - started,
          bytes: 0,
        };
      }
    }
    let built: ReturnType<typeof buildSkillOperationRequest>;
    try {
      built = buildSkillOperationRequest(manifest, operation, input);
    } catch (error) {
      const code = error instanceof BrokerError ? error.code : "validation-error";
      return { ok: false, error: code, errorCode: code, message: error instanceof Error ? error.message : String(error), durationMs: this.now() - started, bytes: 0 };
    }
    let targetUrl: URL;
    try {
      targetUrl = new URL(built.url);
    } catch {
      return { ok: false, error: "validation-error", errorCode: "validation-error", message: "invalid operation url", durationMs: this.now() - started, bytes: 0 };
    }
    const allowedHosts = new Set(manifest.allowed_hosts.map((host) => host.toLowerCase()));
    if (!allowedHosts.has(targetUrl.hostname.toLowerCase())) {
      return { ok: false, error: "policy-denied", errorCode: "policy-denied", message: `host not allowed: ${targetUrl.hostname}`, durationMs: this.now() - started, bytes: 0 };
    }
    if (isPrivateHostname(targetUrl.hostname) && !(this.testMode && this.testBaseUrl)) {
      return { ok: false, error: "policy-denied", errorCode: "policy-denied", message: `private host denied: ${targetUrl.hostname}`, durationMs: this.now() - started, bytes: 0 };
    }
    const originalHost = targetUrl.hostname;
    if (this.testMode && this.testBaseUrl) {
      // Test-only override: route requests to a local mock API while keeping manifest policy checks.
      const override = new URL(this.testBaseUrl);
      const rewritten = new URL(targetUrl.pathname + targetUrl.search, override.origin);
      targetUrl = rewritten;
      built = { ...built, url: rewritten.toString() };
    }
    const captured: { value?: string } = {};
    let auth: { type: "bearer" | "header"; secretRef: string; header?: string } | undefined;
    if (manifest.auth) {
      auth = {
        type: manifest.auth.placement === "header" ? "header" : "bearer",
        secretRef: manifest.auth.secret_ref,
        ...(manifest.auth.header ? { header: manifest.auth.header } : {}),
      };
    }
    // Resolve the secret host-side first so a missing secret is a clean failure (and never thrown from inside HTTP client in an opaque way).
    if (manifest.auth) {
      const resolver = this.secretResolver(ctx.tenantId, ctx.userId, captured);
      try {
        const resolved = await resolver(manifest.auth.secret_ref, { targetHost: originalHost });
        if (!resolved) {
          return {
            ok: false,
            error: "skill-secret-missing",
            errorCode: "skill-secret-missing",
            message: `secret not found: ${manifest.auth.secret_ref}`,
            durationMs: this.now() - started,
            bytes: 0,
          };
        }
        captured.value = resolved;
      } catch (error) {
        return {
          ok: false,
          error: "skill-secret-missing",
          errorCode: "skill-secret-missing",
          message: error instanceof Error ? error.message : "secret lookup failed",
          durationMs: this.now() - started,
          bytes: 0,
        };
      }
    }
    const resolvedSecret = captured.value;
    const perRequestResolver: HttpSecretResolver = (_ref, context) => {
      // For single-use secrets the first resolution above consumed the claim; reuse it for this request only.
      if (resolvedSecret) {
        try {
          const meta = manifest.auth ? this.vault.metadata({ tenantId: ctx.tenantId, userId: ctx.userId, ref: manifest.auth.secret_ref }) : undefined;
          if (meta?.usageMode === "single_use") return resolvedSecret;
        } catch {
          /* fall through to normal resolution */
        }
        return resolvedSecret;
      }
      return this.secretResolver(ctx.tenantId, ctx.userId, captured)(_ref, context);
    };
    try {
      const response = await this.httpClient.request(
        {
          url: built.url,
          method: built.method,
          ...(built.query ? { query: built.query } : {}),
          ...(built.json !== undefined ? { json: built.json } : {}),
          ...(auth ? { auth } : {}),
          timeoutMs: Math.min(this.timeoutMs, manifest.limits.timeout_ms),
          maxBytes: Math.min(this.maxBytes, manifest.limits.max_output_bytes),
          responseFormat: "auto",
        },
        { secretResolver: perRequestResolver },
      );
      let parsedBody: unknown;
      try {
        parsedBody = JSON.parse(response.body) as unknown;
      } catch {
        parsedBody = response.body;
      }
      const redacted = redactValue(parsedBody, captured.value);
      const okStatus = response.status >= 200 && response.status < 300;
      if (!okStatus) {
        return {
          ok: false,
          status: response.status,
          body: redacted.value,
          error: "upstream-http-error",
          errorCode: `http_${response.status}`,
          message: `upstream returned HTTP ${response.status}`,
          durationMs: response.durationMs,
          bytes: response.bytes,
          ...(redacted.redacted ? { redacted: true } : {}),
        };
      }
      const outputErrors = validateJsonSchema(operation.output_schema, redacted.value);
      if (outputErrors.length > 0) {
        return {
          ok: false,
          status: response.status,
          body: redacted.value,
          error: "invalid-skill-output",
          errorCode: "invalid-skill-output",
          message: outputErrors.slice(0, 5).join("; "),
          durationMs: response.durationMs,
          bytes: response.bytes,
          ...(redacted.redacted ? { redacted: true } : {}),
        };
      }
      const serialized = JSON.stringify(redacted.value);
      const bytes = Buffer.byteLength(serialized ?? "", "utf8");
      if (bytes > manifest.limits.max_output_bytes) {
        return {
          ok: false,
          status: response.status,
          error: "output-limit",
          errorCode: "output-limit",
          message: `response ${bytes} bytes exceeds max_output_bytes ${manifest.limits.max_output_bytes}`,
          durationMs: response.durationMs,
          bytes,
        };
      }
      return {
        ok: true,
        status: response.status,
        body: redacted.value,
        durationMs: response.durationMs,
        bytes,
        ...(redacted.redacted ? { redacted: true } : {}),
      };
    } catch (error) {
      const rawMessage = error instanceof Error ? error.message : String(error);
      const rawCode = error && typeof error === "object" && "code" in error && typeof error.code === "string" ? error.code : "";
      const redactedMessage = redactString(rawMessage, captured.value);
      const isTimeout = /timeout|abort/i.test(rawCode) || /timeout/i.test(rawMessage);
      const isTooLarge = rawCode === "response_too_large";
      return {
        ok: false,
        error: isTooLarge ? "output-limit" : isTimeout ? "timeout" : "upstream-http-error",
        errorCode: isTooLarge ? "output-limit" : isTimeout ? "timeout" : rawCode || "request_failed",
        message: redactedMessage.value,
        durationMs: this.now() - started,
        bytes: 0,
        ...(redactedMessage.redacted ? { redacted: true } : {}),
      };
    }
  }
}
