import type { Domain } from "./index.js";

export interface ToolPack {
  id: string;
  domains: Domain[];
  /** Exact action names or "*" for every action in the domain. */
  actions: string[];
  tools: string[];
  maxTools?: number;
}

/**
 * Explicit tool packs for DecisionCore.
 *
 * Packs are channel-neutral: per-tool channel filtering still happens through
 * DEFAULT_TOOL_MANIFEST (telegram/pwa) and the caller's availableTools list.
 * This keeps the routing contract deterministic and prevents a pack from
 * promising a tool that a channel does not actually implement.
 */
export const BASE_AGENT_TOOLS: Record<"pwa" | "telegram" | "cli" | "cron", string[]> = {
  pwa: [
    "http_request",
    "web_fetch",
    "render_ui",
    "web_search",
    "memory_save",
    "memory_search",
    "task_create",
    "task_list",
    "reminder_create",
    "reminder_list",
    "reminder_cancel",
    "cron_create",
    "cron_list",
  ],
  telegram: [
    "http_request",
    "web_fetch",
    "web_search",
    "memory_save",
    "memory_search",
    "task_create",
    "task_list",
    "reminder_create",
    "reminder_list",
    "reminder_cancel",
    "cron_create",
    "cron_list",
  ],
  cli: [],
  cron: [],
};

