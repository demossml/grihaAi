/**
 * L3 — диспетчер маршрутизации уроков review в handlers.
 *
 * `routeLesson` (routing.ts) даёт target; здесь — реальные handlers:
 *   factual    → memory   (MemoryEngine.remember, lesson)
 *   preference → user-model (UserModelStore.observe, candidate preference)
 *   procedural → skill   (SkillCandidateStore — ТОЛЬКО evidence, без proposal)
 *
 * Skill-branch НЕ вызывает applySkillProposal и НЕ пишет SKILL.md — только
 * накапливает candidate evidence (proposal/gate — в L4).
 *
 * Ни один handler не бросает наружу: ошибки → "error", unknown/drop → "drop".
 *
 * Durability: SkillCandidateStore/UserModelStore/SqliteMemoryEngine persist
 * under `~/.grish-ai/learning/` + `memory.sqlite` when the learning pipeline
 * flag is on. Flag off keeps the legacy in-memory singletons (1:1).
 */
import fs from "node:fs";
import path from "node:path";
import { getConfigDir } from "@griha/config";
import { InMemoryMemoryStore } from "../memory/store.js";
import { SqliteMemoryEngine } from "../memory/sqlite-store.js";
import type { MemoryEngine } from "../memory/types.js";
import { UserModelStore } from "./user-model.js";
import { routeLesson } from "./routing.js";
import { isLearningPipelineEnabled } from "./flag.js";

export type LessonTarget = "memory" | "skill" | "user-model" | "drop";

export interface RoutedLesson {
  content: string;
  source?: string;
}

export interface SkillCandidateEvidence {
  content: string;
  source: string;
  createdAt: string;
  /** Опционально — для per-skill дедупа предложений (L4). */
  skillId?: string;
}

export interface SkillCandidateStoreOptions {
  now?: () => string;
  /** Optional durable JSON file; atomic write on mutation, load on start. */
  filePath?: string;
}

/** L3: candidate evidence только; threshold + proposal — в L4. */
export class SkillCandidateStore {
  private readonly items: SkillCandidateEvidence[] = [];
  private readonly now: () => string;
  private readonly filePath?: string;

  constructor(options: (() => string) | SkillCandidateStoreOptions = {}) {
    if (typeof options === "function") {
      this.now = options;
    } else {
      this.now = options.now ?? (() => new Date().toISOString());
      this.filePath = options.filePath;
    }
    this.load();
  }

