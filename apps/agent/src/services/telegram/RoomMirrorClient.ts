/**
 * Best-effort mirror of a Telegram group message into the bound Griha room.
 * Disabled unless the room bridge is configured; failures never affect the bot.
 */
export interface TelegramRoomMirrorInput {
  chatId: string;
  messageId?: string;
  userId: string;
  text: string;
  displayName?: string;
}

export async function mirrorTelegramMessageToRoom(
  input: TelegramRoomMirrorInput,
  options: { fetchImpl?: typeof fetch; apiUrl?: string; token?: string } = {},
): Promise<boolean> {
  if (process.env.GRIHA_ROOM_TELEGRAM_SYNC !== "1") return false;
  const token = options.token ?? process.env.GRIHA_ROOM_BRIDGE_TOKEN?.trim();
  const apiUrl = (options.apiUrl ?? process.env.GRIHA_API_URL ?? "").trim().replace(/\/+$/, "");
  if (!token || !apiUrl || !input.messageId || !input.text.trim()) return false;
  const fetchImpl = options.fetchImpl ?? fetch;
  try {
    const response = await fetchImpl(`${apiUrl}/api/app/rooms/bridge/inbound`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        chatId: input.chatId,
        telegramMessageId: input.messageId,
        text: input.text.trim(),
        ...(input.displayName ? { authorName: input.displayName } : {}),
      }),
      signal: AbortSignal.timeout(5_000),
    });
    return response.ok;
  } catch {
    return false;
  }
}
