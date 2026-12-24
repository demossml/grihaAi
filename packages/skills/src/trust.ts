import { createPublicKey, verify as verifySignature, type KeyObject } from "node:crypto";
import type { SkillProvenance, SkillTrustTier } from "./types.js";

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

/** Canonical bytes signed by the trusted skill index (Ed25519). */
export function skillProvenanceSigningPayload(provenance: Pick<SkillProvenance, "source" | "repo" | "commit" | "path" | "sha256">): string {
  return ["griha-skill-v1", provenance.source, provenance.repo ?? "", provenance.commit ?? "", provenance.path ?? "", provenance.sha256 ?? ""].join("\n");
}

function indexPublicKey(): KeyObject | null {
  const raw = process.env.GRIHA_SKILLS_INDEX_PUBLIC_KEY?.trim();
  if (!raw) return null;
  try {
    if (raw.includes("BEGIN PUBLIC KEY")) return createPublicKey(raw);
    return createPublicKey({ key: Buffer.from(raw, "base64"), format: "der", type: "spki" });
  } catch {
    return null;
  }
}

/**
 * Verify an indexed skill signature. Missing key, malformed signature and
 * invalid signatures all fail closed so a local `.source.json` cannot
 * self-assert the trusted `indexed` tier.
 */
export function verifySkillProvenanceSignature(provenance: SkillProvenance | undefined): boolean {
  if (!provenance || provenance.source !== "index" || provenance.inIndex !== true) return false;
  const signature = provenance.signature?.trim();
  if (!signature) return false;
  const key = indexPublicKey();
  if (!key) return false;
  try {
    return verifySignature(null, Buffer.from(skillProvenanceSigningPayload(provenance), "utf8"), key, Buffer.from(signature, "base64"));
  } catch {
    return false;
  }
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
