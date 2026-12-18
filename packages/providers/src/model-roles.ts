import type { ModelRole, ProviderConfig } from "@griha/secretary-core";
import { ProviderError } from "./types.js";

export function resolveModel(config: ProviderConfig, role: ModelRole = "main", override?: string): string {
  const model = override?.trim() || config.models[role]?.trim() || config.models.main?.trim();
  if (!model) {
    throw new ProviderError(`model_not_configured:${role}`, "auth");
  }
  return model;
}
