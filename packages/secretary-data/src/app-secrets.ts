import {
  APP_SECRET_NAME_PATTERN,
  APP_SECRET_REF_PREFIX,
  captureSecretsInText,
  appSecretAad,
  decryptAppSecret,
  encryptAppSecret,
  redactSecretTokens,
  type AppSecretMetadata,
} from "@griha/secretary-core";
import { resolveMasterKey } from "@griha/config";
import type { SecretaryStore } from "./store.js";

export type AppSecretErrorCode = "invalid_secret_ref" | "secret_not_found" | "secret_not_allowed";

export class AppSecretError extends Error {
  readonly code: AppSecretErrorCode;

  constructor(code: AppSecretErrorCode, message: string) {
    super(message);
    this.name = "AppSecretError";
    this.code = code;
  }
}

function hostMatches(boundHost: string, targetHost: string): boolean {
  const bound = boundHost.toLowerCase().replace(/^www\./, "");
  const target = targetHost.toLowerCase().replace(/^www\./, "");
  if (bound === target) return true;
  if (bound.startsWith("*.") && target.endsWith(bound.slice(1))) return true;
  return target.endsWith(`.${bound}`);
}

/**
 * Encrypted per-user secret vault over secretary.sqlite.
 * Both griha-api and griha-ai share the same database and master key.
 */
export class AppSecretVault {
  constructor(
    private readonly store: SecretaryStore,
    private readonly masterKey: Buffer = resolveMasterKey(),
  ) {}

  save(input: {
    tenantId: string;
    userId: string;
    name: string;
    value: string;
    host?: string;
    hint?: string;
  }): AppSecretMetadata {
    if (!APP_SECRET_NAME_PATTERN.test(input.name)) {
      throw new Error("invalid_secret_name");
    }
    if (!input.value || /[\r\n]/.test(input.value)) {
      throw new Error("invalid_secret_value");
    }
    const ciphertext = encryptAppSecret(
      input.value,
      this.masterKey,
      appSecretAad(input.tenantId, input.userId, input.name),
    );
    return this.store.upsertAppSecret({
      tenantId: input.tenantId,
      userId: input.userId,
      name: input.name,
      ciphertext,
      ...(input.host ? { host: input.host.toLowerCase() } : {}),
      ...(input.hint ? { hint: input.hint } : {}),
    });
  }

  list(tenantId: string, userId: string): AppSecretMetadata[] {
    return this.store.listAppSecrets(tenantId, userId);
  }

  delete(tenantId: string, userId: string, name: string): boolean {
    return this.store.deleteAppSecret(tenantId, userId, name);
  }

  /** Resolve a `secret:NAME` reference, enforcing the stored host binding. */
  resolveRef(input: {
    tenantId: string;
    userId: string;
    ref: string;
    targetHost?: string;
  }): string | undefined {
    if (!input.ref.startsWith(APP_SECRET_REF_PREFIX)) return undefined;
    const name = input.ref.slice(APP_SECRET_REF_PREFIX.length).trim();
    if (!APP_SECRET_NAME_PATTERN.test(name)) {
      throw new AppSecretError("invalid_secret_ref", "Invalid secret reference");
    }
    const record = this.store.getAppSecretRecord(input.tenantId, input.userId, name);
    if (!record) {
      throw new AppSecretError("secret_not_found", `Secret is not configured: ${name}`);
    }
    if (record.host) {
      if (!input.targetHost || !hostMatches(record.host, input.targetHost)) {
        throw new AppSecretError("secret_not_allowed", `Secret ${name} is bound to host ${record.host}`);
      }
    }
    const value = decryptAppSecret(
      record.ciphertext,
      this.masterKey,
      appSecretAad(input.tenantId, input.userId, name),
    );
    if (!value || /[\r\n]/.test(value)) {
      throw new AppSecretError("invalid_secret_ref", "Stored secret is invalid");
    }
    return value;
  }
}

/**
 * Capture secret-looking tokens from a user message, persist them encrypted
 * when allowed, and return the message with tokens replaced by secret refs.
 * Group/untrusted messages are redacted without persistence.
 */
export function captureAndStoreSecrets(input: {
  store: SecretaryStore;
  vault: AppSecretVault;
  tenantId: string;
  userId: string;
  text: string;
  source: "pwa" | "telegram";
  persist?: boolean;
}): { text: string; secrets: AppSecretMetadata[] } {
  const captured = captureSecretsInText(input.text);
  if (captured.secrets.length === 0) return { text: input.text, secrets: [] };
  if (input.persist === false) {
    return { text: redactSecretTokens(input.text).text, secrets: [] };
  }
  const saved: AppSecretMetadata[] = [];
  for (const secret of captured.secrets) {
    const meta = input.vault.save({
      tenantId: input.tenantId,
      userId: input.userId,
      name: secret.name,
      value: secret.token,
      ...(secret.host ? { host: secret.host } : {}),
      ...(secret.hint ? { hint: secret.hint } : {}),
    });
    input.store.appendAudit({
      tenantId: input.tenantId,
      userId: input.userId,
      action: "secret.saved",
      targetType: "secret",
      targetId: meta.name,
      meta: {
        name: meta.name,
        ...(meta.host ? { host: meta.host } : {}),
        source: input.source,
      },
    });
    saved.push(meta);
  }
  return { text: captured.text, secrets: saved };
}
