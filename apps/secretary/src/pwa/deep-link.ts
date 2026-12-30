/** PWA-03: deep link parameters from a push notification (`?space=&room=&message=&thread=&tab=`). */
export interface DeepLink {
  space: string | null;
  room: string | null;
  thread: string | null;
  tab: string | null;
  message: string | null;
  conversation: string | null;
}

export function parseDeepLink(search: string): DeepLink {
  const p = new URLSearchParams(search);
  return {
    space: p.get("space"),
    room: p.get("room"),
    thread: p.get("thread"),
    tab: p.get("tab"),
    message: p.get("message"),
    conversation: p.get("conversation"),
  };
}
