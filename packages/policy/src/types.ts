export type ExecDecision = "allow" | "prompt" | "forbidden";

export interface PrefixRule {
  id?: string;
  /** Ordered tokens; each element may be a list of alternatives. */
  pattern: Array<string | string[]>;
  decision?: ExecDecision;
  justification?: string;
  /** Load-time examples that must match this rule. */
  match?: string | string[];
  /** Load-time examples that must not match this rule. */
  notMatch?: string | string[];
}

export interface HostExecutableRule {
  name: string;
  paths: string[];
}

export interface ExecPolicyDocument {
  version: 1;
  rules: PrefixRule[];
  hostExecutables?: HostExecutableRule[];
  defaultDecision?: ExecDecision;
}

export interface MatchedRule {
  ruleId: string;
  matchedPrefix: string[];
  decision: ExecDecision;
  justification?: string;
}

export interface ExecEvaluation {
  decision: ExecDecision;
  matchedRules: MatchedRule[];
  risk: number;
  reasons: string[];
  commands: string[][];
}

export interface ParsedPolicyInput {
  document: ExecPolicyDocument;
  checksum: string;
}

export const DECISION_SEVERITY: Record<ExecDecision, number> = {
  allow: 0,
  prompt: 1,
  forbidden: 2,
};

export function strictestDecision(...decisions: ExecDecision[]): ExecDecision {
  let result: ExecDecision = "allow";
  for (const decision of decisions) {
    if (DECISION_SEVERITY[decision] > DECISION_SEVERITY[result]) result = decision;
  }
  return result;
}
