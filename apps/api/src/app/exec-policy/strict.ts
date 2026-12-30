import { createHash } from "node:crypto";
import {
  canonicalJson,
  evaluateExecPolicy,
  parsePolicyDocument,
  parsePolicyWithChecksum,
  type ExecDecision,
  type ExecEvaluation,
  type ExecPolicyDocument,
} from "@griha/policy";

export interface StrictExecPolicyDocument extends ExecPolicyDocument {
  allow?: string[];
  ask?: "always" | "on-miss";
}

export interface StrictExplainReason {
  rule: string;
  source: string;
  effect: "allow" | "ask" | "deny";
}

export interface StrictPolicyEvaluation {
  decision: ExecDecision;
  httpDecision: "allow" | "ask" | "deny";
  reasons: StrictExplainReason[];
  base: ExecEvaluation;
}

const SEVERITY: Record<ExecDecision, number> = { allow: 0, prompt: 1, forbidden: 2 };

function normalizeCommand(value: string): string {
  return value.trim().replace(/\s+/g, " ");
}

function normalizeAllow(value: unknown): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new Error("exec_policy_allow_invalid");
  const list = value.map((item) => {
    if (typeof item !== "string" || !item.trim()) throw new Error("exec_policy_allow_invalid");
    const normalized = normalizeCommand(item);
    if (normalized.length > 400) throw new Error("exec_policy_allow_invalid");
    return normalized;
  });
  return [...new Set(list)];
}

export function parseStrictPolicyDocument(input: unknown): { document: StrictExecPolicyDocument; checksum: string } {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    const parsed = parsePolicyWithChecksum(input);
    return { document: parsed.document, checksum: parsed.checksum };
  }
  const raw = input as Record<string, unknown>;
  const hasExtended = raw.allow !== undefined || raw.ask !== undefined;
  if (!hasExtended) {
    const parsed = parsePolicyWithChecksum(input);
    return { document: parsed.document, checksum: parsed.checksum };
  }
  const allow = normalizeAllow(raw.allow);
  if (raw.ask !== undefined && raw.ask !== "always" && raw.ask !== "on-miss") throw new Error("exec_policy_ask_invalid");
  const ask = raw.ask as "always" | "on-miss" | undefined;
  const base = parsePolicyDocument({ ...raw, allow: undefined, ask: undefined });
  const document: StrictExecPolicyDocument = {
    ...base,
    ...(allow ? { allow } : {}),
    ...(ask ? { ask } : {}),
  };
  if (base.rules.length === 0 && raw.defaultDecision === undefined) document.defaultDecision = "allow";
  const checksum = createHash("sha256").update(canonicalJson(document)).digest("hex");
  return { document, checksum };
}

function commandSegments(base: ExecEvaluation, command?: string): string[] {
  const fromCommands = base.commands
    .map((tokens) => normalizeCommand(tokens.join(" ")))
    .filter(Boolean);
  if (fromCommands.length > 0) return fromCommands;
  return command && command.trim() ? [normalizeCommand(command)] : [];
}

function allowMatch(segments: string[], allow: string[] | undefined): string | undefined {
  if (!allow || allow.length === 0 || segments.length === 0) return undefined;
  const matched: string[] = [];
  for (const segment of segments) {
    const hit = allow.find((prefix) => segment === prefix || segment.startsWith(`${prefix} `));
    if (!hit) return undefined;
    matched.push(hit);
  }
  return matched.join(" && ");
}

export function evaluateStrictPolicy(input: {
  command?: string;
  argv?: string[];
  policySets: Array<{ id: string; name?: string; scopeType?: string; scopeId?: string; document: StrictExecPolicyDocument }>;
  includeAnalyzer?: boolean;
}): StrictPolicyEvaluation {
  const baseSets = input.policySets.map((set) => {
    const baseDocument: ExecPolicyDocument = {
      version: 1,
      rules: set.document.rules,
      ...(set.document.hostExecutables ? { hostExecutables: set.document.hostExecutables } : {}),
      defaultDecision: set.document.defaultDecision ?? "prompt",
    };
    return { id: set.id, document: baseDocument };
  });
  const base = evaluateExecPolicy({
    ...(input.command !== undefined ? { command: input.command } : {}),
    ...(input.argv !== undefined ? { argv: input.argv } : {}),
    policySets: baseSets,
    ...(input.includeAnalyzer !== undefined ? { includeAnalyzer: input.includeAnalyzer } : {}),
  });
  const segments = commandSegments(base, input.command);
  const decisions: ExecDecision[] = [base.decision];
  const reasons: StrictExplainReason[] = [];
  for (const set of input.policySets) {
    if (set.document.allow === undefined && set.document.ask === undefined) continue;
    const source = set.scopeType ? `${set.scopeType}${set.scopeId ? `:${set.scopeId}` : ""}` : set.name ?? set.id;
    const matched = allowMatch(segments, set.document.allow);
    if (matched) {
      reasons.push({ rule: `allow:${matched}`, source, effect: "allow" });
      decisions.push("allow");
    }
    if (set.document.ask === "always") {
      reasons.push({ rule: "ask:always", source, effect: "ask" });
      decisions.push("prompt");
    } else if ((set.document.ask === "on-miss" || (set.document.allow !== undefined && set.document.ask === undefined)) && !matched) {
      reasons.push({ rule: "ask:on-miss", source, effect: "ask" });
      decisions.push("prompt");
    }
  }
  for (const rule of base.matchedRules) {
    reasons.push({
      rule: rule.ruleId,
      source: rule.ruleId.split(":")[0] ?? "policy",
      effect: rule.decision === "forbidden" ? "deny" : rule.decision === "prompt" ? "ask" : "allow",
    });
  }
  let decision: ExecDecision = "allow";
  for (const item of decisions) {
    if (SEVERITY[item] > SEVERITY[decision]) decision = item;
  }
  return {
    decision,
    httpDecision: decision === "forbidden" ? "deny" : decision === "prompt" ? "ask" : "allow",
    reasons,
    base,
  };
}
