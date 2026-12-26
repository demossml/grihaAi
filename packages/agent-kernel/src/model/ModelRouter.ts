import type { Lane } from "../contracts/plan.js";

export type ModelTier = "fast" | "main" | "reasoning";

export interface RoutingInput {
  readonly text: string;
  readonly mode?: "chat" | "agent" | "auto";
  readonly isGroup?: boolean;
  readonly isAutomation?: boolean;
  readonly hasAttachments?: boolean;
  readonly availableToolCount?: number;
  readonly historyCount?: number;
  readonly explicitDeep?: boolean;
  readonly previousFailure?: boolean;
}

export interface RoutingDecision {
  readonly lane: Lane;
  readonly tier: ModelTier;
  readonly confidence: number;
  readonly plannerRequired: boolean;
  readonly reasons: readonly string[];
}

const DEEP_PATTERNS = [
  /(?:^|[\s.,!?;:])(план|спланир|стратег|исследуй|проанализируй|сравни|сравнение|архитектур|рефактор|расследован|investigat|roadmap)/i,
  /(?:^|[\s.,!?;:])(multi[-\s]?step|end[-\s]?to[-\s]?end|по\s+шагам|несколько\s+шагов|декомпоз)/i,
];

const DELEGATION_PATTERNS = [/(?:^|[\s.,!?;:])(subagent|субагент|делегир|команд[ае]\s+агент|параллельн)/i];
const STANDARD_TOOL_PATTERNS = [
  /(?:^|[\s.,!?;:])(найди|поиск|запиши|сохрани|создай|напомни|проверь|отправь|покажи|запланируй|посчитай|сводк)/i,
  /\b(search|remember|create|remind|send|check|schedule|summarize)\b/i,
];

export class ModelRouter {
  constructor(
    private readonly options: {
      readonly fastConfidenceThreshold?: number;
      readonly fastMaxChars?: number;
      readonly standardMaxChars?: number;
    } = {},
  ) {}

  route(input: RoutingInput): RoutingDecision {
    const text = input.text.trim();
    const threshold = this.options.fastConfidenceThreshold ?? 0.7;
    if (input.isAutomation) {
      return { lane: "automation", tier: "main", confidence: 1, plannerRequired: true, reasons: ["automation_request"] };
    }
    const deepHits = [...DEEP_PATTERNS, ...DELEGATION_PATTERNS].filter((pattern) => pattern.test(text)).length;
    const longHistory = (input.historyCount ?? 0) > 40;
    if (input.explicitDeep || deepHits >= 2 || (deepHits >= 1 && text.length > 600) || (input.hasAttachments && input.availableToolCount && input.availableToolCount > 8)) {
      return { lane: "deep", tier: "reasoning", confidence: Math.min(1, 0.75 + deepHits * 0.1), plannerRequired: true, reasons: ["complex_or_ambiguous_request", ...(longHistory ? ["long_history"] : [])] };
    }
    const toolNeeded = STANDARD_TOOL_PATTERNS.some((pattern) => pattern.test(text));
    if (input.mode === "agent" || toolNeeded || (input.availableToolCount ?? 0) > 0 && /\b(api|http|file|таблиц|документ|календар|задач)\b/i.test(text)) {
      return { lane: "standard", tier: "main", confidence: 0.78, plannerRequired: false, reasons: ["tool_or_action_request"] };
    }
    const shortEnough = text.length <= (this.options.fastMaxChars ?? 600);
    const ambiguous = /[?？]/.test(text) && text.length > (this.options.standardMaxChars ?? 400);
    const confidence = shortEnough && !ambiguous ? 0.85 : 0.55;
    if (confidence >= threshold && !input.previousFailure) {
      return { lane: "fast", tier: "fast", confidence, plannerRequired: false, reasons: ["simple_short_request"] };
    }
    return { lane: "standard", tier: "main", confidence, plannerRequired: false, reasons: [ambiguous ? "long_ambiguous_question" : "below_fast_threshold", ...(input.previousFailure ? ["previous_failure"] : [])] };
  }

  modelForTier(tier: ModelTier): "fast" | "main" | "reasoning" {
    return tier;
  }

  shouldEscalate(decision: RoutingDecision, failure: boolean): boolean {
    return failure && decision.lane === "fast";
  }
}

export const DEFAULT_MODEL_ROUTER = new ModelRouter();
