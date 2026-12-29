/**
 * PWA-01: обработка deep link `?space=&room=` (boot).
 * Ошибка открытия комнаты/пространства не должна попадать в общий catch boot
 * (он задуман для сбоя /me и сбрасывает state.me → экран входа).
 */
export interface DeepRoomLinkDeps {
  spaceId: string | null;
  roomId: string;
  threadId: string | null;
  selectSpace: (spaceId: string) => Promise<void>;
  openRoom: (roomId: string) => Promise<void>;
  loadRoomThread: (rootId: string) => Promise<void>;
  describeError: (error: unknown) => string;
}

export type DeepRoomLinkResult = { ok: true } | { ok: false; message: string };

export async function followDeepRoomLink(deps: DeepRoomLinkDeps): Promise<DeepRoomLinkResult> {
  try {
    if (deps.spaceId) await deps.selectSpace(deps.spaceId);
    await deps.openRoom(deps.roomId);
  } catch (error) {
    return { ok: false, message: deps.describeError(error) };
  }
  if (deps.threadId) {
    try {
      await deps.loadRoomThread(deps.threadId);
    } catch {
      /* тред по ссылке необязателен */
    }
  }
  return { ok: true };
}
