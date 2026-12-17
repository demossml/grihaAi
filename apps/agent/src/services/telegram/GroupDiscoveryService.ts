/**
 * Group discovery lifecycle: unknown groups, membership changes, chat_id
 * migration, and first-message recovery when my_chat_member was missed.
 */
import type { TelegramChatCapabilities, TelegramChatRecord } from "@griha/shared-types";
import { emit } from "@griha/observability";
import type { ChatRegistryService } from "./ChatRegistryService.js";
import type { TelegramCapabilitiesService } from "./TelegramCapabilitiesService.js";

export interface DiscoveredEvent {
  chatId: string;
  chatType?: string;
  chatTitle?: string;
  username?: string;
  actorUserId?: string;
  updateId?: string;
}

export interface MyChatMemberInput {
  oldStatus: string;
  newStatus: string;
  chat: { id: number; type?: string; title?: string };
  from: { id: number };
}

export interface ServiceMessageInput {
  chatId: string;
  updateId?: string;
  migrateToChatId?: string;
  newChatMembers?: Array<{ id: number }>;
  leftChatMemberId?: string;
}

export type MigrationCallback = (fromChatId: string, toChatId: string) => Promise<void> | void;

export interface GroupDiscoveryDeps {
  registry: ChatRegistryService;
  capabilities?: TelegramCapabilitiesService;
  /** Notify owner/adder about a new pending group; called at most once per chat. */
  notifyNewGroup?: (record: TelegramChatRecord) => Promise<void> | void;
  /** Extra stores that must be updated on chat_id migration (documents, reminders...). */
  migrations?: MigrationCallback[];
}

export interface DiscoveryResult {
  record: TelegramChatRecord;
  created: boolean;
  action: "discovered" | "seen" | "pending" | "archived" | "migrated" | "capabilities";
}

function chatTypeOf(type: string | undefined): string {
  if (type === "group" || type === "supergroup" || type === "channel" || type === "private") {
    return type;
  }
  return "group";
}

function isAddedStatus(oldStatus: string, newStatus: string): boolean {
  return (
    (oldStatus === "left" || oldStatus === "kicked") &&
    (newStatus === "member" || newStatus === "administrator")
  );
}

function isRemovedStatus(newStatus: string): boolean {
  return newStatus === "left" || newStatus === "kicked";
}

export class GroupDiscoveryService {
  private readonly registry: ChatRegistryService;
  private readonly capabilities?: TelegramCapabilitiesService;
  private readonly notifyNewGroup?: (record: TelegramChatRecord) => Promise<void> | void;
  private readonly migrations: MigrationCallback[];
  private readonly capabilityAttemptAt = new Map<string, number>();
  private static readonly CAPABILITY_RETRY_MS = 60_000;

  constructor(deps: GroupDiscoveryDeps) {
    this.registry = deps.registry;
    this.capabilities = deps.capabilities;
    this.notifyNewGroup = deps.notifyNewGroup;
    this.migrations = deps.migrations ?? [];
  }

  /**
   * Called for every inbound message (before gate). First message from an
   * unknown group creates a pending record even if my_chat_member was lost.
   */
  async observeInbound(input: DiscoveredEvent): Promise<DiscoveryResult> {
    const result = this.registry.ensureFromInbound({
      chatId: input.chatId,
      chatTitle: input.chatTitle,
      chatType: chatTypeOf(input.chatType),
      addedByUserId: input.actorUserId,
      username: input.username,
    });
    this.registry.touchLastSeen(input.chatId);
    if (input.actorUserId) {
      this.registry.touchMember(input.chatId, input.actorUserId, "inbound");
    }
    if (result.created) {
      this.registry.recordEvent(input.chatId, "group.inbound_discovered", {
        chatType: input.chatType,
      }, input.updateId, input.actorUserId);
      await this.refreshCapabilitiesSafe(input.chatId);
      await this.notifyOnce(result.record);
    } else if (!result.record.capabilities) {
      await this.refreshCapabilitiesSafe(input.chatId);
    }
    return {
      record: result.record,
      created: result.created,
      action: result.created ? "discovered" : "seen",
    };
  }

