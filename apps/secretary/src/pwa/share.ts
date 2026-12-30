export interface OutboundSharePayload {
  title?: string;
  text?: string;
  url?: string;
}

export type ShareOutcome = "shared" | "copied" | "cancelled" | "failed";

export interface ShareDeps {
  share?: (data: ShareData) => Promise<void>;
  writeText?: (text: string) => Promise<void>;
}

function clean(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

export function sharePayloadToData(payload: OutboundSharePayload): ShareData {
  const title = clean(payload.title);
  const text = clean(payload.text);
  const url = clean(payload.url);
  return {
    ...(title ? { title } : {}),
    ...(text ? { text } : {}),
    ...(url ? { url } : {}),
  };
}

export function sharePayloadToText(payload: OutboundSharePayload): string {
  return [clean(payload.title), clean(payload.text), clean(payload.url)].filter(Boolean).join("\n\n");
}

/** Uses the OS Web Share sheet when available, otherwise copies the payload to the clipboard. */
export async function shareOutbound(payload: OutboundSharePayload, deps: ShareDeps = {}): Promise<ShareOutcome> {
  const data = sharePayloadToData(payload);
  const nav = typeof navigator !== "undefined" ? (navigator as Navigator & { share?: (data: ShareData) => Promise<void> }) : undefined;
  const share = deps.share ?? (nav && typeof nav.share === "function" ? nav.share.bind(nav) : undefined);
  if (share && Object.keys(data).length > 0) {
    try {
      await share(data);
      return "shared";
    } catch (error) {
      if ((error as { name?: string } | null)?.name === "AbortError") return "cancelled";
      // Fall through to clipboard copy on any other share failure.
    }
  }
  const text = sharePayloadToText(payload);
  if (!text) return "failed";
  const writeText = deps.writeText ?? (typeof navigator !== "undefined" && navigator.clipboard ? navigator.clipboard.writeText.bind(navigator.clipboard) : undefined);
  if (!writeText) return "failed";
  try {
    await writeText(text);
    return "copied";
  } catch {
    return "failed";
  }
}
