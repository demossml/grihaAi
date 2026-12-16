/**
 * Linked-environment / peer-link trust rules.
 *
 * A peer call can only narrow its own grant; below full access it is fenced to
 * work it originated (linkOrigin), and cannot mutate projects/settings/tasks.
 */
import type { GrihaRuntimeMode, GrihaSessionScope } from "@griha/shared-types";
import { clampToMode, narrowScopes, type Capability } from "./capabilities.js";

export interface PeerCaller {
  linkId: string;
  linkOrigin: string;
  scopes: readonly GrihaSessionScope[];
  mode: GrihaRuntimeMode;
  fullAccess: boolean;
}

/** Intersect requested scopes with the link grant and the target mode ceiling. */
export function clampPeerScopes(
  requested: readonly Capability[],
  linkScopes: readonly Capability[],
  targetCeiling: GrihaRuntimeMode,
): Capability[] {
  return clampToMode(narrowScopes(linkScopes, requested), targetCeiling);
}

/** Non-full peer links may only mutate threads they originated. */
export function canMutateThread(caller: PeerCaller, threadOrigin: string | undefined): boolean {
  if (caller.fullAccess) return true;
  return typeof threadOrigin === "string" && threadOrigin === caller.linkOrigin;
}

/** Projects, settings, scheduled tasks and links are full-access only. */
export function canTouchEnvironmentSettings(caller: PeerCaller): boolean {
  return caller.fullAccess;
}
