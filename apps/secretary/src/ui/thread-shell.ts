/** W10.1: каркас треда и ключ, при котором его нужно пересобирать целиком. */
export interface ThreadShellInput {
  screen: string;
  conversationId: string | null;
  activeRoomId: string | null;
  theme: string;
  roomPanel: string | null;
  imagePreviewId: string | null;
  pdfPreviewId: string | null;
  toastId: string | null;
  booting: boolean;
}

export function shellKey(input: ThreadShellInput): string {
  return [
    input.screen,
    input.conversationId ?? "-",
    input.activeRoomId ?? "-",
    input.theme,
    input.roomPanel ?? "-",
    input.imagePreviewId ?? "-",
    input.pdfPreviewId ?? "-",
    input.toastId ?? "-",
    input.booting ? "1" : "0",
  ].join("|");
}

/** Полная перерисовка каркаса нужна, пока он не смонтирован или сменился ключ. */
export function needsShellRender(current: string | null, next: string): boolean {
  return current !== next;
}
