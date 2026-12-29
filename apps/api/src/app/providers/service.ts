import type { ProviderConfig, ProviderConfigPublic, ProviderKind, ProviderModels, User } from "@griha/secretary-core";
import type { SecretaryStore } from "@griha/secretary-data";
import { toPublicProvider } from "@griha/secretary-data";
import {
  decryptSecret,
  encryptSecret,
  providerKeyAad,
  createProviderAdapter,
  ProviderError,
  ProviderUrlError,
  DEFAULT_DEEPSEEK_BASE_URL,
  providerUrlPolicyForKind,
  validateProviderBaseUrl,
  PROVIDER_DESCRIPTORS,
  defaultModelsFor,
  legacyModelsFor,
} from "@griha/providers";
import type { SecretaryAppConfig } from "../config.js";
import { AppError } from "../errors.js";

export interface ProviderCreateInput {
  kind: ProviderKind;
  label?: string;
  baseUrl?: string;
  models?: Partial<ProviderModels>;
  apiKey?: string;
  enabled?: boolean;
  limits?: ProviderConfig["limits"];
}

export interface ProviderUpdateInput {
  label?: string;
  baseUrl?: string;
  models?: Partial<ProviderModels>;
  apiKey?: string;
  enabled?: boolean;
  limits?: ProviderConfig["limits"];
}

export interface ProviderRuntimeConfig {
  config: ProviderConfig;
  apiKey: string;
}

export function defaultModels(kind: ProviderKind): ProviderModels {
  return defaultModelsFor(kind);
}

function defaultBaseUrl(kind: ProviderKind): string | undefined {
  if (kind === "deepseek") return DEFAULT_DEEPSEEK_BASE_URL;
  if (kind === "mock") return undefined;
  return undefined;
}

export class ProviderService {
  constructor(
    private readonly store: SecretaryStore,
    private readonly config: SecretaryAppConfig,
    private readonly fetchImpl?: typeof fetch,
  ) {}

  getFetchImpl(): typeof fetch {
    return this.fetchImpl ?? fetch;
  }

  private validateBaseUrl(kind: ProviderKind, raw: string | undefined): string | undefined {
    const value = raw ?? defaultBaseUrl(kind);
    if (!value) return undefined;
    try {
      return validateProviderBaseUrl(value, providerUrlPolicyForKind(kind));
    } catch (error) {
      if (error instanceof ProviderUrlError) throw new AppError(400, "provider_base_url_forbidden", { reason: error.code });
      throw error;
    }
  }

  list(user: User): ProviderConfigPublic[] {
    return this.store.listProviders(user.tenantId, user.id).map((config) => this.publicProvider(config));
  }

  private warnedLegacy = new Set<string>();

  private publicProvider(config: ProviderConfig): ProviderConfigPublic {
    const publicConfig = toPublicProvider(config);
    const legacyModels = config.models ? legacyModelsFor(config.kind, config.models) : [];
    return legacyModels.length ? { ...publicConfig, legacyModels } : publicConfig;
  }

  /**
   * Existing configs created before the model catalog update may still point at
   * retired slugs (deepseek-chat / deepseek-reasoner). Warn once per config; with
   * GRIHA_MIGRATE_LEGACY_MODELS=1 substitute current defaults and persist.
   */
  private migrateLegacyModels(config: ProviderConfig): ProviderConfig {
    if (!config.models) return config;
    const legacy = legacyModelsFor(config.kind, config.models);
    if (!legacy.length) return config;
    if (process.env.GRIHA_MIGRATE_LEGACY_MODELS === "1") {
      const defaults = defaultModels(config.kind);
      const next: ProviderModels = { ...config.models, ...defaults, ...(config.models.main === undefined ? {} : { main: legacy.includes(config.models.main) ? defaults.main : config.models.main }) };
      for (const role of ["fast", "reasoning", "vision"] as const) {
        const current = config.models[role];
        const fallback = defaults[role];
        if (current && !legacy.includes(current)) next[role] = current;
        else if (fallback) next[role] = fallback;
        else delete next[role];
      }
      const updated = this.store.updateProvider(config.id, { models: next }) ?? config;
      this.store.appendAudit({
        tenantId: config.tenantId,
        userId: config.userId,
        action: "provider.models.migrated",
        targetType: "provider",
        targetId: config.id,
        meta: { from: legacy, to: next },
      });
      return updated;
    }
    if (!this.warnedLegacy.has(config.id)) {
      this.warnedLegacy.add(config.id);
      this.store.appendAudit({
        tenantId: config.tenantId,
        userId: config.userId,
        action: "provider.models.legacy_warning",
        targetType: "provider",
        targetId: config.id,
        meta: { legacyModels: legacy },
      });
    }
    return config;
  }

