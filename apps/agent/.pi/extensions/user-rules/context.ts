/**
 * Per-session Telegram context registry.
 *
 * The Telegram session pool sets the current chat/user context right before
 * calling `session.prompt(...)`; the user-rules `before_agent_start` handler
 * reads it via the session id to know which chat (and user) the turn belongs
 * to. This is what lets soft rules be scoped per chat without an LLM call.
 */

export interface SessionChatContext {
  chatId: string;
  userId: string;
  /** Тема форума (message_thread_id); отсутствует в обычных группах/DM. */
  threadId?: string;
  /** P4: update_id входящего сообщения (для correlation id). */
  updateId?: number;
  /** Telegram message_id входящего сообщения (для jump-to-source памяти). */
  messageId?: string;
  /** P4: correlation id текущего хода (tg.{chatId}.{updateId}). */
  correlationId?: string;
  /** Skills actually invoked during this turn (for quality outcomes). */
  usedSkills?: string[];
}

const registry = new Map<string, SessionChatContext>();

export function setSessionContext(
  sessionId: string,
  context: SessionChatContext | undefined,
): void {
  if (context) registry.set(sessionId, { ...context, usedSkills: [] });
  else registry.delete(sessionId);
}

export function getSessionContext(sessionId: string): SessionChatContext | undefined {
  return registry.get(sessionId);
}

/** Record an explicitly invoked skill (slash command or skill dispatch). */
export function recordSessionSkillUsed(sessionId: string, skillId: string): void {
  const trimmed = skillId.trim();
  if (!trimmed) return;
  const ctx = registry.get(sessionId);
  if (!ctx) return;
  const list = ctx.usedSkills ?? [];
  if (!list.includes(trimmed)) list.push(trimmed);
  ctx.usedSkills = list;
}

export function getSessionUsedSkills(sessionId: string): string[] {
  return [...(registry.get(sessionId)?.usedSkills ?? [])];
}

export function clearSessionContext(sessionId: string): void {
  registry.delete(sessionId);
}
