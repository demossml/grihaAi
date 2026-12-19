/**
 * Bundled model catalog and reconciliation.
 * Adapted from T3 Code packages/provider-core/src/server/ModelCatalog.ts
 * (MIT, Copyright (c) 2026 T3 Tools Inc.) to plain TypeScript and Griha model types.
 */
import type { ProviderKind } from "@griha/secretary-core";

export interface ModelCatalogEntry {
  slug: string;
  name: string;
  shortName?: string;
  aliases?: string[];
  status: "current" | "legacy";
  isDefault?: boolean;
  capabilities?: {
    streaming?: boolean;
    tools?: boolean;
    reasoning?: boolean;
    vision?: boolean;
  };
}

export interface ModelCatalog {
  provider: ProviderKind;
  updatedAt: string;
  defaultChatModel?: string;
  models: ModelCatalogEntry[];
}

export interface CatalogModel {
  slug: string;
  name?: string;
  shortName?: string;
  aliases?: string[];
  isCustom?: boolean;
  isDefault?: boolean;
  isLegacy?: boolean;
  capabilities?: ModelCatalogEntry["capabilities"];
}

export const BUNDLED_MODEL_CATALOGS: Partial<Record<ProviderKind, ModelCatalog>> = {
  deepseek: {
    provider: "deepseek",
    updatedAt: "2026-12-18T00:00:00.000Z",
    defaultChatModel: "deepseek-chat",
    models: [
      { slug: "deepseek-chat", name: "DeepSeek Chat", shortName: "Chat", status: "current", isDefault: true, capabilities: { streaming: true, tools: true } },
      { slug: "deepseek-reasoner", name: "DeepSeek Reasoner", shortName: "Reasoner", status: "current", capabilities: { streaming: true, tools: true, reasoning: true } },
      { slug: "deepseek-flash", name: "DeepSeek Flash (vision)", shortName: "Flash", status: "current", capabilities: { streaming: true, tools: true, vision: true } },
    ],
  },
  openai: {
    provider: "openai",
    updatedAt: "2026-12-18T00:00:00.000Z",
    defaultChatModel: "gpt-4o-mini",
    models: [
      { slug: "gpt-4o-mini", name: "GPT-4o mini", shortName: "4o mini", status: "current", isDefault: true, capabilities: { streaming: true, tools: true, vision: true } },
    ],
  },
  mock: {
    provider: "mock",
    updatedAt: "2026-12-18T00:00:00.000Z",
    defaultChatModel: "mock",
    models: [{ slug: "mock", name: "Mock", status: "current", isDefault: true, capabilities: { streaming: true } }],
  },
};

export function bundledModelCatalog(kind: ProviderKind): ModelCatalog | undefined {
  return BUNDLED_MODEL_CATALOGS[kind];
}

/** Mark models listed as legacy in the catalog; custom models are left untouched. */
export function classifyCatalogModels(models: readonly CatalogModel[], catalog: ModelCatalog | undefined): CatalogModel[] {
  return models.map((model) => {
    if (model.isCustom) return model;
    const entry = catalog?.models.find((candidate) => candidate.slug === model.slug);
    if (entry?.status === "legacy") return model.isLegacy ? model : { ...model, isLegacy: true };
    if (!model.isLegacy) return model;
    const { isLegacy: _legacy, ...rest } = model;
    return rest;
  });
}

/** Move the catalog default marker/aliases to the selected default model. */
export function applyCatalogDefault(models: readonly CatalogModel[], catalog: ModelCatalog | undefined): CatalogModel[] {
  const requestedSlug = catalog?.defaultChatModel;
  if (requestedSlug === undefined) return [...models];
  if (!models.some((model) => model.slug === requestedSlug)) return [...models];
  const previous = models.find((model) => model.isDefault && model.slug !== requestedSlug);
  if (!previous) return [...models];
  const movedAliases = previous.aliases ?? [];
  return models.map((model) => {
    if (model.slug === previous.slug) {
      const { isDefault: _default, aliases: _aliases, ...rest } = model;
      return rest;
    }
    if (model.slug === requestedSlug) {
      const aliases = [...new Set([...(model.aliases ?? []), ...movedAliases])];
      return { ...model, isDefault: true, ...(aliases.length ? { aliases } : {}) };
    }
    return model;
  });
}

export function applyModelCatalog(models: readonly CatalogModel[], catalog: ModelCatalog | undefined): CatalogModel[] {
  return applyCatalogDefault(classifyCatalogModels(models, catalog), catalog);
}

/** Safe default model id for a provider when the user did not select a model. */
export function defaultModelForProvider(kind: ProviderKind): string | undefined {
  return bundledModelCatalog(kind)?.defaultChatModel;
}
