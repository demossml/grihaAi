import type { SkillTrustTier } from "./types.js";

export const SKILL_CAPABILITIES = [
  "chat:read",
  "chat:send",
  "docs:ingest",
  "report:render",
  "learning:approve",
  "system:update",
  "fleet:operate",
  "mcp:call",
  "tools:read",
  "tools:write",
  "tools:exec",
] as const;

export type SkillCapability = (typeof SKILL_CAPABILITIES)[number];

const CAPABILITY_SET = new Set<string>(SKILL_CAPABILITIES);

export const DANGEROUS_SKILL_CAPABILITIES = ["tools:write", "tools:exec", "system:update", "fleet:operate"] as const;

/** Aliases from agentskills.io/OpenJarvis vocabulary → Griha capabilities. */
export const SKILL_CAPABILITY_ALIASES: Readonly<Record<string, SkillCapability>> = {
  "file:read": "tools:read",
  "memory:read": "tools:read",
  "file:write": "tools:write",
  "memory:write": "tools:write",
  "shell:execute": "tools:exec",
  "code:execute": "tools:exec",
  "channel:send": "chat:send",
  "network:fetch": "tools:write",
};

export function normalizeSkillCapabilities(input: readonly string[] | undefined): {
  capabilities: string[];
  unknown: string[];
  aliases: Array<{ from: string; to: string }>;
} {
  const capabilities = new Set<string>();
  const unknown: string[] = [];
  const aliases: Array<{ from: string; to: string }> = [];
  for (const raw of input ?? []) {
    const cap = String(raw).trim();
    if (!cap) continue;
    if (CAPABILITY_SET.has(cap)) {
      capabilities.add(cap);
      continue;
    }
    const alias = SKILL_CAPABILITY_ALIASES[cap];
    if (alias) {
      capabilities.add(alias);
      aliases.push({ from: cap, to: alias });
    } else {
      unknown.push(cap);
    }
  }
  return { capabilities: [...capabilities], unknown, aliases };
}

export function classifySkillTrust(input: {
  bundled: boolean;
  workspace: boolean;
  hasSignature: boolean;
  inIndex: boolean;
}): SkillTrustTier {
  if (input.bundled) return "bundled";
  if (input.workspace) return "workspace";
  if (input.hasSignature && input.inIndex) return "indexed";
  return "unreviewed";
}

export function hasDangerousCapabilities(capabilities: readonly string[] | undefined): string[] {
  const dangerous = new Set<string>(DANGEROUS_SKILL_CAPABILITIES);
  return (capabilities ?? []).filter((cap) => dangerous.has(cap));
}

export function missingCapabilities(required: readonly string[] | undefined, granted: readonly string[] | undefined): string[] {
  if (!required || required.length === 0) return [];
  const allowed = new Set(granted ?? []);
  return required.filter((cap) => !allowed.has(cap));
}
