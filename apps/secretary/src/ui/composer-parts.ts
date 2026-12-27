export interface ComposerSlots<T = string> {
  controls: T[];
  footer: T[];
  below: T[];
  suggestions: T[];
  attach: T[];
}

export function createComposerSlots<T = string>(): ComposerSlots<T> {
  return { controls: [], footer: [], below: [], suggestions: [], attach: [] };
}

export function parseComposerMentions(text: string): Array<{ id: string; label: string; index: number }> {
  const result: Array<{ id: string; label: string; index: number }> = [];
  const regex = /(?:^|\s)@([a-zA-Z0-9_.:-]{1,80})/g;
  for (const match of text.matchAll(regex)) {
    const label = match[1] ?? "";
    if (!label) continue;
    result.push({ id: label.toLowerCase(), label, index: match.index ?? 0 });
  }
  return result;
}

export function parsePromptTemplates(text: string): Array<{ name: string; args: string; index: number }> {
  if (!text.startsWith("/")) return [];
  const match = text.match(/^\/([a-zA-Z0-9_-]{1,40})(?:\s+(.*))?$/);
  if (!match) return [];
  return [{ name: (match[1] ?? "").toLowerCase(), args: match[2] ?? "", index: 0 }];
}

export function composerDraftKey(input: { conversationId?: string | null; roomId?: string | null; deviceId?: string | null }): string {
  return `draft:${input.conversationId ?? input.roomId ?? "new"}:${input.deviceId ?? "device"}`;
}

export function mergeComposerQueue(current: readonly string[], incoming: string): { queued: string[]; sendNow: boolean } {
  const text = incoming.trim();
  if (!text) return { queued: [...current], sendNow: false };
  return { queued: [...current, text], sendNow: current.length === 0 };
}
