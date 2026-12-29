/**
 * RM-01: URL SSE-потока комнаты. Клиент передаёт последний уже полученный seq,
 * чтобы сервер не проигрывал всю историю комнаты при каждом открытии.
 * `Last-Event-ID` браузер пришлёт только при автопереподключении того же EventSource.
 */
export function roomEventsUrl(apiBase: string, roomId: string, afterSeq: number | null | undefined): string {
  const base = `${apiBase}/rooms/${encodeURIComponent(roomId)}/events`;
  if (typeof afterSeq !== "number" || !Number.isFinite(afterSeq) || afterSeq <= 0) return base;
  return `${base}?afterSeq=${Math.floor(afterSeq)}`;
}
