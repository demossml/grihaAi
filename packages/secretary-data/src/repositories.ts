/**
 * R-42: repository interfaces over SecretaryStore (AUD-TECH-012, DECISIONS §7).
 *
 * The API depends on these interfaces, not on the concrete SQLite store. The
 * SQLite implementation below is a thin adapter; a PostgreSQL/pgvector or a
 * Redis-backed implementation can be injected later (R-43/R-44) without touching
 * route handlers. Method signatures mirror the existing store behaviour so the
 * contract tests stay meaningful.
 */
import type {
  AppApproval,
  AttachmentRecord,
  Conversation,
  ConversationMember,
  ConversationMemberRole,
  Message,
  NotificationRecord,
  Turn,
  TurnEvent,
  TurnEventType,
  TurnStatus,
  User,
} from "@griha/secretary-core";
import type { SecretaryStore } from "./store.js";

export interface MessageInput {
  conversationId: string;
  turnId?: string;
  role: Message["role"];
  kind?: Message["kind"];
  authorId?: string;
  content: string;
  addressedToAi?: boolean;
  replyToMessageId?: string;
  attachments?: Message["attachments"];
  idempotencyKey?: string;
}

export interface MessageRepository {
  append(input: MessageInput): Message;
  list(conversationId: string, opts?: { limit?: number; before?: string; rootOnly?: boolean }): Message[];
  get(id: string): Message | null;
  countThreadReplies(rootMessageId: string): number;
  listThreadReplies(rootMessageId: string, limit?: number): Message[];
}

export interface ConversationRepository {
  get(id: string): Conversation | null;
  create(input: {
    tenantId: string;
    userId: string;
    channel: Conversation["channel"];
    title?: string;
    kind?: "personal" | "group";
    roomKey?: string;
    roomIcon?: string;
    roomDescription?: string;
    announcementsOnly?: boolean;
    aiMode?: "always" | "mention_only" | "silent";
    visibility?: "private" | "shared";
    passiveContext?: boolean;
    proactiveReminders?: boolean;
    tokenBudgetDaily?: number;
    createdBy?: string;
  }): Conversation;
  list(tenantId: string, userId: string, limit?: number): Conversation[];
  addMember(input: { conversationId: string; tenantId: string; userId: string; role: ConversationMemberRole }): void;
  role(conversationId: string, userId: string): ConversationMemberRole | null;
  canAccess(conversationId: string, tenantId: string, userId: string): boolean;
  members(conversationId: string): ConversationMember[];
}

export interface TurnRepository {
  create(input: {
    conversationId: string;
    userId: string;
    tenantId: string;
    channel: Turn["channel"];
    idempotencyKey: string;
    sessionId?: string;
    mode?: Turn["mode"];
    modelConfigId?: string;
    operationMode?: Turn["operationMode"];
    planId?: string;
    agentProfileId?: string;
    threadRootId?: string;
  }): { turn: Turn; created: boolean };
  get(id: string): Turn | null;
  list(conversationId: string, limit?: number): Turn[];
  claim(workerId: string, leaseMs?: number): Turn | null;
  finish(turnId: string, status: TurnStatus, error?: string): void;
  appendEvent(turnId: string, type: TurnEventType, payload: Record<string, unknown>): TurnEvent;
  listEvents(turnId: string, afterSeq?: number): TurnEvent[];
}

export interface UsageRepository {
  record(input: Parameters<SecretaryStore["recordUsage"]>[0]): void;
  summary(tenantId: string, userId: string): ReturnType<SecretaryStore["getUsageSummary"]>;
  conversationToday(tenantId: string, conversationId: string): number;
}

export interface ApprovalRepository {
  create(input: Parameters<SecretaryStore["createApproval"]>[0]): AppApproval;
  get(id: string): AppApproval | null;
  list(tenantId: string, userId: string, status?: AppApproval["status"]): AppApproval[];
  decide(id: string, tenantId: string, userId: string, decision: "approve" | "reject", reason?: string, decidedBy?: string): AppApproval | null;
  expire(): number;
  consume(id: string, actionHash?: string): boolean;
}

export interface NotificationRepository {
  create(input: {
    tenantId: string;
    userId: string;
    kind: NotificationRecord["kind"];
    channels: NotificationRecord["channels"];
    payload: NotificationRecord["payload"];
    idempotencyKey: string;
  }): { notification: NotificationRecord; created: boolean };
  get(id: string): NotificationRecord | null;
  list(tenantId: string, userId: string, limit?: number): NotificationRecord[];
  claimDue(nowIso: string, limit?: number): NotificationRecord[];
  finish(id: string, status: NotificationRecord["status"], error?: string, nextAttemptAt?: string): void;
}

