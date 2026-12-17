/**
 * Onboarding: pairing codes, chat_shared, and owner notifications for pending
 * groups discovered from inbound traffic.
 */
import type { TelegramChatRecord } from "@griha/shared-types";
import type {
  ChatRegistryService,
  PairingClaim,
  PairingResult,
  PairingTarget,
} from "./ChatRegistryService.js";

export interface ChatSharedInput {
  chatId: string;
  title?: string;
  username?: string;
  actorUserId: string;
  workspaceId?: string;
}

export interface OnboardingSend {
  (chatId: number, text: string, extra?: { parseHTML?: boolean }): Promise<unknown>;
}

export interface OnboardingDeps {
  registry: ChatRegistryService;
  sendMessage?: OnboardingSend;
  ownerUserId?: () => string | undefined;
}

export class OnboardingService {
  private readonly registry: ChatRegistryService;
  private readonly sendMessage?: OnboardingSend;
  private readonly ownerUserId?: () => string | undefined;

  constructor(deps: OnboardingDeps) {
    this.registry = deps.registry;
    this.sendMessage = deps.sendMessage;
    this.ownerUserId = deps.ownerUserId;
  }

  createPairingCode(target: PairingTarget): PairingResult {
    return this.registry.createPairingCode(target);
  }

  claimPairingCode(code: string): PairingClaim | null {
    return this.registry.consumePairingCode(code);
  }

  /**
   * User shared a group via Telegram chat picker (`chat_shared`) in DM.
   * Creates a pending chat record and optionally binds workspace from the
   * pairing code/request context.
   */
  handleChatShared(input: ChatSharedInput): TelegramChatRecord {
    const record = this.registry.markPending({
      chatId: input.chatId,
      chatTitle: input.title,
      chatType: "supergroup",
      addedByUserId: input.actorUserId,
      workspaceId: input.workspaceId,
      username: input.username,
    });
    this.registry.upsertMember({
      chatId: input.chatId,
      userId: input.actorUserId,
      role: "owner",
      status: "active",
      source: "chat_shared",
    });
    this.registry.recordEvent(input.chatId, "group.chat_shared", {
      actorUserId: input.actorUserId,
    });
    return record;
  }

  /** Notify owner (or adder) about a pending group; deduped via chat_events. */
  async notifyPending(record: TelegramChatRecord): Promise<boolean> {
    if (!this.sendMessage) return false;
    if (this.registry.hasEvent(record.chatId, "group.notified")) return false;
    const recipient = Number(this.ownerUserId?.() ?? record.addedByUserId);
    if (!Number.isFinite(recipient) || recipient <= 0) return false;
    const title = record.chatTitle ?? record.chatId;
    await this.sendMessage(
      recipient,
      `Бот добавлен в новую группу «${title}» (${record.chatId}).\n` +
        `Отправьте /setup, чтобы выбрать режим и привязать workspace.`,
    );
    this.registry.recordEvent(record.chatId, "group.notified", {});
    return true;
  }
}
