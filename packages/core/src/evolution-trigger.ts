export interface EvolutionCommandInput {
  text: string;
  conversationId?: string;
  turnId?: string;
  messageIds?: string[];
  channel?: string;
  now?: Date;
}

export interface EvolutionCommandRequest {
  trigger: "manual" | "user_feedback";
  question: string;
  scope: Record<string, unknown>;
  context: Record<string, unknown>;
  budget: { max_tokens: number; timeout_seconds: number };
}

const FEEDBACK_PATTERN =
  /(?:гриш[ау]?[,\s]*)?(?:ты|вы)\s+ошиб(?:ся|лась|лись|ался|алась|ались)|ты\s+неправ|неправильн(?:ый|о|ая)\s+ответ|ответ\s+неверн|ошиб(?:ся|лась)\s+в\s+ответ|выдал\s+неправильн/i;
const INVESTIGATION_PATTERN =
  /контур\s+исследования|исследовательск[а-яё]*\s+контур|подними\s+контур|поднять\s+контур|исследуй|расследуй|разбери\s+(?:последн|ошибк|логи)|проверь\s+логи|проверь\s+ошибк/i;
// Owner asks to hand the current errors over to Evolution:
// «передай ошибки в контур», «какие ошибки произошли — отправь в исследовательский контур».
const TRANSFER_ERRORS_PATTERN =
  /(?:переда(?:й|йте|ть|вать)|отправ(?:ь|ьте|ить|лять)|сообщ(?:и|ите|ить)|залог(?:ируй|ировать)|зафиксир(?:уй|ировать))[^.!?]{0,80}ошибк|ошибк[а-яё]*[^.!?]{0,60}(?:переда|отправ|сообщ|исследовательск|контур)|какие\s+ошибк|что\s+за\s+ошибк/i;

function isoMinus(now: Date, ms: number): string {
  return new Date(now.getTime() - ms).toISOString();
}

function parseMessageCount(text: string): number | undefined {
  const match = /последн[а-яё]*\s+(\d+)\s+сообщен/i.exec(text);
  if (!match) return undefined;
  const n = Number(match[1]);
  return Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), 100) : undefined;
}

export function parseEvolutionCommand(input: EvolutionCommandInput): EvolutionCommandRequest | null {
  const text = input.text.trim();
  if (!text) return null;
  const lower = text.toLowerCase();
  const now = input.now ?? new Date();
  const context: Record<string, unknown> = {
    ...(input.conversationId ? { conversation_id: input.conversationId } : {}),
    ...(input.turnId ? { turn_id: input.turnId } : {}),
    ...(input.messageIds?.length ? { message_ids: input.messageIds } : {}),
    ...(input.channel ? { channel: input.channel } : {}),
    correction: text,
  };
  // Investigations use tool calls for evidence; 8000 tokens ran out after the first
  // tool round (prompt + completion), failing before the final answer.
  const budget = { max_tokens: 32000, timeout_seconds: 120 };

  if (FEEDBACK_PATTERN.test(lower)) {
    return {
      trigger: "user_feedback",
      question: text,
      scope: {
        kind: "last_messages",
        count: 10,
        ...(input.conversationId ? { conversation_id: input.conversationId } : {}),
      },
      context: { ...context, correction: text },
      budget,
    };
  }

  if (TRANSFER_ERRORS_PATTERN.test(lower)) {
    return {
      trigger: "manual",
      question: text,
      scope: {
        kind: "last_messages",
        count: 10,
        ...(input.conversationId ? { conversation_id: input.conversationId } : {}),
      },
      context,
      budget,
    };
  }

  if (!INVESTIGATION_PATTERN.test(lower)) return null;

  const messageCount = parseMessageCount(lower);
  if (messageCount) {
    return {
      trigger: "manual",
      question: text,
      scope: {
        kind: "last_messages",
        count: messageCount,
        ...(input.conversationId ? { conversation_id: input.conversationId } : {}),
      },
      context,
      budget,
    };
  }

  const errorIntent = /ошибк|error|сбо[йя]|исключен/i.test(lower);
  if (/за\s+час|последн[а-яё]*\s+час|hour/i.test(lower)) {
    return {
      trigger: "manual",
      question: text,
      scope: {
        kind: "last_window",
        from: isoMinus(now, 60 * 60 * 1000),
        to: now.toISOString(),
        ...(errorIntent ? { severity: "ERROR" } : {}),
        ...(input.conversationId ? { conversation_id: input.conversationId } : {}),
      },
      context,
      budget,
    };
  }

  if (/последн[а-яё]*\s+(?:день|сутки)|за\s+сутки|24\s*час/i.test(lower)) {
    return {
      trigger: "manual",
      question: text,
      scope: {
        kind: "last_window",
        from: isoMinus(now, 24 * 60 * 60 * 1000),
        to: now.toISOString(),
        ...(errorIntent ? { severity: "ERROR" } : {}),
        ...(input.conversationId ? { conversation_id: input.conversationId } : {}),
      },
      context,
      budget,
    };
  }

  return {
    trigger: "manual",
    question: text,
    scope: {
      kind: "last_window",
      from: isoMinus(now, 24 * 60 * 60 * 1000),
      to: now.toISOString(),
      ...(errorIntent ? { severity: "ERROR" } : {}),
      ...(input.conversationId ? { conversation_id: input.conversationId } : {}),
    },
    context,
    budget,
  };
}