  /** my_chat_member / membership lifecycle. */
  async handleMyChatMember(input: MyChatMemberInput): Promise<DiscoveryResult | null> {
    if (input.chat.type === "private") return null;
    const chatId = String(input.chat.id);
    const actorId = String(input.from.id);
    if (isRemovedStatus(input.newStatus)) {
      this.registry.markArchived(chatId);
      this.registry.recordEvent(chatId, "group.removed", {
        status: input.newStatus,
      }, undefined, actorId);
      const record = this.registry.get(chatId);
      return record ? { record, created: false, action: "archived" } : null;
    }

    if (!isAddedStatus(input.oldStatus, input.newStatus) && input.newStatus !== "administrator") {
      return null;
    }

    const existed = this.registry.get(chatId);
    const record = this.registry.markPending({
      chatId,
      chatTitle: input.chat.title,
      chatType: chatTypeOf(input.chat.type),
      addedByUserId: actorId,
    });
    this.registry.upsertMember({
      chatId,
      userId: actorId,
      role: "owner",
      status: "active",
      source: "my_chat_member",
    });
    await this.refreshCapabilitiesSafe(chatId, true);

    if (isAddedStatus(input.oldStatus, input.newStatus)) {
      this.registry.recordEvent(chatId, "group.added", {
        oldStatus: input.oldStatus,
        newStatus: input.newStatus,
      }, undefined, actorId);
      if (!existed) await this.notifyOnce(record);
      return { record, created: !existed, action: "pending" };
    }

    this.registry.recordEvent(chatId, "group.promoted", {
      oldStatus: input.oldStatus,
      newStatus: input.newStatus,
    }, undefined, actorId);
    return { record, created: !existed, action: "capabilities" };
  }

  async handleServiceMessage(input: ServiceMessageInput): Promise<DiscoveryResult | null> {
    if (input.migrateToChatId) {
      return this.migrateChat(input.chatId, input.migrateToChatId, input.updateId);
    }
    if (input.newChatMembers?.length) {
      for (const member of input.newChatMembers) {
        if (member.id <= 0) continue; // ignore bots/channels
        this.registry.upsertMember({
          chatId: input.chatId,
          userId: String(member.id),
          role: "member",
          status: "active",
          source: "new_chat_members",
        });
      }
      this.registry.recordEvent(input.chatId, "group.members_added", {
        count: input.newChatMembers.length,
      }, input.updateId);
    }
    if (input.leftChatMemberId) {
      this.registry.upsertMember({
        chatId: input.chatId,
        userId: input.leftChatMemberId,
        role: "member",
        status: "left",
        source: "left_chat_member",
      });
    }
    return null;
  }

  /**
   * Idempotent chat_id migration. External callbacks run before the registry
   * marks the migration complete, so a failed callback is retried on redelivery.
   */
  async migrateChat(fromChatId: string, toChatId: string, updateId?: string): Promise<DiscoveryResult | null> {
    if (this.registry.hasMigration(fromChatId, toChatId)) {
      const existing = this.registry.get(toChatId);
      return existing ? { record: existing, created: false, action: "migrated" } : null;
    }
    const callbackResults: Array<{ index: number; ok: boolean; error?: string }> = [];
    for (let i = 0; i < this.migrations.length; i++) {
      try {
        await this.migrations[i](fromChatId, toChatId);
        callbackResults.push({ index: i, ok: true });
      } catch (err: unknown) {
        callbackResults.push({
          index: i,
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
        // Abort before marking done so redelivery retries idempotent callbacks.
        throw new Error(
          `chat migration callback ${i} failed (${fromChatId}->${toChatId}): ` +
            (err instanceof Error ? err.message : String(err)),
        );
      }
    }
    this.registry.recordMigration(fromChatId, toChatId, {
      updateId,
      callbacks: callbackResults,
    });
    const record = this.registry.get(toChatId) ?? this.registry.markPending({
      chatId: toChatId,
      chatType: "supergroup",
      addedByUserId: "",
    });
    await this.refreshCapabilitiesSafe(toChatId, true);
    return { record, created: false, action: "migrated" };
  }

  /** Refresh capabilities and persist on the chat record. */
  async refreshCapabilities(chatId: string, force = false): Promise<TelegramChatCapabilities | undefined> {
    if (!this.capabilities) return undefined;
    const caps = force
      ? await this.capabilities.refreshSafe(chatId)
      : await this.capabilities.getCapabilities(chatId).catch(() => undefined);
    if (caps) this.registry.setCapabilities(chatId, caps);
    return caps;
  }

  private async refreshCapabilitiesSafe(chatId: string, force = false): Promise<void> {
    if (!this.capabilities) return;
    const now = Date.now();
    if (!force) {
      const last = this.capabilityAttemptAt.get(chatId) ?? 0;
      if (now - last < GroupDiscoveryService.CAPABILITY_RETRY_MS) return;
    }
    this.capabilityAttemptAt.set(chatId, now);
    try {
      const caps = force ? await this.capabilities.refresh(chatId) : await this.capabilities.getCapabilities(chatId);
      this.registry.setCapabilities(chatId, caps);
    } catch (err: unknown) {
      emit({
        component: "telegram.group",
        event: "telegram.capability.error",
        chatId,
        ok: false,
        data: { error: err instanceof Error ? err.message : String(err) },
      });
    }
  }

  private async notifyOnce(record: TelegramChatRecord): Promise<void> {
    if (!this.notifyNewGroup) return;
    if (this.registry.hasEvent(record.chatId, "group.notified")) return;
    try {
      await this.notifyNewGroup(record);
      this.registry.recordEvent(record.chatId, "group.notified", {});
    } catch (err: unknown) {
      console.warn(
        `[telegram-discovery] notify failed chat=${record.chatId}: ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  }
}