  private load(): void {
    if (!this.filePath) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, "utf8")) as unknown;
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (item && typeof item === "object" && typeof (item as SkillCandidateEvidence).content === "string") {
            this.items.push(item as SkillCandidateEvidence);
          }
        }
      }
    } catch {
      // missing or corrupt file — start empty
    }
  }

  private persist(): void {
    if (!this.filePath) return;
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const tmp = `${this.filePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.items, null, 2), "utf8");
      fs.renameSync(tmp, this.filePath);
    } catch {
      // best-effort: in-memory state remains authoritative
    }
  }

  add(content: string, source: string, skillId?: string): SkillCandidateEvidence {
    const normalized = content.trim();
    const duplicate = this.items.find(
      (e) => e.content.trim() === normalized && (e.skillId ?? undefined) === (skillId ?? undefined),
    );
    if (duplicate) return { ...duplicate };
    const evidence: SkillCandidateEvidence = {
      content: normalized,
      source,
      createdAt: this.now(),
      skillId,
    };
    this.items.push(evidence);
    this.persist();
    return evidence;
  }

  list(): SkillCandidateEvidence[] {
    return [...this.items];
  }

  count(): number {
    return this.items.length;
  }
}

export interface LessonRouteCtx {
  userId?: string;
  turnId?: string;
  memory: MemoryEngine;
  userModel: UserModelStore;
  skillCandidates: SkillCandidateStore;
}

export type ApplyLessonRouteResult = "ok" | "drop" | "error";

export async function applyLessonRoute(
  route: { target: LessonTarget; kind?: string },
  lesson: RoutedLesson,
  ctx: LessonRouteCtx,
): Promise<ApplyLessonRouteResult> {
  switch (route.target) {
    case "drop":
      return "drop";
    case "memory":
      return memoryHandler(lesson, ctx);
    case "user-model":
      return userModelHandler(lesson, ctx);
    case "skill":
      return skillCandidateHandler(lesson, ctx);
    default:
      return "drop";
  }
}

async function memoryHandler(lesson: RoutedLesson, ctx: LessonRouteCtx): Promise<"ok" | "error"> {
  try {
    const source = lesson.source ?? "background-review";
    await ctx.memory.remember({
      type: "lesson",
      content: lesson.content,
      source,
      confidence: 0.5,
      provenance: source,
    });
    return "ok";
  } catch {
    return "error";
  }
}

async function userModelHandler(lesson: RoutedLesson, ctx: LessonRouteCtx): Promise<"ok" | "error"> {
  try {
    ctx.userModel.observe("preference", lesson.content, lesson.source ?? "background-review", 0.5);
    return "ok";
  } catch {
    return "error";
  }
}

async function skillCandidateHandler(
  lesson: RoutedLesson,
  ctx: LessonRouteCtx,
): Promise<"ok" | "error"> {
  try {
    ctx.skillCandidates.add(lesson.content, lesson.source ?? "background-review");
    return "ok";
  } catch {
    return "error";
  }
}

let memorySingleton: MemoryEngine | null = null;
let userModelSingleton: UserModelStore | null = null;
let skillCandidateSingleton: SkillCandidateStore | null = null;

export function learningDataDir(): string {
  return path.join(getConfigDir(), "learning");
}

export function defaultUserModelPath(): string {
  return path.join(learningDataDir(), "user-model.json");
}

export function defaultSkillCandidatesPath(): string {
  return path.join(learningDataDir(), "skill-candidates.json");
}

/** Process-wide ctx; durable when GRIHA_LEARNING_PIPELINE=1, legacy in-memory otherwise. */
export function getLessonRouteCtx(userId?: string, turnId?: string): LessonRouteCtx {
  const durable = isLearningPipelineEnabled();
  if (!memorySingleton) {
    memorySingleton = durable ? new SqliteMemoryEngine() : new InMemoryMemoryStore();
  }
  if (!userModelSingleton) {
    userModelSingleton = new UserModelStore(
      durable ? { filePath: defaultUserModelPath() } : {},
    );
  }
  if (!skillCandidateSingleton) {
    skillCandidateSingleton = new SkillCandidateStore(
      durable ? { filePath: defaultSkillCandidatesPath() } : {},
    );
  }
  return {
    userId,
    turnId,
    memory: memorySingleton,
    userModel: userModelSingleton,
    skillCandidates: skillCandidateSingleton,
  };
}

/** Process-wide store накопленного procedural-evidence (L4 гейт). */
export function getSkillCandidateStore(): SkillCandidateStore {
  if (!skillCandidateSingleton) {
    skillCandidateSingleton = new SkillCandidateStore(
      isLearningPipelineEnabled() ? { filePath: defaultSkillCandidatesPath() } : {},
    );
  }
  return skillCandidateSingleton;
}

/** Reset process-wide learning stores (tests, after changing GRISH_AI_HOME). */
export function resetLessonRouteStoresForTests(): void {
  if (memorySingleton instanceof SqliteMemoryEngine) memorySingleton.close();
  memorySingleton = null;
  userModelSingleton = null;
  skillCandidateSingleton = null;
}

export interface RouteLessonsOutcome {
  routed: number;
  dropped: number;
  errors: number;
}

/** Прогоняет список уроков review через routeLesson → applyLessonRoute. */
export async function routeBackgroundLessons(
  lessons: ReadonlyArray<{ content: string; kind?: string }>,
  ctx: LessonRouteCtx = getLessonRouteCtx(),
): Promise<RouteLessonsOutcome> {
  const outcome: RouteLessonsOutcome = { routed: 0, dropped: 0, errors: 0 };
  for (const lesson of lessons) {
    if (!lesson || typeof lesson.content !== "string" || !lesson.content.trim()) continue;
    const route = routeLesson({ content: lesson.content, source: "background-review" });
    const result = await applyLessonRoute(
      route,
      { content: lesson.content, source: "background-review" },
      ctx,
    );
    if (result === "ok") outcome.routed++;
    else if (result === "drop") outcome.dropped++;
    else outcome.errors++;
  }
  return outcome;
}
