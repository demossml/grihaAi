import { loadConfig } from "@griha/config";
import type { Message, Room } from "@griha/secretary-core";
import type { SecretaryStore } from "@griha/secretary-data";

export interface RoomTelegramDispatchResult {
  processed: number;
  delivered: number;
  failed: number;
  retried: number;
}

function emptyResult(): RoomTelegramDispatchResult {
  return { processed: 0, delivered: 0, failed: 0, retried: 0 };
}

export function isRoomTelegramSyncEnabled(): boolean {
  return process.env.GRIHA_ROOM_TELEGRAM_SYNC === "1";
}

export function roomTelegramBridgeToken(): string | undefined {
  const token = process.env.GRIHA_ROOM_BRIDGE_TOKEN?.trim();
  return token || undefined;
}

function resolveTelegramBotToken(): string | undefined {
  const env = process.env.TELEGRAM_BOT_TOKEN ?? process.env.GRIHA_BOT_TOKEN;
  if (env?.trim()) return env.trim();
  return loadConfig()?.telegram?.botToken?.trim() || undefined;
}

/** Queue a PWA room message for Telegram delivery; idempotent by local message id. */
export function enqueueRoomTelegramMirror(store: SecretaryStore, room: Room, message: Message): boolean {
  if (!isRoomTelegramSyncEnabled()) return false;
  if (message.authorType === "telegram") return false;
  if (!message.content.trim()) return false;
  const binding = store.getRoomTelegramBinding(room.id, room.tenantId);
  if (!binding || (binding.mode !== "outbound" && binding.mode !== "both")) return false;
  const result = store.enqueueRoomTelegramOutbound({
    tenantId: room.tenantId,
    roomId: room.id,
    chatId: binding.chatId,
    messageId: message.id,
  });
  return result.created;
}

export async function dispatchRoomTelegramOutbox(input: {
  store: SecretaryStore;
  fetchImpl?: typeof fetch;
  now?: () => Date;
  limit?: number;
}): Promise<RoomTelegramDispatchResult> {
  const result = emptyResult();
  const token = resolveTelegramBotToken();
  if (!isRoomTelegramSyncEnabled() || !token) return result;
  const now = input.now ?? (() => new Date());
  const fetchImpl = input.fetchImpl ?? fetch;
  const base = (process.env.TELEGRAM_API_BASE ?? "https://api.telegram.org").replace(/\/+$/, "");
  const due = input.store.claimDueRoomTelegramDeliveries(now().toISOString(), input.limit ?? 20);
  const retryDelayMs = Math.max(0, Number(process.env.GRIHA_ROOM_TELEGRAM_RETRY_MS ?? 60_000) || 60_000);
  for (const delivery of due) {
    result.processed += 1;
    const text = delivery.messageContent?.trim() ?? "";
    if (!text) {
      input.store.finishRoomTelegramDelivery(delivery.id, "failed", { error: "message_missing" });
      result.failed += 1;
      continue;
    }
    let retryable = false;
    let error = "telegram_send_failed";
    try {
      const response = await fetchImpl(`${base}/bot${token}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: delivery.chatId,
          text,
          disable_web_page_preview: true,
        }),
        signal: AbortSignal.timeout(10_000),
      });
      if (response.ok) {
        input.store.finishRoomTelegramDelivery(delivery.id, "delivered");
        result.delivered += 1;
        input.store.appendAudit({
          tenantId: delivery.tenantId,
          action: "room.telegram.outbound",
          targetType: "room",
          targetId: delivery.roomId,
          meta: { deliveryId: delivery.id, chatId: delivery.chatId, messageId: delivery.messageId, status: "delivered" },
        });
        continue;
      }
      retryable = response.status === 429 || response.status >= 500;
      error = `telegram_http_${response.status}`;
    } catch (cause) {
      retryable = true;
      error = cause instanceof Error ? `telegram_network_error:${cause.message}` : "telegram_network_error";
    }
    if (retryable && delivery.attempts < 3) {
      input.store.finishRoomTelegramDelivery(delivery.id, "pending", {
        error,
        nextAttemptAt: new Date(now().getTime() + retryDelayMs).toISOString(),
      });
      result.retried += 1;
    } else {
      input.store.finishRoomTelegramDelivery(delivery.id, "failed", { error });
      result.failed += 1;
    }
    input.store.appendAudit({
      tenantId: delivery.tenantId,
      action: "room.telegram.outbound",
      targetType: "room",
      targetId: delivery.roomId,
      meta: { deliveryId: delivery.id, chatId: delivery.chatId, messageId: delivery.messageId, status: retryable && delivery.attempts < 3 ? "pending" : "failed", error },
    });
  }
  return result;
}
