export type ModelSlot = "main" | "fast" | "weak" | "architect" | "editor" | "vision";
export type ModelOperation = "chat" | "agent" | "plan" | "edit" | "summary" | "commit" | "vision";

export interface ModelHarnessProfile {
  id: string;
  providerKind: string;
  modelPattern: string;
  harness: string;
  promptProfile: string;
  toolFormat: "openai" | "anthropic" | "native";
  cacheMode: "none" | "auto" | "breakpoints";
  maxOutputTokens?: number;
  version: number;
}

const PROFILES: ModelHarnessProfile[] = [
  { id: "native-deepseek", providerKind: "deepseek", modelPattern: "*", harness: "native", promptProfile: "deepseek", toolFormat: "openai", cacheMode: "auto", version: 1 },
  { id: "native-openai", providerKind: "openai", modelPattern: "*", harness: "native", promptProfile: "openai", toolFormat: "openai", cacheMode: "auto", version: 1 },
  { id: "native-anthropic", providerKind: "anthropic", modelPattern: "*", harness: "native", promptProfile: "anthropic", toolFormat: "anthropic", cacheMode: "breakpoints", version: 1 },
  { id: "native-mock", providerKind: "mock", modelPattern: "*", harness: "native", promptProfile: "plain", toolFormat: "openai", cacheMode: "none", version: 1 },
  { id: "native-other", providerKind: "*", modelPattern: "*", harness: "native", promptProfile: "plain", toolFormat: "openai", cacheMode: "auto", version: 1 },
];

export function resolveModelSlot(input: { operation: ModelOperation; mode?: "chat" | "agent"; hasImages?: boolean; auxiliaryRouting?: boolean }): ModelSlot {
  if (input.operation === "vision" || input.hasImages) return "vision";
  if (input.operation === "plan") return "architect";
  if (input.operation === "edit") return "editor";
  if (input.operation === "summary" || input.operation === "commit") return "weak";
  if (input.operation === "chat") return input.auxiliaryRouting === false ? "main" : "fast";
  return input.auxiliaryRouting === false && input.mode === "chat" ? "main" : "main";
}

function matchesPattern(pattern: string, model: string): boolean {
  if (pattern === "*") return true;
  if (pattern.endsWith("*")) return model.startsWith(pattern.slice(0, -1));
  return pattern === model;
}

export function resolveHarnessProfile(input: { providerKind: string; model?: string; stored?: Array<{ id: string; providerKind: string; modelPattern: string; harness: string; promptProfile: string; toolFormat: "openai" | "anthropic" | "native"; cacheMode: "none" | "auto" | "breakpoints"; maxOutputTokens?: number; version: number }> }): ModelHarnessProfile {
  const model = input.model ?? "";
  const storedMatch = (input.stored ?? []).find((profile) => profile.providerKind === input.providerKind && matchesPattern(profile.modelPattern, model));
  if (storedMatch) return { ...storedMatch, id: storedMatch.id, providerKind: storedMatch.providerKind, modelPattern: storedMatch.modelPattern };
  const own = PROFILES.find((profile) => profile.providerKind === input.providerKind && matchesPattern(profile.modelPattern, model));
  if (own) return own;
  return PROFILES.find((profile) => profile.providerKind === "*")!;
}

export function listDefaultHarnessProfiles(): ModelHarnessProfile[] {
  return PROFILES.map((profile) => ({ ...profile }));
}
