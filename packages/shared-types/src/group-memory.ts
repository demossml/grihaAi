/**
 * Group memory Stage 4: decision ledger, open questions, follow-ups.
 * Shared contracts keep tool output stable across Telegram/API consumers.
 */

export type TelegramMemoryMode = "off" | "decisions_only" | "full";

export type TelegramMemoryItemKind = "decision" | "question" | "follow_up" | "note";

export type TelegramMemoryItemStatus =
  | "confirmed"
  | "candidate"
  | "open"
  | "answered"
  | "done"
  | "cancelled"
  | "superseded";

export interface TelegramMemorySettings {
  chatId: string;
  mode: TelegramMemoryMode;
  updatedAt: string;
}

export interface TelegramMemoryItem {
  id: string;
  chatId: string;
  threadId?: string;
  kind: TelegramMemoryItemKind;
  text: string;
  status: TelegramMemoryItemStatus;
  owner?: string;
  dueAt?: string;
  confidence: number;
  sourceMessageIds: string[];
  createdAt: string;
  updatedAt: string;
}

export interface TelegramGroupCatchUp {
  chatId: string;
  decisions: TelegramMemoryItem[];
  openQuestions: TelegramMemoryItem[];
  followUps: TelegramMemoryItem[];
  generatedAt: string;
}
