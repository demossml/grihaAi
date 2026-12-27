import * as webPush from "web-push";
import type { SecretaryStore } from "@griha/secretary-data";

export type VapidSource = "env" | "store" | "generated" | "none" | "invalid";

export interface VapidConfig {
  configured: boolean;
  source: VapidSource;
  subject: string;
  publicKey: string;
  privateKey: string;
  error?: string;
}

export interface PublicVapidStatus {
  configured: boolean;
  source: VapidSource;
  subject: string;
  public_key?: string;
  error?: string;
}

function resolveSubject(env: NodeJS.ProcessEnv, storedSubject?: string): string {
  const explicit = env.GRIHA_VAPID_SUBJECT?.trim();
  if (explicit) return explicit;
  const appUrl = env.GRIHA_APP_URL?.trim().replace(/\/+$/, "");
  if (appUrl && /^https?:\/\//i.test(appUrl)) {
    try {
      const parsed = new URL(appUrl);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") return appUrl;
    } catch {
      // ignore malformed app URL and fall back to stored/default subject
    }
  }
  if (storedSubject && (storedSubject.startsWith("mailto:") || /^https?:\/\//i.test(storedSubject))) return storedSubject;
  return "mailto:griha@67coffee.ru";
}

function validateKeys(subject: string, publicKey: string, privateKey: string): string | null {
  try {
    webPush.setVapidDetails(subject, publicKey, privateKey);
    return null;
  } catch {
    return "vapid_keys_invalid";
  }
}

/**
 * Resolve VAPID keys for Web Push.
 * Priority: complete env pair -> persisted DB pair -> auto-generated DB pair.
 * A half-configured env pair is reported as invalid instead of silently generating a different pair.
 */
export function resolveVapidConfig(store?: SecretaryStore, env: NodeJS.ProcessEnv = process.env): VapidConfig {
  const envPublic = env.GRIHA_VAPID_PUBLIC_KEY?.trim() ?? "";
  const envPrivate = env.GRIHA_VAPID_PRIVATE_KEY?.trim() ?? "";
  if (envPublic || envPrivate) {
    const subject = resolveSubject(env);
    if (!envPublic || !envPrivate) {
      return {
        configured: false,
        source: "invalid",
        subject,
        publicKey: envPublic,
        privateKey: envPrivate,
        error: "vapid_partial_keys",
      };
    }
    const invalid = validateKeys(subject, envPublic, envPrivate);
    if (invalid) {
      return { configured: false, source: "invalid", subject, publicKey: envPublic, privateKey: envPrivate, error: invalid };
    }
    return { configured: true, source: "env", subject, publicKey: envPublic, privateKey: envPrivate };
  }

  if (!store) {
    const subject = resolveSubject(env);
    return { configured: false, source: "none", subject, publicKey: "", privateKey: "", error: "push_not_configured" };
  }

  let row = store.getPushVapidKeys();
  let source: VapidSource = row ? "store" : "generated";
  if (!row) {
    const generated = webPush.generateVAPIDKeys();
    store.insertPushVapidKeysIfAbsent({
      publicKey: generated.publicKey,
      privateKey: generated.privateKey,
      subject: resolveSubject(env),
    });
    row = store.getPushVapidKeys();
  }
  if (!row) {
    return {
      configured: false,
      source: "none",
      subject: resolveSubject(env),
      publicKey: "",
      privateKey: "",
      error: "push_key_persist_failed",
    };
  }
  const subject = resolveSubject(env, row.subject);
  const invalid = validateKeys(subject, row.publicKey, row.privateKey);
  if (invalid) {
    return {
      configured: false,
      source: "invalid",
      subject,
      publicKey: row.publicKey,
      privateKey: row.privateKey,
      error: invalid,
    };
  }
  return { configured: true, source, subject, publicKey: row.publicKey, privateKey: row.privateKey };
}

export function publicVapidStatus(config: VapidConfig): PublicVapidStatus {
  return {
    configured: config.configured,
    source: config.source,
    subject: config.subject,
    ...(config.configured ? { public_key: config.publicKey } : {}),
    ...(config.error ? { error: config.error } : {}),
  };
}
