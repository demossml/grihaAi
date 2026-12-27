/**
 * Semantic end-of-turn heuristics ported from Pipecat's turn completion markers
 * (complete `*`, incomplete short `◐`, incomplete long `○`) and LiveKit EOT.
 */

export type TurnCompletionKind = "complete" | "incomplete_short" | "incomplete_long";

export interface TurnCompletionResult {
  readonly kind: TurnCompletionKind;
  readonly confidence: number;
  readonly reason: string;
}

export interface TurnCompletionStrategy {
  classify(text: string): TurnCompletionResult;
  stripMarkers(text: string): string;
}

const INCOMPLETE_WORDS: Record<string, true> = {
  и: true, а: true, но: true, или: true, либо: true, потому: true, что: true, чтобы: true,
  если: true, когда: true, где: true, куда: true, откуда: true, как: true,
  который: true, которая: true, которое: true, которые: true, которого: true, которую: true, которых: true,
  в: true, во: true, на: true, с: true, со: true, к: true, ко: true, по: true, о: true, об: true, обо: true,
  от: true, до: true, для: true, без: true, при: true, про: true, над: true, под: true, между: true,
  перед: true, через: true, после: true, из: true, за: true, у: true, не: true, ни: true,
  типа: true, вроде: true, "то есть": true,
  ну: true, э: true, эм: true, ээ: true, мм: true, вот: true, значит: true, короче: true,
};

const INCOMPLETE_TAIL = /(?:как\s+бы|то\s+есть|так\s+сказать|в\s+общем|короче|значит|слушай|смотри|понимаешь|подожди|минутку)\s*$/iu;

const QUESTION_START = /^(кто|что|где|когда|почему|зачем|как|какой|какая|какое|какие|сколько|можно|нужно|можешь|сделай|скажи|расскажи|покажи|дай|открой|включи|выключи|запиши|запомни|напомни|создай|добавь|удали|измени|найди|посчитай)\b/i;

export class HeuristicCompletionStrategy implements TurnCompletionStrategy {
  classify(raw: string): TurnCompletionResult {
    const text = raw.replace(/\[(?:music|noise|silence|inaudible)\]/gi, " ").trim();
    if (!text) return { kind: "incomplete_short", confidence: 0.9, reason: "empty" };
    const normalized = text.toLowerCase().replace(/[.!?…]+$/u, "").trim();
    if (!normalized) return { kind: "complete", confidence: 0.8, reason: "punctuation_only" };

    if (/(?:\.{2,}|…|—|-|,|:;)\s*$/u.test(text)) {
      return { kind: "incomplete_long", confidence: 0.8, reason: "trailing_pause_punctuation" };
    }
    const words = normalized.split(/\s+/u).filter(Boolean);
    const last = words[words.length - 1] ?? "";
    if (INCOMPLETE_WORDS[last] === true && words.length > 0) {
      return { kind: "incomplete_short", confidence: 0.72, reason: "trailing_conjunction_or_preposition" };
    }
    if (INCOMPLETE_TAIL.test(normalized)) {
      return { kind: "incomplete_short", confidence: 0.66, reason: "trailing_discourse_marker" };
    }
    if (/[.!?]/u.test(text) && !text.endsWith("..")) {
      return { kind: "complete", confidence: 0.95, reason: "terminal_punctuation" };
    }
    if (QUESTION_START.test(normalized) && words.length <= 12) {
      return { kind: "complete", confidence: 0.85, reason: "direct_request_or_question" };
    }
    if (words.length <= 2) {
      return { kind: "complete", confidence: 0.85, reason: "short_utterance" };
    }
    return { kind: "complete", confidence: 0.78, reason: "heuristic_fallback" };
  }

  stripMarkers(raw: string): string {
    return raw.replace(/^\s*[●◐○]\s*/u, "").trim();
  }
}

/** Optional adapter for a model that answers with `* / ◐ / ○` markers. */
export class LlmMarkerCompletionStrategy implements TurnCompletionStrategy {
  private readonly fallback = new HeuristicCompletionStrategy();

  classify(raw: string): TurnCompletionResult {
    const trimmed = raw.trimStart();
    if (trimmed.startsWith("◐")) return { kind: "incomplete_short", confidence: 0.9, reason: "llm_marker_incomplete_short" };
    if (trimmed.startsWith("○")) return { kind: "incomplete_long", confidence: 0.9, reason: "llm_marker_incomplete_long" };
    if (trimmed.startsWith("*")) return { kind: "complete", confidence: 0.98, reason: "llm_marker_complete" };
    return this.fallback.classify(raw);
  }

  stripMarkers(raw: string): string {
    return raw.replace(/^\s*[●◐○*]\s*/u, "").trim();
  }
}

export function createCompletionStrategy(mode: "heuristic" | "semantic_llm" = "heuristic"): TurnCompletionStrategy {
  return mode === "semantic_llm" ? new LlmMarkerCompletionStrategy() : new HeuristicCompletionStrategy();
}