  create(user: User, input: ProviderCreateInput): ProviderConfigPublic {
    const kind = input.kind;
    if (!PROVIDER_DESCRIPTORS[kind]?.capabilities.implemented) {
      throw new AppError(400, "provider_not_supported", { kind });
    }
    const models: ProviderModels = {
      ...defaultModels(kind),
      ...(input.models ?? {}),
      main: input.models?.main?.trim() || defaultModels(kind).main,
    };
    const apiKey = input.apiKey?.trim() ?? "";
    if (kind !== "mock" && kind !== "ollama" && !apiKey) {
      throw new AppError(400, "api_key_required");
    }
    const encrypted = apiKey
      ? encryptSecret(apiKey, this.config.masterKey, providerKeyAad(user.tenantId, user.id, "provider"))
      : undefined;
    const baseUrl = this.validateBaseUrl(kind, input.baseUrl);
    const created = this.store.createProvider({
      tenantId: user.tenantId,
      userId: user.id,
      kind,
      ...(input.label ? { label: input.label } : {}),
      ...(baseUrl ? { baseUrl } : {}),
      models,
      ...(encrypted ? { apiKeyEncrypted: encrypted } : {}),
      ...(apiKey ? { keyHint: apiKey.slice(-4) } : {}),
      enabled: input.enabled ?? true,
      ...(input.limits ? { limits: input.limits } : {}),
    });
    this.store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "provider.create", targetType: "provider", targetId: created.id, meta: { kind } });
    return toPublicProvider(created);
  }

  update(user: User, id: string, input: ProviderUpdateInput): ProviderConfigPublic {
    const current = this.store.getProvider(id);
    if (!current || current.tenantId !== user.tenantId || current.userId !== user.id) {
      throw new AppError(404, "provider_not_found");
    }
    const baseUrl = input.baseUrl !== undefined ? this.validateBaseUrl(current.kind, input.baseUrl) : undefined;
    const encrypted =
      typeof input.apiKey === "string" && input.apiKey.trim()
        ? encryptSecret(input.apiKey.trim(), this.config.masterKey, providerKeyAad(user.tenantId, user.id, "provider"))
        : undefined;
    const updated = this.store.updateProvider(id, {
      ...(input.label !== undefined ? { label: input.label } : {}),
      ...(baseUrl !== undefined ? { baseUrl } : {}),
      ...(input.models ? { models: { ...current.models, ...input.models, main: input.models.main?.trim() || current.models.main } } : {}),
      ...(encrypted ? { apiKeyEncrypted: encrypted } : {}),
      ...(encrypted && typeof input.apiKey === "string" ? { keyHint: input.apiKey.trim().slice(-4) } : {}),
      ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
      ...(input.limits !== undefined ? { limits: input.limits } : {}),
    });
    if (!updated) throw new AppError(404, "provider_not_found");
    this.store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "provider.update", targetType: "provider", targetId: id });
    return toPublicProvider(updated);
  }

  delete(user: User, id: string): void {
    const ok = this.store.deleteProvider(id, user.tenantId, user.id);
    if (!ok) throw new AppError(404, "provider_not_found");
    this.store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "provider.delete", targetType: "provider", targetId: id });
  }

  activate(user: User, id: string): ProviderConfigPublic {
    const current = this.store.getProvider(id);
    if (!current || current.tenantId !== user.tenantId || current.userId !== user.id) {
      throw new AppError(404, "provider_not_found");
    }
    for (const provider of this.store.listProviders(user.tenantId, user.id)) {
      this.store.updateProvider(provider.id, { enabled: provider.id === id });
    }
    const updated = this.store.getProvider(id)!;
    this.store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "provider.activate", targetType: "provider", targetId: id });
    return toPublicProvider(updated);
  }

  async test(user: User, id: string): Promise<{ ok: boolean; message?: string }> {
    const current = this.store.getProvider(id);
    if (!current || current.tenantId !== user.tenantId || current.userId !== user.id) {
      throw new AppError(404, "provider_not_found");
    }
    let apiKey = "";
    if (current.apiKeyEncrypted) {
      try {
        apiKey = decryptSecret(current.apiKeyEncrypted, this.config.masterKey, providerKeyAad(user.tenantId, user.id, "provider"));
      } catch {
        return { ok: false, message: "api_key_decrypt_failed" };
      }
    }
    if (current.kind !== "mock" && current.kind !== "ollama" && !apiKey) {
      return { ok: false, message: "api_key_required" };
    }
    try {
      this.validateBaseUrl(current.kind, current.baseUrl);
      const adapter = createProviderAdapter(current);
      const result = await adapter.healthCheck(current, apiKey, this.fetchImpl);
      this.store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "provider.test", targetType: "provider", targetId: id, meta: { ok: result.ok } });
      return result;
    } catch (error) {
      if (error instanceof ProviderError) return { ok: false, message: error.errorClass };
      return { ok: false, message: error instanceof Error ? error.message : "test_failed" };
    }
  }

  checkLimits(user: User, config: ProviderConfig, options: { reserveRpm?: boolean } = {}): string | null {
    return this.checkLimitsWithSlot(user, config, options).error;
  }

  checkLimitsWithSlot(user: User, config: ProviderConfig, options: { reserveRpm?: boolean } = {}): { error: string | null; slotId?: number } {
    // Evaluate token/cost limits first so an already-blocked call does not consume an RPM slot.
    if (config.limits?.dailyTokens || config.limits?.monthlyCostUsd) {
      const usage = this.store.getUsageSummary(user.tenantId, user.id);
      if (config.limits.dailyTokens && usage.today.totalTokens >= config.limits.dailyTokens) {
        return { error: "provider_daily_limit_exceeded" };
      }
      if (config.limits.monthlyCostUsd !== undefined && usage.month.costUsd >= config.limits.monthlyCostUsd) {
        return { error: "provider_monthly_cost_limit_exceeded" };
      }
    }
    if (config.limits?.rpm && options.reserveRpm !== false) {
      // R-27 / PRV-01: RPM is tracked per provider config in SQLite so replicas/restarts share the window.
      const slot = this.store.acquireProviderRpmSlot(config.id, config.limits.rpm, new Date());
      if (!slot.ok) return { error: "provider_rpm_limit_exceeded" };
      return { error: null, slotId: slot.slotId };
    }
    return { error: null };
  }

  /** @deprecated совместимость для старых вызовов; новый код освобождает свой слот по id. */
  releaseRpmHit(config: ProviderConfig): void {
    this.store.releaseLatestProviderRpmHit(config.id);
  }

  releaseRpmSlot(slotId: number): void {
    this.store.releaseProviderRpmHit(slotId);
  }

  getRuntime(user: User): ProviderRuntimeConfig | null {
    const configs = this.store.listProviders(user.tenantId, user.id).filter((p) => p.enabled);
    if (configs.length > 0) {
      const config = this.migrateLegacyModels(configs[0]!);
      let apiKey = "";
      if (config.apiKeyEncrypted) {
        try {
          apiKey = decryptSecret(config.apiKeyEncrypted, this.config.masterKey, providerKeyAad(user.tenantId, user.id, "provider"));
        } catch {
          return null;
        }
      }
      return { config, apiKey };
    }
    const envKey = process.env.DEEPSEEK_API_KEY?.trim();
    const sharedKeyAllowed =
      user.role === "owner" ||
      user.role === "admin" ||
      process.env.GRIHA_SHARED_PROVIDER === "1";
    if (envKey && sharedKeyAllowed) {
      return {
        config: {
          id: "env-deepseek",
          tenantId: user.tenantId,
          userId: user.id,
          kind: "deepseek",
          baseUrl: process.env.DEEPSEEK_BASE_URL?.trim() || DEFAULT_DEEPSEEK_BASE_URL,
          models: defaultModels("deepseek"),
          enabled: true,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
        apiKey: envKey,
      };
    }
    if (this.config.devMode) {
      return {
        config: {
          id: "dev-mock",
          tenantId: user.tenantId,
          userId: user.id,
          kind: "mock",
          models: defaultModels("mock"),
          enabled: true,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
        apiKey: "",
      };
    }
    return null;
  }
}
