/**
 * Canonical provider/model config for the Telegram agent.
 *
 * PWA/API stores the active provider in `secretary.sqlite.provider_configs`.
 * The Telegram process must read the same source of truth instead of silently
 * using a stale `config.json` copy. `config.json` still supplies Telegram
 * settings (botToken, allowedUserIds, etc.) and acts as a legacy fallback when
 * no canonical provider is configured.
 */
import { loadConfig, resolveMasterKey } from "@griha/config";
import { openSecretaryStore, type SecretaryStore } from "@griha/secretary-data";
import { decryptSecret, providerKeyAad } from "@griha/providers";
import type { GrishAiConfig, GrishAiProvider, ModelConfig } from "@griha/shared-types";

type ModelConfigWithFlash = GrishAiConfig["models"] & { flash?: ModelConfig };

const KIND_MAP: Record<string, GrishAiProvider> = {
  deepseek: "deepseek",
  openai: "openai",
  anthropic: "anthropic",
  gemini: "google",
  openai_compatible: "custom",
  mock: "custom",
  ollama: "custom",
};

export interface CanonicalProviderInfo {
  id: string;
  tenantId: string;
  userId: string;
  kind: string;
  baseUrl?: string;
  models: { main: string; fast?: string; reasoning?: string; vision?: string };
  apiKey?: string;
}

function readCanonicalProviderInfo(preferredTelegramId?: string): CanonicalProviderInfo | null {
  let store: SecretaryStore | null = null;
  try {
    store = openSecretaryStore();
    const enabled = store.listAllProviders().filter((item) => item.enabled);
    const preferredUser = preferredTelegramId ? store.getUserByTelegramId(preferredTelegramId) : null;
    const provider =
      (preferredUser
        ? enabled.find((item) => item.tenantId === preferredUser.tenantId && item.userId === preferredUser.id)
        : undefined) ?? enabled[0];
    if (!provider) return null;
    let apiKey: string | undefined;
    if (provider.apiKeyEncrypted) {
      try {
        apiKey = decryptSecret(
          provider.apiKeyEncrypted,
          resolveMasterKey(),
          providerKeyAad(provider.tenantId, provider.userId, "provider"),
        );
      } catch {
        return null;
      }
    }
    return {
      id: provider.id,
      tenantId: provider.tenantId,
      userId: provider.userId,
      kind: provider.kind,
      ...(provider.baseUrl ? { baseUrl: provider.baseUrl } : {}),
      models: provider.models,
      ...(apiKey ? { apiKey } : {}),
    };
  } catch {
    return null;
  } finally {
    store?.close();
  }
}

export function applyCanonicalProvider(
  base: GrishAiConfig | null,
  provider: CanonicalProviderInfo | null,
): GrishAiConfig | null {
  if (!provider) return base;
  const mapped = KIND_MAP[provider.kind];
  if (!mapped) return base;
  const mainModel = provider.models.main;
  const fastModel = provider.models.fast ?? mainModel;
  const visionModel = provider.models.vision ?? mainModel;
  const apiKey = provider.apiKey ?? base?.apiKey;
  const baseUrl = provider.baseUrl;
  const shared: ModelConfig = {
    provider: mapped,
    model: mainModel,
    ...(apiKey ? { apiKey } : {}),
    ...(baseUrl ? { baseUrl } : {}),
  };
  const models: ModelConfigWithFlash = {
    ...(base?.models ?? {}),
    main: shared,
    vision: { ...shared, model: visionModel },
    flash: { ...shared, model: fastModel },
  };
  return {
    ...(base ?? { version: 1, setupCompletedAt: new Date().toISOString() }),
    provider: mapped,
    model: mainModel,
    ...(apiKey ? { apiKey } : {}),
    ...(baseUrl ? { baseUrl } : {}),
    models,
  };
}

/** Resolve the effective config: canonical SQLite provider overrides config.json. */
export function loadEffectiveConfig(): GrishAiConfig | null {
  const base = loadConfig();
  return applyCanonicalProvider(base, readCanonicalProviderInfo(base?.ownerUserId));
}
