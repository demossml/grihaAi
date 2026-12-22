export interface ToolPolicyManifestMatch {
  name: string;
  aliases?: readonly string[];
}

export interface ToolPolicyDecision {
  allowed: boolean;
  reason?: "tool_not_allowed_by_plan" | "tool_not_in_manifest";
}

/**
 * Shared DecisionPlan allowlist check for every channel. The manifest lookup
 * stays injectable so `@griha/core` does not depend on decision-core.
 */
export function evaluateToolPolicy(input: {
  toolName: string;
  allowedTools: readonly string[];
  lookupManifest: (name: string) => ToolPolicyManifestMatch | undefined;
  enforce: boolean;
}): ToolPolicyDecision {
  if (!input.enforce) return { allowed: true };
  const manifest = input.lookupManifest(input.toolName);
  if (!manifest) return { allowed: false, reason: "tool_not_in_manifest" };
  const allowed = input.allowedTools.some(
    (name) =>
      name === input.toolName ||
      name === manifest.name ||
      manifest.aliases?.includes(name) === true,
  );
  return allowed
    ? { allowed: true }
    : { allowed: false, reason: "tool_not_allowed_by_plan" };
}
