/**
 * Phase 7 — Learning / Experience публичный API (чистые функции).
 * Ничего не подключено к production-путям.
 */
export {
  classifyLesson,
  routeLesson,
  type Lesson,
  type LessonKind,
  type LessonRoute,
} from "./routing.js";
export {
  ExperienceStore,
  type ExperienceInput,
  type ExperienceQuery,
  type ExperienceRecord,
} from "./experience.js";
export {
  TurnExperienceStore,
  defaultExperiencePath,
  getTurnExperienceStore,
  type TurnExperienceInput,
  type TurnExperienceRecord,
  type TurnExperienceStoreOptions,
} from "./turn-experience.js";
export {
  recordTurnExperience,
  type RecordTurnExperienceResult,
} from "./record-turn-experience.js";
export {
  getQualityTracker,
  qualityPath,
  recordSkillOutcomes,
  recordTurnSkillOutcomes,
  type QualityOutcomeLine,
} from "./quality-wire.js";
export {
  SkillCandidateStore,
  applyLessonRoute,
  getLessonRouteCtx,
  getSkillCandidateStore,
  routeBackgroundLessons,
  type ApplyLessonRouteResult,
  type LessonRouteCtx,
  type LessonTarget,
  type RoutedLesson,
  type RouteLessonsOutcome,
  type SkillCandidateEvidence,
} from "./apply-lesson-route.js";
export {
  LEARNING_THRESHOLDS,
  maybeCreateSkillProposal,
  maybeProposeFromCandidates,
  type PendingProposalDraft,
  type SkillProposalGateDeps,
  type SkillProposalGateResult,
  type SkillProposalRisk,
} from "./skill-proposal-gate.js";
export {
  evaluateCandidate,
  evaluateCandidateAgainstBaseline,
  detectRegression,
  type CandidateEvaluation,
} from "./skill-evaluation.js";
export {
  maybeRollbackOnRegression,
  type MaybeRollbackInput,
  type RegressionDecision,
  type RollbackResult,
} from "./regression.js";
export {
  runLearningPipeline,
  type LearningPipelineDeps,
  type LearningPipelineInput,
  type LearningPipelineOutcome,
} from "./pipeline.js";
export {
  emitLearning,
  type LearningTelemetryEvent,
} from "./telemetry.js";
export { isLearningPipelineEnabled } from "./flag.js";
export {
  resetLessonRouteStoresForTests,
  learningDataDir,
  defaultUserModelPath,
  defaultSkillCandidatesPath,
} from "./apply-lesson-route.js";
export { statementsConflict } from "./user-model.js";
export { SqliteMemoryEngine } from "../memory/sqlite-store.js";
export {
  UserModelStore,
  type UserInsight,
  type UserInsightCategory,
  type UserInsightStatus,
  type UserModelStoreOptions,
} from "./user-model.js";
export {
  DEFAULT_QUALITY_OPTIONS,
  SkillQualityTracker,
  type QualityTrackerOptions,
  type SkillOutcome,
  type SkillQuality,
} from "./quality.js";
export {
  DEFAULT_BACKGROUND_REVIEW_POLICY,
  shouldBackgroundReview,
  type BackgroundReviewDecision,
  type BackgroundReviewPolicy,
  type BackgroundReviewResult,
  type TurnInfo,
} from "./background.js";
