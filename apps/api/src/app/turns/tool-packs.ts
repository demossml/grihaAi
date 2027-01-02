/**
 * Stable tool packs for prompt caching.
 *
 * Tools advertised to the model are chosen once per conversation/domain and only
 * grow when a new domain is requested. advertised = selected ∪ tools пакетов,
 * разрешённые политикой; execution gate = advertised; пакеты не должны добавлять
 * write-инструменты, которых нет в selected. With GRIHA_STABLE_TOOL_PACKS=0 callers
 * fall back to JIT tools.
 */
export const TOOL_PACKS: Record<string, readonly string[]> = {
  core: [
    "task_list",
    "reminder_list",
    "memory_search",
    "calendar_list",
    "email_summary",
    "render_ui",
  ],
  // TLS-04: write-инструменты core не рекламируются, пока не выбраны в selected.
  core_write: ["task_create", "reminder_create", "memory_save"],
  calendar_tasks: ["task_update", "task_complete", "task_accept", "task_decline", "event_create", "event_update", "agenda_list", "reminder_update"],
  web: ["http_request", "web_fetch", "web_search"],
  coffee: ["coffee_sales_sellers", "coffee_timesheet_get", "coffee_timesheet_periods", "coffee_timesheet_status"],
  skills: ["skill_create", "skill_list", "skill_show", "skill_run", "skill_test", "skill_activate", "skill_rollback", "skill_delete", "skill_run_code", "skill_save_snippet", "skill_list_snippets"],
  tgcli: [
    "tgcli_status",
    "tgcli_auth_start",
    "tgcli_auth_code",
    "tgcli_auth_password",
    "tgcli_logout",
    "tgcli_chats",
    "tgcli_messages",
    "tgcli_search",
    "tgcli_send",
  ],
  knowledge: ["knowledge_import", "knowledge_save", "knowledge_list", "knowledge_search", "knowledge_read", "knowledge_delete"],
  finance: ["expense_add", "expense_list", "finance_summary", "invoice_add", "invoice_list", "invoice_set_status"],
  cron: ["cron_create", "cron_list", "reminder_cancel"],
};

const ALL_PACK_ORDER = ["core", "core_write", "web", "coffee", "skills", "tgcli", "knowledge", "finance", "cron", "calendar_tasks"] as const;

function packLimit(): number {
  const raw = Number(process.env.GRIHA_STABLE_TOOL_PACK_MAX ?? "24");
  return Number.isFinite(raw) && raw > 0 ? Math.max(8, Math.floor(raw)) : 24;
}

function packsForTools(tools: readonly string[]): string[] {
  const packs: string[] = [];
  for (const pack of ALL_PACK_ORDER) {
    if (TOOL_PACKS[pack]?.some((name) => tools.includes(name)) && !packs.includes(pack)) packs.push(pack);
  }
  return packs;
}

export interface StableToolPackInput {
  conversationId: string;
  tenantId: string;
  mode: "chat" | "agent";
  selectedToolNames: readonly string[];
  previous: { packs: string[]; tools: string[] } | null;
  allowedToolNames: ReadonlySet<string> | null;
  skillToolAllowlist: ReadonlySet<string> | null;
  profileAllowedTools?: ReadonlySet<string> | null;
  operationMode?: "plan" | "act";
  isToolAllowed?: (name: string) => boolean;
  domain?: string;
  extraPackIds?: readonly string[];
}

export interface StableToolPackResult {
  packs: string[];
  tools: string[];
  changed: boolean;
}

/**
 * Resolve the advertised stable tool list. Packs are monotonically unioned across
 * turns in the conversation, so changing volatile context does not change toolsHash.
 */
export function resolveStableToolPack(input: StableToolPackInput): StableToolPackResult {
  if (input.mode === "chat") {
    const changed = Boolean(input.previous && (input.previous.packs.length > 0 || input.previous.tools.length > 0));
    return { packs: [], tools: [], changed };
  }
  const selected = input.selectedToolNames;
  if (selected.length === 0) {
    const changed = Boolean(input.previous && (input.previous.packs.length > 0 || input.previous.tools.length > 0));
    return { packs: [], tools: [], changed };
  }
  const neededPacks = new Set<string>(["core"]);
  for (const pack of packsForTools(selected)) neededPacks.add(pack);
  if (input.domain && TOOL_PACKS[input.domain]) neededPacks.add(input.domain);
  for (const extra of input.extraPackIds ?? []) if (TOOL_PACKS[extra]) neededPacks.add(extra);

  const previousPacks = input.previous?.packs ?? [];
  const previousTools = input.previous?.tools ?? [];
  const packs = ALL_PACK_ORDER.filter((pack) => neededPacks.has(pack) || previousPacks.includes(pack));
  const order: string[] = [];
  const add = (name: string): void => {
    if (order.includes(name)) return;
    if (input.allowedToolNames && !input.allowedToolNames.has(name)) return;
    if (input.skillToolAllowlist && !input.skillToolAllowlist.has(name)) return;
    if (input.profileAllowedTools && !input.profileAllowedTools.has(name)) return;
    if (input.isToolAllowed && !input.isToolAllowed(name)) return;
    order.push(name);
  };
  // Keep the already-advertised tools first in their original order so adding a
  // pack never shifts the cached tool-schema prefix; new tools append at the end.
  for (const name of previousTools) add(name);
  for (const pack of packs) for (const name of TOOL_PACKS[pack] ?? []) add(name);
  // Owner/domain tools not covered by named packs (cli, evolution, host, workflow) stay stable once selected.
  for (const name of selected) add(name);

  const limit = packLimit();
  const tools = order.slice(0, limit);
  // A large accumulated pack must never hide the tools selected for the current turn:
  // the model cannot call a tool whose schema was truncated from the request.
  const selectedAvailable = selected.filter((name) => order.includes(name));
  for (const name of selectedAvailable) {
    if (tools.includes(name)) continue;
    let replaceIndex = tools.length - 1;
    while (replaceIndex >= 0 && selectedAvailable.includes(tools[replaceIndex]!)) replaceIndex--;
    if (replaceIndex >= 0) tools[replaceIndex] = name;
    else tools.push(name);
  }
  const changed =
    packs.length !== previousPacks.length ||
    packs.some((pack, index) => previousPacks[index] !== pack) ||
    tools.length !== previousTools.length ||
    tools.some((tool, index) => previousTools[index] !== tool);
  return { packs, tools, changed };
}
