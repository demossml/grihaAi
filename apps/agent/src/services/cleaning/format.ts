/**
 * Fixed 5-line cleaning verdict (P02). Deterministic: no LLM here.
 *
 * Line 1: zone
 * Line 2: verdict
 * Line 3: 1–3 points (or "no remarks")
 * Line 4: role/shift — never a person's name
 * Line 5: a single clarification question, or "—"
 */

import { safeRoleLabel } from "./prompt.js";
import type { CleaningFormatOptions, CleaningVerdict, CleaningVerdictResult } from "./types.js";

export const VERDICT_LABEL: Record<CleaningVerdict, string> = {
  ok: "ок",
  remarks: "замечания",
  bad: "плохо",
  unknown: "не видно",
};

function oneLine(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

export function formatCleaningVerdict(
  result: CleaningVerdictResult,
  opts: CleaningFormatOptions = {},
): string {
  const zone = oneLine(opts.zone ?? result.zone ?? "");
  const issues = result.issues
    .map((i) => oneLine(i))
    .filter(Boolean)
    .slice(0, 3);
  const role = safeRoleLabel(opts.role);

  const lines = [
    `Зона: ${zone || "не указана"}`,
    `Вердикт: ${VERDICT_LABEL[result.verdict]}`,
    `Пункты: ${issues.length > 0 ? issues.join("; ") : "замечаний нет"}`,
    `Роль/смена: ${role ?? "не указан"}`,
    `Вопрос: ${zone ? "—" : "уточните зону"}`,
  ];
  return lines.join("\n");
}
