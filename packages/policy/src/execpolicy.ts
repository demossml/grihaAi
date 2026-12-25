import { createHash } from "node:crypto";
import { canonicalJson } from "./canonical.js";
import { analyzeArgvTokens, analyzeShellCommand } from "./analyzer.js";
import { tokenizeShell, type TokenizeResult } from "./tokenize.js";
import type {
  ExecDecision,
  ExecEvaluation,
  ExecPolicyDocument,
  HostExecutableRule,
  MatchedRule,
  PrefixRule,
} from "./types.js";
import { strictestDecision } from "./types.js";

export class ExecPolicyValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ExecPolicyValidationError";
  }
}

export interface PolicyCheckInput {
  /** Command line string or pre-tokenized argv. */
  command?: string;
  argv?: string[];
  policySets?: Array<{ id: string; document: ExecPolicyDocument }>;
  defaultDecision?: ExecDecision;
  /** When true, analyzer findings are merged with policy (default true). */
  includeAnalyzer?: boolean;
}

function isDecision(value: unknown): value is ExecDecision {
  return value === "allow" || value === "prompt" || value === "forbidden";
}

function normalizeRules(input: unknown): PrefixRule[] {
  if (!Array.isArray(input)) return [];
  return input.map((item, index) => {
    const raw = item && typeof item === "object" ? (item as Record<string, unknown>) : {};
    const nested = raw.prefix_rule && typeof raw.prefix_rule === "object" ? (raw.prefix_rule as Record<string, unknown>) : raw;
    const pattern = nested.pattern;
    if (!Array.isArray(pattern) || pattern.length === 0) {
      throw new ExecPolicyValidationError(`rule #${index + 1}: pattern must be a non-empty array`);
    }
    const normalizedPattern: Array<string | string[]> = pattern.map((token, tokenIndex) => {
      if (typeof token === "string") return token;
      if (Array.isArray(token) && token.length > 0 && token.every((part) => typeof part === "string")) return token as string[];
      throw new ExecPolicyValidationError(`rule #${index + 1}: pattern[${tokenIndex}] must be a string or non-empty string array`);
    });
    const decision = nested.decision ?? "allow";
    if (!isDecision(decision)) throw new ExecPolicyValidationError(`rule #${index + 1}: invalid decision`);
    const rule: PrefixRule = {
      ...(typeof nested.id === "string" ? { id: nested.id } : {}),
      pattern: normalizedPattern,
      decision,
      ...(typeof nested.justification === "string" ? { justification: nested.justification } : {}),
      ...(nested.match !== undefined ? { match: nested.match as string | string[] } : {}),
      ...(nested.not_match !== undefined ? { notMatch: nested.not_match as string | string[] } : {}),
      ...(nested.notMatch !== undefined ? { notMatch: nested.notMatch as string | string[] } : {}),
    };
    return rule;
  });
}

function normalizeHostExecutables(input: unknown): HostExecutableRule[] {
  if (!Array.isArray(input)) return [];
  return input.map((item, index) => {
    const raw = item && typeof item === "object" ? (item as Record<string, unknown>) : {};
    const name = typeof raw.name === "string" ? raw.name : "";
    const paths = Array.isArray(raw.paths) ? raw.paths.filter((path): path is string => typeof path === "string" && path.length > 0) : [];
    if (!name || paths.length === 0) throw new ExecPolicyValidationError(`hostExecutables[${index}] requires name and paths`);
    return { name, paths };
  });
}

export function parsePolicyDocument(input: unknown): ExecPolicyDocument {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new ExecPolicyValidationError("policy document must be an object");
  const raw = input as Record<string, unknown>;
  const version = raw.version ?? 1;
  if (version !== 1) throw new ExecPolicyValidationError("unsupported policy version");
  const rules = normalizeRules(raw.rules ?? (raw.prefix_rule ? [raw.prefix_rule] : []));
  const hostExecutables = normalizeHostExecutables(raw.hostExecutables ?? raw.host_executable ?? []);
  const defaultDecision = raw.defaultDecision ?? "prompt";
  if (!isDecision(defaultDecision)) throw new ExecPolicyValidationError("invalid defaultDecision");
  const document: ExecPolicyDocument = { version: 1, rules, ...(hostExecutables.length ? { hostExecutables } : {}), defaultDecision };
  validatePolicyExamples(document);
  return document;
}

