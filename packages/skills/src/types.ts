/**
 * Canonical skill metadata (agentskills.io layout).
 * Canonical home for the skills domain is @griha/skills — do not duplicate.
 */
export type SkillTrustTier = "bundled" | "workspace" | "indexed" | "unreviewed";

export interface SkillProvenance {
  source: "bundled" | "workspace" | "github" | "index";
  repo?: string;
  ref?: string;
  commit?: string;
  path?: string;
  sha256?: string;
  signature?: string;
  inIndex?: boolean;
  importedAt?: string;
  importedBy?: string;
}

export interface SkillMeta {
  name: string;
  description: string;
  /** Absolute path to the SKILL.md (or .md) file. */
  path: string;
  version?: string;
  tags?: string[];
  autoCreated?: boolean;
  /** F7: slash-команды скилла (фронтматтер `commands:`). */
  commands?: string[];
  license?: string;
  compatibility?: string;
  requiredCapabilities?: string[];
  allowedTools?: string[];
  scripts?: string[];
  trustTier?: SkillTrustTier;
  provenance?: SkillProvenance;
}
