import path from "node:path";

/**
 * R-37 / ADR-001: allowlist of foreign SQLite files the API may open.
 * Every entry documents why the file is read/written; anything else must go through HTTP.
 * `mode: "readonly"` is the default; "readwrite" entries are explicit temporary exceptions.
 */
export interface CrossDbAllowlistEntry {
  file: string;
  purpose: string;
  module: string;
  mode: "readonly" | "readwrite";
}

export const CROSS_DB_ALLOWLIST: readonly CrossDbAllowlistEntry[] = [
  { file: "orchestration.sqlite", purpose: "owner control panel: turn queue diagnostics from the Telegram agent", module: "control.ts", mode: "readonly" },
  { file: "approvals.sqlite", purpose: "owner control panel diagnostics (readonly) + mini-app approval decisions (temporary readwrite exception)", module: "control.ts, mini-app/provider.ts", mode: "readwrite" },
  { file: "moderation.sqlite", purpose: "mini-app moderation queue (temporary readwrite exception, ADR-001)", module: "mini-app/provider.ts", mode: "readwrite" },
  { file: "handoffs.sqlite", purpose: "mini-app handoffs (temporary readwrite exception, ADR-001)", module: "mini-app/provider.ts", mode: "readwrite" },
  { file: "providers.sqlite", purpose: "owner control panel: agent provider usage/quota ledger", module: "control.ts", mode: "readonly" },
  { file: "telegram.sqlite", purpose: "settings screen (readonly) + mini-app chat rules table (temporary readwrite exception, ADR-001)", module: "settings.ts, mini-app/provider.ts", mode: "readwrite" },
  { file: "rules.sqlite", purpose: "mini-app: legacy chat rules DB (agent legacy path, temporary readwrite exception)", module: "mini-app/provider.ts", mode: "readwrite" },
  { file: "group-memory.sqlite", purpose: "settings diagnostics + mini-app approval actions (temporary readwrite exception, ADR-001)", module: "settings.ts, mini-app/provider.ts", mode: "readwrite" },
  { file: "traces.sqlite", purpose: "observability: shared working-chat traces; API appends PWA turn traces and reads them with the Telegram agent's rows", module: "app/observability/trace-reader.ts, app/observability/trace-writer.ts", mode: "readwrite" },
];

export function crossDbEntry(filePath: string): CrossDbAllowlistEntry | undefined {
  const base = path.basename(filePath).toLowerCase();
  return CROSS_DB_ALLOWLIST.find((entry) => entry.file === base);
}

export function isCrossDbFileAllowed(filePath: string, mode: "readonly" | "readwrite" = "readonly"): boolean {
  const entry = crossDbEntry(filePath);
  if (!entry) return false;
  return mode === "readonly" ? true : entry.mode === "readwrite";
}

export function assertCrossDbFileAllowed(filePath: string, mode: "readonly" | "readwrite" = "readonly"): void {
  if (!isCrossDbFileAllowed(filePath, mode)) {
    throw new Error(`cross_db_forbidden: ${path.basename(filePath)} (${mode}) is not allowed by ADR-001`);
  }
}