function exampleStrings(value: string | string[] | undefined): string[] {
  if (value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

export function ruleMatchesTokens(rule: PrefixRule, tokens: string[]): boolean {
  if (tokens.length < rule.pattern.length) return false;
  for (let i = 0; i < rule.pattern.length; i++) {
    const expected = rule.pattern[i]!;
    const actual = tokens[i] ?? "";
    if (typeof expected === "string") {
      if (actual !== expected) return false;
    } else if (!expected.includes(actual)) {
      return false;
    }
  }
  return true;
}

export function validatePolicyExamples(document: ExecPolicyDocument): void {
  for (const [index, rule] of document.rules.entries()) {
    const matches = exampleStrings(rule.match);
    const nonMatches = exampleStrings(rule.notMatch);
    for (const example of matches) {
      const tokens = tokenizeShell(example).tokens;
      if (!ruleMatchesTokens(rule, tokens)) throw new ExecPolicyValidationError(`rule #${index + 1} match example did not match: ${example}`);
    }
    for (const example of nonMatches) {
      const tokens = tokenizeShell(example).tokens;
      if (ruleMatchesTokens(rule, tokens)) throw new ExecPolicyValidationError(`rule #${index + 1} not_match example unexpectedly matched: ${example}`);
    }
  }
}

export function policyChecksum(document: ExecPolicyDocument): string {
  return createHash("sha256").update(canonicalJson(document)).digest("hex");
}

export function parsePolicyWithChecksum(input: unknown): { document: ExecPolicyDocument; checksum: string } {
  const document = parsePolicyDocument(input);
  return { document, checksum: policyChecksum(document) };
}

function executableName(tokens: string[]): string | undefined {
  return tokens[0];
}

function executableBasename(token: string | undefined): string {
  if (!token) return "";
  return token.replace(/\\/g, "/").split("/").pop() ?? token;
}

function ruleMatchesWithBasename(rule: PrefixRule, tokens: string[]): string[] | null {
  if (ruleMatchesTokens(rule, tokens)) return tokens;
  if (tokens.length === 0) return null;
  const withBasename = [executableBasename(tokens[0]), ...tokens.slice(1)];
  return ruleMatchesTokens(rule, withBasename) ? withBasename : null;
}

function hostExecutableAllowed(document: ExecPolicyDocument, executable: string | undefined): boolean | undefined {
  if (!executable || !document.hostExecutables?.length) return undefined;
  const base = executable.replace(/\\/g, "/").split("/").pop() ?? executable;
  const matching = document.hostExecutables.find((rule) => rule.name === base || rule.name === executable);
  if (!matching) return undefined;
  if (!executable.includes("/") && !executable.includes("\\")) return true; // PATH resolution is done by the runtime; basename is allowlisted
  return matching.paths.includes(executable);
}

export function evaluateExecPolicy(input: PolicyCheckInput): ExecEvaluation {
  const commandText = input.command?.trim() ?? "";
  const tokenized: TokenizeResult = input.argv
    ? { tokens: input.argv, commands: [{ tokens: input.argv, raw: input.argv.join(" ") }], operators: [], ambiguous: false }
    : tokenizeShell(commandText);
  const tokens = tokenized.tokens;
  const matchedRules: MatchedRule[] = [];
  const reasons: string[] = [];
  const decisions: ExecDecision[] = [];
  const policySets = input.policySets ?? [];

  for (let setIndex = 0; setIndex < policySets.length; setIndex++) {
    const set = policySets[setIndex]!;
    const executable = executableName(tokens);
    const hostAllowed = hostExecutableAllowed(set.document, executable);
    if (hostAllowed === false) {
      matchedRules.push({
        ruleId: `${set.id}:host_executable`,
        matchedPrefix: [executable ?? ""],
        decision: "forbidden",
        justification: "executable path is not allowlisted",
      });
      decisions.push("forbidden");
      reasons.push("host_executable path is not allowlisted");
    }
    const segmentVariants = tokenized.commands.length ? tokenized.commands.map((segment) => segment.tokens) : [tokens];
    for (const [ruleIndex, rule] of set.document.rules.entries()) {
      let hit: string[] | null = null;
      for (const variant of segmentVariants) {
        hit = ruleMatchesWithBasename(rule, variant);
        if (hit) break;
      }
      if (!hit && segmentVariants.length > 0) hit = ruleMatchesWithBasename(rule, tokens);
      if (!hit) continue;
      const decision = rule.decision ?? "allow";
      matchedRules.push({
        ruleId: rule.id ?? `${set.id}:rule_${ruleIndex + 1}`,
        matchedPrefix: hit.slice(0, rule.pattern.length),
        decision,
        ...(rule.justification ? { justification: rule.justification } : {}),
      });
      decisions.push(decision);
      if (rule.justification) reasons.push(rule.justification);
    }
    if (set.document.defaultDecision && !matchedRules.some((rule) => rule.ruleId.startsWith(`${set.id}:`))) {
      decisions.push(set.document.defaultDecision);
    }
  }

  const analysis = input.includeAnalyzer === false
    ? null
    : input.argv
      ? analyzeArgvTokens(input.argv)
      : analyzeShellCommand(commandText);
  if (analysis) {
    decisions.push(analysis.decision);
    for (const finding of analysis.findings) {
      if (finding.severity === "low") continue;
      reasons.push(`${finding.id}: ${finding.reason}`);
    }
  }

  const fallbackDecision = input.defaultDecision ?? "prompt";
  if (decisions.length === 0) decisions.push(fallbackDecision);
  const decision = strictestDecision(...decisions);
  const risk = analysis?.risk ?? (decision === "forbidden" ? 1 : decision === "prompt" ? 0.5 : 0);
  return {
    decision,
    matchedRules,
    risk,
    reasons: [...new Set(reasons)],
    commands: tokenized.commands.map((command) => command.tokens),
  };
}