export const TOOL_PACKS: readonly ToolPack[] = [
  { id: "evolution.investigate", domains: ["evolution"], actions: ["*"], tools: ["evolution_start_investigation", "evolution_get_investigation", "evolution_get_report", "evolution_list_errors", "evolution_logs_query", "evolution_logs_sql"] },
  { id: "tgcli.all", domains: ["tgcli"], actions: ["*"], tools: ["tgcli_status", "tgcli_auth_start", "tgcli_auth_code", "tgcli_auth_password", "tgcli_logout", "tgcli_chats", "tgcli_messages", "tgcli_search", "tgcli_send"] },
  { id: "finance.expense.record", domains: ["finance"], actions: ["expense.record"], tools: ["expense_add"] },
  { id: "finance.expense.summary", domains: ["finance"], actions: ["expense.summary"], tools: ["finance_summary", "expense_list"] },
  { id: "finance.invoice.create", domains: ["finance"], actions: ["invoice.create"], tools: ["invoice_add"] },
  { id: "finance.invoice.pay", domains: ["finance"], actions: ["invoice.pay"], tools: ["invoice_set_status", "invoice_list"] },
  { id: "knowledge.write", domains: ["knowledge"], actions: ["knowledge.write"], tools: ["knowledge_save", "knowledge_import"] },
  { id: "knowledge.read", domains: ["knowledge"], actions: ["knowledge.read"], tools: ["knowledge_list", "knowledge_search", "knowledge_read"] },
  { id: "knowledge.delete", domains: ["knowledge"], actions: ["knowledge.delete"], tools: ["knowledge_delete"] },
  { id: "host.all", domains: ["host"], actions: ["*"], tools: ["host_list_dir", "host_read_file", "host_search_files", "host_write_file", "host_exec", "host_install_package", "host_self_propose", "host_self_apply", "host_self_rollback", "host_operations_list"] },
  {
    id: "cli.install",
    domains: ["cli"],
    actions: ["cli.install.prepare", "cli.install"],
    tools: [
      "cli_install_prepare",
      "cli_install_apply",
      "cli_tools_list",
      "cli_tool_describe",
      "cli_tool_inspect",
      "cli_tool_register",
      "cli_tool_config",
    ],
  },
  {
    id: "cli.manage",
    domains: ["cli"],
    actions: ["cli.list", "cli.update", "cli.remove", "cli.config"],
    tools: [
      "cli_tools_list",
      "cli_tool_describe",
      "cli_tool_inspect",
      "cli_tool_register",
      "cli_tool_config",
      "cli_tool_update",
      "cli_tool_rollback",
      "cli_tool_remove",
      "cli_tool_enable",
      "cli_tool_disable",
      "cli_tool_call",
    ],
  },
  {
    id: "cli.invoke",
    domains: ["cli"],
    actions: ["cli.invoke"],
    tools: ["cli_tools_list", "cli_tool_describe", "cli_tool_call"],
  },
  { id: "workflow.all", domains: ["workflow"], actions: ["*"], tools: ["workflow_start", "workflow_status", "workflow_list", "workflow_cancel", "workflow_signal"] },
  { id: "memory.write", domains: ["memory"], actions: ["memory.write"], tools: ["memory_save"] },
  { id: "memory.read", domains: ["memory"], actions: ["memory.read"], tools: ["memory_search"] },
  { id: "memory.delete", domains: ["memory"], actions: ["memory.delete"], tools: ["memory_delete"] },
  { id: "reminder.schedule", domains: ["reminder"], actions: ["reminder.schedule"], tools: ["cron_create"] },
  { id: "reminder.create", domains: ["reminder"], actions: ["reminder.create"], tools: ["reminder_create"] },
  { id: "reminder.list", domains: ["reminder"], actions: ["reminder.list"], tools: ["reminder_list"] },
  { id: "reminder.cancel", domains: ["reminder"], actions: ["reminder.cancel"], tools: ["reminder_cancel"] },
  { id: "task.create", domains: ["task"], actions: ["task.create"], tools: ["task_create"] },
  { id: "task.list", domains: ["task"], actions: ["task.list"], tools: ["task_list"] },
  { id: "calendar.add", domains: ["calendar"], actions: ["calendar.add"], tools: ["event_add"] },
  { id: "calendar.list", domains: ["calendar"], actions: ["calendar.list"], tools: ["calendar_list"] },
  { id: "documents.report", domains: ["documents"], actions: ["*"], tools: ["generate_expense_report"] },
  { id: "documents.fill", domains: ["documents"], actions: ["documents.fill"], tools: ["document_fill"] },
  { id: "documents.problems", domains: ["documents"], actions: ["documents.problems"], tools: ["report_data_problems"] },
  { id: "crm.email", domains: ["crm"], actions: ["crm.email"], tools: ["email_summary"] },
  { id: "crm.upsert", domains: ["crm"], actions: ["crm.upsert"], tools: ["contact_upsert"] },
  { id: "crm.list", domains: ["crm"], actions: ["crm.list"], tools: ["contact_list"] },
  { id: "travel.add", domains: ["travel"], actions: ["travel.add"], tools: ["travel_item_add"] },
  { id: "travel.list", domains: ["travel"], actions: ["travel.list"], tools: ["travel_list"] },
  { id: "web.http", domains: ["web"], actions: ["http.request"], tools: ["http_request"] },
  { id: "web.search", domains: ["web"], actions: ["http.search"], tools: ["web_search"] },
  { id: "web.fetch", domains: ["web"], actions: ["http.fetch"], tools: ["web_fetch"] },
  { id: "documents.timesheet", domains: ["documents"], actions: ["documents.timesheet"], tools: ["coffee_timesheet_get", "coffee_timesheet_status", "coffee_timesheet_periods"] },
  { id: "group.summary", domains: ["group"], actions: ["*"], tools: ["group_catchup"] },
  { id: "admin.policy.read", domains: ["admin"], actions: ["policy.read"], tools: ["policy_get"] },
];

export function resolveToolPacks(domain: Domain, action: string): ToolPack[] {
  return TOOL_PACKS.filter((pack) => pack.domains.includes(domain) && (pack.actions.includes(action) || pack.actions.includes("*")));
}

export function packTools(packs: readonly ToolPack[]): string[] {
  const tools: string[] = [];
  for (const pack of packs) {
    for (const tool of pack.tools) {
      if (!tools.includes(tool)) tools.push(tool);
    }
  }
  return tools;
}
