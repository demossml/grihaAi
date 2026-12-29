import { TURN_POLICY, type TurnMode } from "./turn-policy.js";

/**
 * Minimal message shape the shared loop needs. Channel adapters can pass their
 * own message type as long as it is structurally compatible.
 */
export interface TurnLoopMessage {
  role: string;
  content?: string | null;
  tool_calls?: Array<{ id: string; type: string; function: { name: string; arguments: string } }>;
}

export interface TurnLoopToolCall {
  id: string;
  name: string;
  arguments: string;
}

export interface TurnLoopProviderResult {
  text: string;
  toolCalls: TurnLoopToolCall[];
}

export interface TurnLoopOptions<M extends TurnLoopMessage> {
  mode: TurnMode;
  maxOutputTokens: number;
  maxIterations?: number;
  maxEmptyResponseRetries?: number;
  maxNoToolCallRetries?: number;
  hasTools: boolean;
  messages: M[];
  isCancelled: () => boolean;
  heartbeat?: () => void;
  /** Mutates messages with pending steering and returns how many were applied. */
  applySteering: (messages: M[]) => number;
  /** Reserve budget before one provider iteration. Return undefined when exhausted. */
  reserveIteration?: () => string | undefined;
  releaseReservation?: (reservationId: string) => void;
  callProvider: (args: { iteration: number; messages: M[] }) => Promise<TurnLoopProviderResult>;
  onToolCall?: (toolCall: TurnLoopToolCall) => void;
  /** Executes a tool batch. "waiting" pauses the turn for approval/resume. */
  processToolBatch: (messages: M[], toolCalls: TurnLoopToolCall[]) => Promise<"continue" | "waiting">;
  /** Opportunity to auto-save memory on a final text without tool calls. */
  tryMemoryAutoSave?: (assistantText: string) => Promise<string | null>;
  /** Detect a text that promises an action while no tool was called. */
  shouldRetryWithoutToolCall?: (assistantText: string) => boolean;
}

export interface TurnLoopResult {
  finalText: string;
  budgetStopped: boolean;
  hadToolCalls: boolean;
  iterationsRun: number;
  waiting: boolean;
  cancelled: boolean;
}

const EMPTY_TOOL_RETRY_PROMPT =
  "Твой предыдущий ответ был пустым и без вызова инструментов. Вызови подходящий инструмент из доступного списка tools и дай ответ по его данным. Не отвечай «Готово» без результата.";
const NO_TOOL_CALL_RETRY_PROMPT =
  "В прошлом ответе ты пообещал выполнить действие, но не вызвал инструмент. Вызови подходящий инструмент из доступного списка или прямо скажи, что не можешь выполнить действие без инструмента. Не пиши «сейчас проверю/отправлю/сохраню», если инструмент не вызван.";

