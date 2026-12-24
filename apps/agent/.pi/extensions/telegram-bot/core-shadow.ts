import { buildDecisionPlan, inheritFollowUpPlan } from "@griha/decision-core";
import { discoverSkillsSync, filterSkillsForCapabilities } from "@griha/skills";
import { getSessionDecisionPlan } from "../../../src/runtime/decision/plan-registry.js";
import { getPiToolRegistry } from "./pi-tool-bridge.js";

export interface CoreShadowInput {
  sessionId: string;
  chatId?: string;
  threadId?: string;
  userId?: string;
  text: string;
  isGroupChat?: boolean;
}

export interface CoreShadowLegacyRouting {
  role?: string;
  complexity?: string;
  kind?: string;
  initialMaxTokens?: number;
}

export interface CoreShadowRecord {
  planId: string;
  routerVersion: string;
  domain: string;
  action: string;
  mode: string;
  skill: string | null;
  allowedTools: string[];
  approvalRequired: boolean;
  approvalReason: string;
  outputFormat: string;
  maxOutputTokens: number;
  requiresTools: boolean;
  telegramToolsCount: number;
  missingAllowedTools: string[];
  plannedToolsAvailable: boolean;
  legacy: CoreShadowLegacyRouting;
}

/**
 * Stage 3 of the unified core rollout: compute the same DecisionPlan the
 * Telegram core-agent will use, without calling the provider or running tools.
 * Only active when GRIHA_TG_CORE=shadow so production behavior is unchanged.
 */
export function isCoreShadowEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.GRIHA_TG_CORE === "shadow";
}

export function buildCoreShadowRecord(
  input: CoreShadowInput,
  legacy: CoreShadowLegacyRouting,
): CoreShadowRecord {
  const skills = filterSkillsForCapabilities(discoverSkillsSync(), ["*"]).filter(
    (skill) => skill.trustTier !== "unreviewed" || process.env.GRIHA_SKILLS_ALLOW_UNREVIEWED === "1",
  );
  const registry = getPiToolRegistry(input.sessionId);
  const rawPlan = buildDecisionPlan({
    tenantId: input.chatId ?? "default",
    userId: input.userId ?? "anonymous",
    chatId: input.chatId,
    threadId: input.threadId,
    channel: "telegram",
    sessionId: input.sessionId,
    mode: "auto",
    text: input.text,
    isGroupChat: input.isGroupChat,
    skillAllowList: skills.map((skill) => skill.name),
    now: new Date().toISOString(),
  });
  const plan = inheritFollowUpPlan(rawPlan, getSessionDecisionPlan(input.sessionId));
  const missingAllowedTools = plan.allowedTools.filter((name) => !registry?.has(name));
  return {
    planId: plan.planId,
    routerVersion: plan.routerVersion,
    domain: plan.intent.domain,
    action: plan.intent.action,
    mode: plan.mode,
    skill: plan.skill?.id ?? null,
    allowedTools: plan.allowedTools,
    approvalRequired: plan.approval.required,
    approvalReason: plan.approval.reason,
    outputFormat: plan.output.format,
    maxOutputTokens: plan.output.maxOutputTokens,
    requiresTools: plan.allowedTools.length > 0,
    telegramToolsCount: registry?.names().length ?? 0,
    missingAllowedTools,
    plannedToolsAvailable: missingAllowedTools.length === 0,
    legacy,
  };
}
