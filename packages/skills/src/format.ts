import type { SkillMeta } from "./types.js";

/** Format a list of skills for inclusion in a system prompt. */
export function formatSkillsForPrompt(skills: SkillMeta[], maxChars = 1600, preferred: ReadonlySet<string> = new Set()): string {
  if (skills.length === 0) return "No skills available.";
  const lines: string[] = [];
  let used = 0;
  const sorted = [...skills].sort((a, b) => {
    const aPref = preferred.has(a.name) ? 0 : 1;
    const bPref = preferred.has(b.name) ? 0 : 1;
    return aPref - bPref || a.name.localeCompare(b.name);
  });
  for (const s of sorted) {
    const flags: string[] = [];
    if (s.autoCreated) flags.push("autoCreated");
    if (s.version) flags.push(`v${s.version}`);
    if (s.trustTier && s.trustTier !== "bundled" && s.trustTier !== "workspace") flags.push(s.trustTier);
    if (s.scripts?.length) flags.push("scripts");
    if (s.inject === "manual") flags.push("manual");
    if (s.triggers?.some((trigger) => trigger.type === "task")) flags.push("task");
    if (s.triggers?.some((trigger) => trigger.type === "path")) flags.push("path");
    if (s.requiredCapabilities?.length) flags.push(`needs:${s.requiredCapabilities.join(",")}`);
    const suffix = flags.length > 0 ? ` (${flags.join(", ")})` : "";
    const rawDesc = s.description.trim() ? s.description.trim() : "(no description)";
    const desc = rawDesc.length > 120 ? `${rawDesc.slice(0, 117)}...` : rawDesc;
    const line = `- ${s.name}${suffix}: ${desc}`;
    if (lines.length > 0 && used + line.length + 1 > maxChars) break;
    lines.push(line);
    used += line.length + 1;
  }
  const omitted = sorted.length - lines.length;
  if (omitted > 0) lines.push(`- ...and ${omitted} more skills (use skill_read by name)`);
  return lines.join("\n");
}
