/**
 * Strict validation of the vision JSON (P02).
 *
 * Safety rules:
 * - any parse/shape problem → verdict "unknown", never "bad";
 * - `bad` with low confidence is downgraded to "unknown";
 * - `ok` with non-empty issues is downgraded to "remarks";
 * - issues are capped at 3, strings are short and single-line.
 */

import { normalizeZone } from "./prompt.js";
import type { CleaningVerdict, CleaningVerdictResult } from "./types.js";

export const MAX_ISSUES = 3;
export const MAX_OK = 3;

/** Minimum confidence for a public `bad` verdict. */
export const BAD_MIN_CONFIDENCE = 0.6;

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function cleanLine(value: unknown, maxLen = 160): string {
  if (typeof value !== "string") return "";
  return value.replace(/\s+/g, " ").trim().slice(0, maxLen);
}

function stringArray(value: unknown, cap: number): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((v) => cleanLine(v))
    .filter((v) => v.length > 0)
    .slice(0, cap);
}

export function normalizeVerdict(value: unknown): CleaningVerdict {
  const v = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (v === "ok" || v === "remarks" || v === "bad" || v === "unknown") return v;
  // Common model labels.
  if (v === "чисто" || v === "clean") return "ok";
  if (v === "замечания" || v === "dirty" || v === "needs_attention") return "remarks";
  return "unknown";
}

/** Extract the first JSON object from a model response (fences tolerated). */
export function extractJsonObject(raw: string): unknown {
  const text = raw.trim().replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}

export interface ParseOptions {
  /** Zone from the caption — wins over the model guess. */
  zone?: string;
}

export function parseCleaningResponse(raw: string, opts: ParseOptions = {}): CleaningVerdictResult {
  const fallback: CleaningVerdictResult = {
    verdict: "unknown",
    zone: normalizeZone(opts.zone) ?? "",
    ok: [],
    issues: [],
    confidence: 0,
  };

  const obj = extractJsonObject(raw);
  if (!obj || typeof obj !== "object") return fallback;
  const data = obj as Record<string, unknown>;

  const confidence = clamp01(Number(data.confidence));
  const issues = stringArray(data.issues, MAX_ISSUES);
  const ok = stringArray(data.ok, MAX_OK);
  const zone = normalizeZone(opts.zone) ?? normalizeZone(cleanLine(data.zone, 60)) ?? "";

  let verdict = normalizeVerdict(data.verdict);
  if (verdict === "bad" && confidence < BAD_MIN_CONFIDENCE) verdict = "unknown";
  if (verdict === "ok" && issues.length > 0) verdict = "remarks";

  return { verdict, zone, ok, issues, confidence };
}
