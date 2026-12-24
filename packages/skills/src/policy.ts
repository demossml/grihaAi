/** Skill enablement precedence shared by API runtime and documentation. */
import type { SkillTrustTier } from "./types.js";

export interface SkillPolicyInput {
  name: string;
  trustTier?: SkillTrustTier;
  userSettings: Record<string, boolean>;
  spaceSettings: Record<string, boolean>;
  roomSettings: Record<string, boolean>;
}

/**
 * Fail-closed policy: any explicit `false` (user/space/room) disables the skill,
 * any explicit `true` enables it unless a `false` exists, and otherwise
 * unreviewed skills stay disabled.
 */
export function isSkillEnabledForTurn(input: SkillPolicyInput): boolean {
  const user = input.userSettings[input.name];
  const space = input.spaceSettings[input.name];
  const room = input.roomSettings[input.name];
  if (user === false || space === false || room === false) return false;
  if (user === true || space === true || room === true) return true;
  return input.trustTier !== "unreviewed";
}
