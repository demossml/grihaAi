export interface SharedTargetPayload {
  title?: string;
  text?: string;
  url?: string;
}

export function parseShareTarget(search: string): SharedTargetPayload | null {
  const params = new URLSearchParams(search);
  const title = params.get("title")?.trim() ?? "";
  const text = params.get("text")?.trim() ?? "";
  const url = params.get("url")?.trim() ?? "";
  if (!title && !text && !url) return null;
  return {
    ...(title ? { title } : {}),
    ...(text ? { text } : {}),
    ...(url ? { url } : {}),
  };
}

export function sharePayloadToText(payload: SharedTargetPayload): string {
  return [payload.title, payload.text, payload.url].filter(Boolean).join("\n").trim();
}

export function shortcutFromSearch(search: string): string | null {
  const shortcut = new URLSearchParams(search).get("shortcut")?.trim();
  return shortcut || null;
}
