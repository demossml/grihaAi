/**
 * Live runtime for Telegram Business, Guest, Communities and Managed bots.
 * Services in TelegramModesService remain storage/contracts; this module wires
 * real agent replies and the managed-bot controller pool.
 */
import type {
  BusinessModeService,
  CommunitiesService,
  GuestModeService,
  ManagedBotService,
} from "./TelegramModesService.js";
import type { GroupMemoryService } from "../memory/GroupMemoryService.js";

export interface BusinessMessageInput {
  businessConnectionId: string;
  chatId: string;
  userId: string;
  messageId?: string;
  text?: string;
}

export interface BusinessResponderDeps {
  business: BusinessModeService;
  runAgent: (input: BusinessMessageInput) => Promise<string>;
  send: (chatId: number, businessConnectionId: string, text: string) => Promise<void>;
  isAllowed?: (userId: string) => boolean;
}

export interface BusinessResponderResult {
  replied: boolean;
  reason?: string;
}

export class BusinessResponder {
  constructor(private readonly deps: BusinessResponderDeps) {}

  async handle(input: BusinessMessageInput): Promise<BusinessResponderResult> {
    if (this.deps.isAllowed && !this.deps.isAllowed(input.userId)) {
      return { replied: false, reason: "acl_denied" };
    }
    this.deps.business.observeMessage(input.businessConnectionId);
    const check = this.deps.business.canReply(input.businessConnectionId);
    if (!check.allowed) return { replied: false, reason: check.reason ?? "cannot_reply" };
    if (!input.text || input.text.trim().length === 0) {
      return { replied: false, reason: "empty_message" };
    }
    const reply = (await this.deps.runAgent(input)).trim();
    if (reply.length === 0) return { replied: false, reason: "empty_reply" };
    await this.deps.send(Number(input.chatId), input.businessConnectionId, reply);
    return { replied: true };
  }
}

export interface GuestResponderDeps {
  guest: GuestModeService;
  runAgent: (input: { userId: string; chatId: string; text: string }) => Promise<string>;
}

export class GuestResponder {
  constructor(private readonly deps: GuestResponderDeps) {}

  async handle(input: {
    userId: string;
    chatId: string;
    text: string;
    reply: (text: string) => Promise<unknown>;
  }): Promise<{ replied: boolean; reason?: string }> {
    const result = await this.deps.guest.handleMessage(
      { userId: input.userId, chatId: input.chatId, text: input.text },
      async (message) => this.deps.runAgent(message),
    );
    if (!result.allowed) return { replied: false, reason: result.reason ?? "rate_limited" };
    if (!result.reply) return { replied: false, reason: "empty_reply" };
    await input.reply(result.reply);
    return { replied: true };
  }
}

export interface CommunityDigest {
  communityId: string;
  chatIds: string[];
  text: string;
}

export function buildCommunityDigest(
  communities: CommunitiesService,
  memory: GroupMemoryService,
  chatId: string,
  limit = 10,
): CommunityDigest | undefined {
  const communityId = communities.findCommunityForChat(chatId);
  if (!communityId) return undefined;
  const chats = communities.listChats(communityId);
  const sections: string[] = [];
  for (const chat of chats) {
    const items = memory.list(chat.chatId, { limit });
    if (items.length === 0) continue;
    const title = chat.title ?? chat.chatId;
    const lines = items.map((item) => `- ${item.text}`);
    sections.push(`Чат ${title}:\n${lines.join("\n")}`);
  }
  return {
    communityId,
    chatIds: chats.map((chat) => chat.chatId),
    text:
      sections.length > 0
        ? `Дайджест сообщества ${communityId}:\n${sections.join("\n\n")}`
        : `В сообществе ${communityId} пока нет сохранённых решений.`,
  };
}

export interface ManagedBotControllerHandle {
  start(): Promise<unknown> | unknown;
  stop(): Promise<unknown> | unknown;
  isRunning(): boolean;
}

export interface ManagedBotPoolDeps {
  managed: ManagedBotService;
  createController: (tenantId: string, token: string) => ManagedBotControllerHandle;
  logger?: (message: string) => void;
}

export class ManagedBotPool {
  private readonly controllers = new Map<string, ManagedBotControllerHandle>();

  constructor(private readonly deps: ManagedBotPoolDeps) {}

  async start(): Promise<void> {
    for (const tenant of this.deps.managed.listEnabled()) {
      await this.startTenant(tenant.tenantId);
    }
  }

  async startTenant(tenantId: string): Promise<boolean> {
    if (this.controllers.has(tenantId)) return true;
    const token = this.deps.managed.getToken(tenantId);
    if (!token) {
      this.deps.logger?.(`[managed-bot] tenant ${tenantId}: encrypted token unavailable`);
      return false;
    }
    try {
      const handle = this.deps.createController(tenantId, token);
      await handle.start();
      this.controllers.set(tenantId, handle);
      return true;
    } catch (err: unknown) {
      this.deps.logger?.(
        `[managed-bot] tenant ${tenantId} start failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return false;
    }
  }

  async stopTenant(tenantId: string): Promise<boolean> {
    const handle = this.controllers.get(tenantId);
    if (!handle) return false;
    this.controllers.delete(tenantId);
    try {
      await handle.stop();
    } finally {
      // removed from map even if stop throws
    }
    return true;
  }

  async reloadTenant(tenantId: string): Promise<boolean> {
    await this.stopTenant(tenantId);
    const tenant = this.deps.managed.get(tenantId);
    if (!tenant?.enabled) return false;
    return this.startTenant(tenantId);
  }

  async stop(): Promise<void> {
    for (const tenantId of [...this.controllers.keys()]) {
      await this.stopTenant(tenantId);
    }
  }

  runningTenants(): string[] {
    return [...this.controllers.keys()];
  }
}