export interface AttachmentRepository {
  create(input: Omit<AttachmentRecord, "id" | "createdAt"> & { id?: string }): AttachmentRecord;
  get(id: string): AttachmentRecord | null;
  delete(id: string, tenantId: string, userId: string): boolean;
  canAccess(id: string, tenantId: string, userId: string): boolean;
}

export interface Repositories {
  conversations: ConversationRepository;
  messages: MessageRepository;
  turns: TurnRepository;
  usage: UsageRepository;
  approvals: ApprovalRepository;
  notifications: NotificationRepository;
  attachments: AttachmentRepository;
}

/** R-42: SQLite implementation of the repository interfaces (adapter over SecretaryStore). */
export function createSqliteRepositories(store: SecretaryStore): Repositories {
  return {
    conversations: {
      get: (id) => store.getConversation(id),
      create: (input) => store.createConversation(input),
      list: (tenantId, userId, limit) => store.listConversations(tenantId, userId, limit),
      addMember: (input) => store.addConversationMember(input),
      role: (conversationId, userId) => store.getConversationRole(conversationId, userId),
      canAccess: (conversationId, tenantId, userId) => store.canAccessConversation(conversationId, tenantId, userId),
      members: (conversationId) => store.listConversationMembers(conversationId),
    },
    messages: {
      append: (input) => store.appendMessage(input),
      list: (conversationId, opts) => store.listMessages(conversationId, opts),
      get: (id) => store.getMessage(id),
      countThreadReplies: (rootMessageId) => store.countThreadReplies(rootMessageId),
      listThreadReplies: (rootMessageId, limit) => store.listThreadReplies(rootMessageId, limit),
    },
    turns: {
      create: (input) => store.createTurn(input),
      get: (id) => store.getTurn(id),
      list: (conversationId, limit) => store.listTurns(conversationId, limit),
      claim: (workerId, leaseMs) => store.claimNextTurn(workerId, leaseMs),
      finish: (turnId, status, error) => store.finishTurn(turnId, status, error),
      appendEvent: (turnId, type, payload) => store.appendEvent(turnId, type, payload),
      listEvents: (turnId, afterSeq) => store.listEvents(turnId, afterSeq),
    },
    usage: {
      record: (input) => store.recordUsage(input),
      summary: (tenantId, userId) => store.getUsageSummary(tenantId, userId),
      conversationToday: (tenantId, conversationId) => store.getConversationUsageToday(tenantId, conversationId),
    },
    approvals: {
      create: (input) => store.createApproval(input),
      get: (id) => store.getApproval(id),
      list: (tenantId, userId, status) => store.listApprovals(tenantId, userId, status),
      decide: (id, tenantId, userId, decision, reason, decidedBy) => store.decideApproval(id, tenantId, userId, decision, reason, decidedBy),
      expire: () => store.expireApprovals(),
      consume: (id, actionHash) => store.consumeApproval(id, actionHash),
    },
    notifications: {
      create: (input) => store.createNotification(input),
      get: (id) => store.getNotification(id),
      list: (tenantId, userId, limit) => store.listNotifications(tenantId, userId, limit),
      claimDue: (nowIso, limit) => store.claimDueNotifications(nowIso, limit),
      finish: (id, status, error, nextAttemptAt) => store.finishNotification(id, status, error, nextAttemptAt),
    },
    attachments: {
      create: (input) => store.createAttachment(input),
      get: (id) => store.getAttachment(id),
      delete: (id, tenantId, userId) => store.deleteAttachment(id, tenantId, userId),
      canAccess: (id, tenantId, userId) => store.canAccessAttachment(id, tenantId, userId),
    },
  };
}

/** Per-repository partial overrides (e.g. replace only `usage.summary`). */
export type RepositoryOverrides = { [K in keyof Repositories]?: Partial<Repositories[K]> };

/** Merge partial overrides over the SQLite repositories (used for tests / future drivers). */
export function withRepositoryOverrides(base: Repositories, overrides?: RepositoryOverrides): Repositories {
  if (!overrides) return base;
  const merged = { ...base };
  for (const key of Object.keys(overrides) as Array<keyof Repositories>) {
    const override = overrides[key];
    if (override) merged[key] = { ...base[key], ...override } as never;
  }
  return merged;
}

export type { User };
