/**
 * Shared turn policy for both channel runtimes: iteration limits, output
 * budgets and canonical empty-response text. Keeping this in one place prevents
 * PWA and Telegram from diverging on the same failure modes.
 */
export type TurnMode = "chat" | "agent";

export const TURN_POLICY = {
  maxIterations: { chat: 1, agent: 5 },
  maxOutputTokens: { chat: 300, agent: 600, generativeUi: 1600 },
  maxEmptyResponseRetries: 2,
  maxNoToolCallRetries: 1,
} as const;

export function maxTurnIterations(mode: TurnMode): number {
  return TURN_POLICY.maxIterations[mode];
}

export function maxTurnOutputTokens(mode: TurnMode, options: { generativeUi?: boolean } = {}): number {
  if (mode === "agent" && options.generativeUi) return TURN_POLICY.maxOutputTokens.generativeUi;
  return TURN_POLICY.maxOutputTokens[mode];
}

export function emptyResponseText(reason: "empty_model_response" | "tool_loop_exhausted"): string {
  return reason === "tool_loop_exhausted"
    ? "Гриша не отвечает: модель не вернула итоговый ответ после вызова инструментов. Попробуйте повторить запрос."
    : "Гриша не отвечает: пришёл пустой ответ от модели. Попробуйте повторить запрос.";
}
