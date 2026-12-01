/** Domain types for the coffee-67 cleaning check (P02). */

export type CleaningVerdict = "ok" | "remarks" | "bad" | "unknown";

/** Structured verdict returned by the vision model and validated locally. */
export interface CleaningVerdictResult {
  verdict: CleaningVerdict;
  zone: string;
  ok: string[];
  issues: string[];
  /** 0..1 — model self-confidence, clamped by the validator. */
  confidence: number;
}

export type CleaningCheckStatus =
  | "new"
  | "needs_review"
  | "escalated"
  | "confirmed"
  | "dismissed";

/** Persisted check (P03). */
export interface CleaningCheckRecord extends CleaningVerdictResult {
  id: string;
  chatId: string;
  threadId?: string;
  messageId?: string;
  photoFileId?: string;
  fileUniqueId?: string;
  storageKey?: string;
  status: CleaningCheckStatus;
  source: "telegram" | "manual" | "test";
  createdAt: string;
  updatedAt: string;
  escalatedAt?: string;
}

export interface CleaningFormatOptions {
  /** Role/shift label without a person name (e.g. "смена"). */
  role?: string;
  /** Zone override (caption wins over model guess). */
  zone?: string;
}
