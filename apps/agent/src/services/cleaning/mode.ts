/**
 * Pure decision: should this media go through the cleaning pipeline (P03)?
 *
 * cleaning_mode=true OR threadId ∈ cleaning_threads (csv), and only for
 * photos / image documents. Text, voice, video and PDFs are never cleaning.
 */
import type { UserRule } from "@griha/shared-types";

export type CleaningMediaKind =
  | "photo"
  | "document"
  | "voice"
  | "video"
  | "video_note"
  | "audio";

export interface CleaningModeInput {
  rules: UserRule[];
  kind: CleaningMediaKind;
  threadId?: string;
  mimeType?: string;
}

function lastValue(rules: UserRule[], key: string): unknown {
  for (let i = rules.length - 1; i >= 0; i--) {
    const r = rules[i];
    if (r.key === key && r.value !== null && r.value !== undefined) return r.value;
  }
  return undefined;
}

function truthy(v: unknown): boolean {
  return v === true || v === "true" || v === 1;
}

/** CSV of thread ids from the `cleaning_threads` rule. */
export function cleaningThreadIds(rules: UserRule[]): string[] {
  const raw = lastValue(rules, "cleaning_threads");
  const text = typeof raw === "string" ? raw : typeof raw === "number" ? String(raw) : "";
  return text
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export function isImageMedia(kind: CleaningMediaKind, mimeType?: string): boolean {
  if (kind === "photo") return true;
  if (kind !== "document") return false;
  return Boolean(mimeType && /^image\//i.test(mimeType));
}

export function shouldUseCleaningMode(input: CleaningModeInput): boolean {
  if (!isImageMedia(input.kind, input.mimeType)) return false;
  const modeOn = truthy(lastValue(input.rules, "cleaning_mode"));
  if (modeOn) return true;
  const thread = input.threadId !== undefined ? String(input.threadId) : undefined;
  if (!thread) return false;
  return cleaningThreadIds(input.rules).includes(thread);
}
