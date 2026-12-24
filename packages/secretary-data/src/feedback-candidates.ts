import type { TurnFeedbackCandidateRecord } from "./store.js";

export interface FeedbackCandidateScenario {
  id: string;
  name: string;
  kind: "turn";
  role: "owner";
  user: string;
  expect: { replyIncludes: string };
}

export interface FeedbackCandidateItem extends TurnFeedbackCandidateRecord {
  approved: boolean;
  scenario: FeedbackCandidateScenario;
}

export interface FeedbackCandidatePayload {
  version: 1;
  generatedAt: string;
  source: "turn_feedback";
  tenantId?: string;
  items: FeedbackCandidateItem[];
}

/** Build a reviewable golden-dialogue candidate snapshot from stored turn feedback. */
export function buildFeedbackCandidates(
  items: readonly TurnFeedbackCandidateRecord[],
  generatedAt: string = new Date().toISOString(),
  tenantId?: string,
): FeedbackCandidatePayload {
  return {
    version: 1,
    generatedAt,
    source: "turn_feedback",
    ...(tenantId ? { tenantId } : {}),
    items: items.map((item) => ({
      ...item,
      approved: false,
      scenario: {
        id: `feedback-${item.id}`,
        name: `Feedback candidate (${item.rating === -1 ? "negative" : item.rating === 1 ? "positive" : "neutral"}): ${item.turnId}`,
        kind: "turn",
        role: "owner",
        user: item.userMessage ?? "",
        expect: {
          replyIncludes: "",
        },
      },
    })),
  };
}
