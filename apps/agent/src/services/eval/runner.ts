/**
 * Offline eval runner: routing rules and deterministic receipt parsing against
 * a curated fixture set. Used by `npm run eval -w @griha/agent` and by skill
 * evaluation gates.
 */
import fs from "node:fs";
import path from "node:path";
import { tryRuleRoute } from "../../runtime/routing/rule-route.js";
import type { RoutingContext } from "../../runtime/routing/types.js";
import { parseReceiptFromText, type ParsedReceipt } from "../documents/extractors/parsers.js";

export interface EvalCaseResult {
  suite: string;
  name: string;
  pass: boolean;
  expected: unknown;
  actual: unknown;
  error?: string;
}

export interface EvalSummary {
  ok: boolean;
  total: number;
  passed: number;
  failed: number;
  results: EvalCaseResult[];
}

interface RoutingFixture {
  name: string;
  input: RoutingContext;
  expect: { kind: string; role: string };
}

interface ReceiptFixture {
  name: string;
  rawText: string;
  expect: Partial<ParsedReceipt>;
}

function readJson<T>(file: string): T {
  return JSON.parse(fs.readFileSync(file, "utf8")) as T;
}

function matchesExpected(actual: Record<string, unknown>, expected: Record<string, unknown>): boolean {
  for (const [key, value] of Object.entries(expected)) {
    if (actual[key] !== value) return false;
  }
  return true;
}

export function evaluateRoutingFixtures(fixtures: RoutingFixture[]): EvalCaseResult[] {
  return fixtures.map((fixture) => {
    try {
      const decision = tryRuleRoute(fixture.input) ?? { kind: "none", role: "none" };
      const actual = { kind: decision.kind, role: decision.role };
      return {
        suite: "routing",
        name: fixture.name,
        pass: actual.kind === fixture.expect.kind && actual.role === fixture.expect.role,
        expected: fixture.expect,
        actual,
      };
    } catch (err) {
      return {
        suite: "routing",
        name: fixture.name,
        pass: false,
        expected: fixture.expect,
        actual: null,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  });
}

export function evaluateReceiptFixtures(fixtures: ReceiptFixture[]): EvalCaseResult[] {
  return fixtures.map((fixture) => {
    try {
      const parsed = parseReceiptFromText(fixture.rawText);
      const actual = {
        total: parsed.total,
        supplier: parsed.supplier,
        docDate: parsed.docDate,
        needsReview: parsed.needsReview,
      };
      return {
        suite: "receipts",
        name: fixture.name,
        pass: matchesExpected(actual, fixture.expect as Record<string, unknown>),
        expected: fixture.expect,
        actual,
      };
    } catch (err) {
      return {
        suite: "receipts",
        name: fixture.name,
        pass: false,
        expected: fixture.expect,
        actual: null,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  });
}

export function runEvals(fixturesDir: string): EvalSummary {
  const routing = readJson<RoutingFixture[]>(path.join(fixturesDir, "routing.fixtures.json"));
  const receipts = readJson<ReceiptFixture[]>(path.join(fixturesDir, "receipts.fixtures.json"));
  const results = [...evaluateRoutingFixtures(routing), ...evaluateReceiptFixtures(receipts)];
  const passed = results.filter((r) => r.pass).length;
  return {
    ok: passed === results.length,
    total: results.length,
    passed,
    failed: results.length - passed,
    results,
  };
}