export async function runTurnLoop<M extends TurnLoopMessage>(
  options: TurnLoopOptions<M>,
): Promise<TurnLoopResult> {
  const maxIterations = options.maxIterations ?? TURN_POLICY.maxIterations[options.mode];
  const maxEmptyRetries = options.maxEmptyResponseRetries ?? TURN_POLICY.maxEmptyResponseRetries;
  const maxNoToolRetries = options.maxNoToolCallRetries ?? TURN_POLICY.maxNoToolCallRetries;
  const { messages } = options;
  let finalText = "";
  let emptyResponseRetries = 0;
  let noToolCallRetries = 0;
  let iterationsRun = 0;
  let hadToolCalls = false;
  let budgetStopped = false;
  const toolCallCounts = new Map<string, number>();
  const loopGuardV2 = process.env.GRIHA_LOOP_GUARD_V2 === "1";
  const toolSequence: string[] = [];
  const perToolCounts = new Map<string, number>();

  for (let iteration = 0; iteration < maxIterations; iteration++) {
    iterationsRun += 1;
    options.heartbeat?.();
    if (options.isCancelled()) {
      return { finalText, budgetStopped, hadToolCalls, iterationsRun, waiting: false, cancelled: true };
    }
    options.applySteering(messages);

    let reservationId: string | undefined;
    if (options.reserveIteration) {
      reservationId = options.reserveIteration();
      if (!reservationId) {
        budgetStopped = true;
        break;
      }
    }

    let call: TurnLoopProviderResult;
    try {
      call = await options.callProvider({ iteration, messages });
    } finally {
      if (reservationId && options.releaseReservation) {
        options.releaseReservation(reservationId);
      }
    }
    for (const toolCall of call.toolCalls) options.onToolCall?.(toolCall);

    if (options.isCancelled()) {
      return { finalText, budgetStopped, hadToolCalls, iterationsRun, waiting: false, cancelled: true };
    }

    const text = call.text;
    const lateSteering = options.applySteering(messages);
    if (call.toolCalls.length === 0 && lateSteering === 0) {
      if (!text.trim() && options.mode === "agent" && options.hasTools && emptyResponseRetries < maxEmptyRetries) {
        emptyResponseRetries += 1;
        messages.push({ role: "system", content: EMPTY_TOOL_RETRY_PROMPT } as M);
        continue;
      }
      if (
        text.trim() &&
        options.mode === "agent" &&
        options.hasTools &&
        noToolCallRetries < maxNoToolRetries &&
        options.shouldRetryWithoutToolCall?.(text)
      ) {
        noToolCallRetries += 1;
        messages.push({ role: "system", content: NO_TOOL_CALL_RETRY_PROMPT } as M);
        continue;
      }
      const memoryText = options.tryMemoryAutoSave ? await options.tryMemoryAutoSave(text) : null;
      finalText = memoryText ?? text;
      break;
    }
    if (call.toolCalls.length === 0 && lateSteering > 0) {
      if (text) messages.push({ role: "assistant", content: text } as M);
      continue;
    }

    // TRN-03: judge each call individually — a repeated call no longer blocks fresh calls in the same batch.
    const blockedCalls: Array<{ toolCall: TurnLoopToolCall; reason: "repeated_tool_call_blocked" | "tool_loop_guard_blocked" }> = [];
    const allowedCalls: TurnLoopToolCall[] = [];
    for (const toolCall of call.toolCalls) {
      const key = `${toolCall.name}:${toolCall.arguments}`;
      let reason: "repeated_tool_call_blocked" | "tool_loop_guard_blocked" | null = null;
      if ((toolCallCounts.get(key) ?? 0) >= 2) {
        reason = "repeated_tool_call_blocked";
      } else if (loopGuardV2) {
        const nextSequence = [...toolSequence, toolCall.name].slice(-12);
        const pingPong = [2, 3].some((period) => {
          if (nextSequence.length < period * 2) return false;
          const tail = nextSequence.slice(-period * 2);
          return tail.every((name, index) => name === tail[index % period]);
        });
        const pollExceeded = (perToolCounts.get(toolCall.name) ?? 0) >= 5;
        if (pingPong || pollExceeded) reason = "tool_loop_guard_blocked";
      }
      if (reason) blockedCalls.push({ toolCall, reason });
      else allowedCalls.push(toolCall);
    }
    messages.push({
      role: "assistant",
      content: text,
      tool_calls: call.toolCalls.map((toolCall) => ({
        id: toolCall.id,
        type: "function",
        function: { name: toolCall.name, arguments: toolCall.arguments },
      })),
    } as M);
    for (const { toolCall, reason } of blockedCalls) {
      messages.push({
        role: "tool",
        tool_call_id: toolCall.id,
        content: JSON.stringify({
          ok: false,
          error: reason,
          message: reason === "tool_loop_guard_blocked"
            ? "Repetitive or excessive tool calling detected; change approach or answer with the data you have."
            : "The same tool call failed repeatedly; change arguments, use another tool, or answer honestly.",
        }),
      } as unknown as M);
    }
    if (allowedCalls.length === 0) continue;
    for (const toolCall of allowedCalls) {
      toolSequence.push(toolCall.name);
      perToolCounts.set(toolCall.name, (perToolCounts.get(toolCall.name) ?? 0) + 1);
    }
    for (const toolCall of allowedCalls) {
      const key = `${toolCall.name}:${toolCall.arguments}`;
      toolCallCounts.set(key, (toolCallCounts.get(key) ?? 0) + 1);
    }
    hadToolCalls = true;
    const outcome = await options.processToolBatch(messages, allowedCalls);
    if (outcome === "waiting") {
      return { finalText, budgetStopped, hadToolCalls, iterationsRun, waiting: true, cancelled: false };
    }
  }

  if (options.isCancelled()) {
    return { finalText, budgetStopped, hadToolCalls, iterationsRun, waiting: false, cancelled: true };
  }
  return { finalText, budgetStopped, hadToolCalls, iterationsRun, waiting: false, cancelled: false };
}
