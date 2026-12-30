import type { MemoryItem } from "@griha/secretary-core";
import type {
  MemoryPort,
  MemoryRecallRequest,
  MemoryRecallResult,
  MemoryRecord,
  MemoryRememberInput,
  MemoryScope,
} from "@griha/secretary-data";
import type { TelegramMemoryItem, TelegramMemoryItemKind } from "@griha/shared-types";
import type { GroupMemoryService } from "./GroupMemoryService.js";

function toMemoryKind(kind: TelegramMemoryItemKind): MemoryRememberInput["kind"] {
  if (kind === "decision") return "decision";
  if (kind === "follow_up") return "task_context";
  return "fact";
}

function toGroupKind(kind: MemoryRememberInput["kind"]): TelegramMemoryItemKind {
  if (kind === "decision") return "decision";
  if (kind === "task_context") return "follow_up";
  return "note";
}

function toRecord(item: TelegramMemoryItem): MemoryRecord {
  return {
    id: item.id,
    text: item.text,
    kind: toMemoryKind(item.kind),
    importance: 0.6,
    confidence: item.confidence,
    updatedAt: item.updatedAt,
    sourceChannel: "telegram",
    sourceConversationId: item.chatId,
    ...(item.sourceMessageIds[0] ? { sourceMessageId: item.sourceMessageIds[0] } : {}),
    trust: "trusted",
  };
}

/** MemoryPort adapter for the existing chat-scoped group memory store. */
export class GroupMemoryPort implements MemoryPort {
  constructor(private readonly service: GroupMemoryService) {}

  async recall(input: MemoryRecallRequest): Promise<MemoryRecallResult> {
    return this.recallSync(input);
  }

  recallSync(input: MemoryRecallRequest): MemoryRecallResult {
    const scope = input.scope.scope ?? "personal";
    const chatId = input.scope.conversationId;
    if (scope !== "group" || !chatId) return { records: [], strategy: "lexical", totalChars: 0 };
    const limit = Math.min(20, Math.max(1, Math.floor(input.limit ?? 6)));
    const maxChars = Math.min(8000, Math.max(120, Math.floor(input.maxChars ?? 1200)));
    const items = input.query.trim()
      ? this.service.search(chatId, input.query, limit * 2)
      : this.service.list(chatId, { limit: limit * 2 });
    const records: MemoryRecord[] = [];
    const seen = new Set<string>();
    let totalChars = 0;
    for (const item of items) {
      if (records.length >= limit) break;
      if (seen.has(item.id)) continue;
      const record = toRecord(item);
      if (input.kind && record.kind !== input.kind) continue;
      if (records.length > 0 && totalChars + record.text.length > maxChars) break;
      seen.add(item.id);
      records.push(record);
      totalChars += record.text.length;
    }
    return { records, strategy: "lexical", totalChars };
  }

  async remember(input: MemoryRememberInput): Promise<MemoryItem> {
    const chatId = input.scope.conversationId;
    if ((input.scope.scope ?? "personal") !== "group" || !chatId) {
      throw new Error("GroupMemoryPort supports only group scope with conversationId.");
    }
    const item = this.service.addManual({
      chatId,
      kind: toGroupKind(input.kind),
      text: input.text,
      ...(input.confidence !== undefined ? { confidence: input.confidence } : {}),
      ...(input.sourceMessageId ? { sourceMessageIds: [input.sourceMessageId] } : {}),
    });
    return {
      id: item.id,
      tenantId: input.scope.tenantId,
      userId: input.scope.userId,
      kind: input.kind,
      text: item.text,
      status: "active",
      confidence: item.confidence,
      importance: 0.6,
      sourceChannel: "telegram",
      sourceConversationId: item.chatId,
      ...(item.sourceMessageIds[0] ? { sourceMessageId: item.sourceMessageIds[0] } : {}),
      trust: "trusted",
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
    };
  }

  async forget(scope: MemoryScope, id: string): Promise<boolean> {
    const chatId = scope.conversationId;
    if ((scope.scope ?? "personal") !== "group" || !chatId) return false;
    const item = this.service.getItem(id);
    if (!item || item.chatId !== chatId) return false;
    return this.service.deleteItem(id);
  }
}
