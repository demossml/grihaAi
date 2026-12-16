/**
 * Closed learning loop orchestration (Griha 3.0).
 *
 * Runs after the user reply, never blocks it, never throws: every step is
 * isolated and diagnostics go to `learning.*` telemetry. Idempotent by turnId:
 * a duplicate turn returns early without duplicating experience or review.
 *
 * Steps:
 *   experience (durable) -> skill outcomes -> background review ->
 *   parse/classify lessons -> route to memory/user-model/skill candidates ->
 *   evidence gate -> pending proposal.
 */
import type { TurnExperienceStore } from "./turn-experience.js";
import { getTurnExperienceStore } from "./turn-experience.js";
import { recordTurnExperience } from "./record-turn-experience.js";
import { recordTurnSkillOutcomes } from "./quality-wire.js";
import type { BackgroundReviewResult, TurnInfo } from "./background.js";
import {
  getSkillCandidateStore,
  getLessonRouteCtx,
  routeBackgroundLessons,
  type LessonRouteCtx,
  type RouteLessonsOutcome,
} from "./apply-lesson-route.js";
import { maybeProposeFromCandidates, type PendingProposalDraft, type SkillProposalGateDeps } from "./skill-proposal-gate.js";
import { createPendingSkillProposal, isProtectedSkillName } from "../../utils/learning/skill-improver.js";
import { emitLearning } from "./telemetry.js";

export interface LearningPipelineInput {
  turnId: string;
  task: string;
  assistantResponse?: string;
  success: boolean;
  error?: string;
  toolsUsed?: string[];
  activeSkills?: string[];
  userId?: string;
  sessionKey?: string;
  /** Review trigger fields (used only when a review function is injected). */
  turnIndex?: number;
  usedTools?: boolean;
  hadError?: boolean;
}

export interface LearningPipelineDeps {
  experienceStore?: TurnExperienceStore;
  routeCtx?: LessonRouteCtx;
  review?: (turn: TurnInfo) => Promise<BackgroundReviewResult | null>;
  proposalDeps?: SkillProposalGateDeps;
  /** Inject for tests to capture created proposals without touching disk. */
  createPendingProposal?: (draft: PendingProposalDraft) => { id: string } | null;
  isProtectedSkill?: (skillId?: string) => boolean;
}

export interface LearningPipelineOutcome {
  ok: boolean;
  duplicate?: boolean;
  reviewed: boolean;
  lessons: number;
  route?: RouteLessonsOutcome;
  proposalId?: string;
  error?: string;
}

export async function runLearningPipeline(
  input: LearningPipelineInput,
  deps: LearningPipelineDeps = {},
): Promise<LearningPipelineOutcome> {
  const started = Date.now();
  try {
    emitLearning("started", { turnId: input.turnId });
    const store = deps.experienceStore ?? getTurnExperienceStore();
    const experience = recordTurnExperience(store, {
      turnId: input.turnId,
      task: input.task,
      assistantResponse: input.assistantResponse,
      success: input.success,
      error: input.error,
      toolsUsed: input.toolsUsed,
      skillId: input.activeSkills?.[0],
      userId: input.userId,
      sessionKey: input.sessionKey,
    });
    if (!experience.ok) {
      emitLearning("error", { turnId: input.turnId, code: "experience_write_failed", ok: false });
      return { ok: false, reviewed: false, lessons: 0, error: experience.error };
    }
    emitLearning("experience_recorded", { turnId: input.turnId, ok: true });
    if (experience.duplicate) {
      return { ok: true, duplicate: true, reviewed: false, lessons: 0 };
    }

    const skills = (input.activeSkills ?? []).filter((s): s is string => Boolean(s && s.trim()));
    if (skills.length > 0) {
      const { recorded } = recordTurnSkillOutcomes(skills, input.success);
      for (const skillId of skills) {
        emitLearning("skill_outcome", { turnId: input.turnId, skillId, ok: input.success });
      }
      void recorded;
    }

    if (!deps.review) {
      return { ok: true, reviewed: false, lessons: 0 };
    }

    const turnInfo: TurnInfo = {
      turnIndex: input.turnIndex ?? 0,
      usedTools: input.usedTools ?? (input.toolsUsed?.length ?? 0) > 0,
      hadError: input.hadError ?? !input.success,
    };
    emitLearning("review_started", { turnId: input.turnId });
    let review: BackgroundReviewResult | null = null;
    try {
      review = await deps.review(turnInfo);
    } catch (err) {
      emitLearning("error", {
        turnId: input.turnId,
        code: "review_failed",
        ok: false,
      });
      return {
        ok: false,
        reviewed: false,
        lessons: 0,
        error: err instanceof Error ? err.message : String(err),
      };
    }
    if (!review || review.lessons.length === 0) {
      emitLearning("review_completed", { turnId: input.turnId, count: 0, ok: true });
      return { ok: true, reviewed: true, lessons: 0 };
    }
    emitLearning("review_completed", { turnId: input.turnId, count: review.lessons.length, ok: true });
    emitLearning("lesson_extracted", {
      turnId: input.turnId,
      count: review.lessons.length,
      ok: true,
    });

    const ctx = deps.routeCtx ?? getLessonRouteCtx(input.userId, input.turnId);
    const route = await routeBackgroundLessons(review.lessons, ctx);
    emitLearning("lesson_routed", {
      turnId: input.turnId,
      count: route.routed,
      ok: route.errors === 0,
      code: route.errors > 0 ? "route_errors" : undefined,
    });

    const proposalDeps: SkillProposalGateDeps = deps.proposalDeps ?? {
      createPendingProposal: deps.createPendingProposal ?? createPendingSkillProposal,
      isProtectedSkill: deps.isProtectedSkill ?? isProtectedSkillName,
    };
    const gate = maybeProposeFromCandidates(
      ctx.skillCandidates ?? getSkillCandidateStore(),
      proposalDeps,
    );
    if (gate.created) {
      emitLearning("proposal_created", {
        turnId: input.turnId,
        proposalId: gate.proposalId,
        skillId: gate.affectedSkillId,
        ok: true,
      });
    }
    return {
      ok: true,
      reviewed: true,
      lessons: review.lessons.length,
      route,
      proposalId: gate.created ? gate.proposalId : undefined,
    };
  } catch (err) {
    emitLearning("error", {
      turnId: input.turnId,
      code: "pipeline_error",
      ok: false,
      durationMs: Date.now() - started,
    });
    return {
      ok: false,
      reviewed: false,
      lessons: 0,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
