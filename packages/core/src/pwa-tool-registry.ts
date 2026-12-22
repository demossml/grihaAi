import {
  ToolRegistry,
  type ToolDefinitionLike,
  type ToolMeta,
} from "./tool-registry.js";

export const PWA_TOOL_META: Record<string, ToolMeta> = {
  task_create: { risk: "medium", write: true },
  reminder_create: { risk: "medium", write: true },
  memory_save: { risk: "medium", write: true },
  task_list: { risk: "low", write: false },
  memory_search: { risk: "low", write: false },
  calendar_list: { risk: "low", write: false },
  email_summary: { risk: "low", write: false },
  http_request: { risk: "low", write: false },
  coffee_sales_sellers: { risk: "low", write: false },
  expense_add: { risk: "medium", write: true },
  expense_list: { risk: "low", write: false },
  finance_summary: { risk: "low", write: false },
  invoice_add: { risk: "medium", write: true },
  invoice_list: { risk: "low", write: false },
  invoice_set_status: { risk: "high", write: true },
  cron_create: { risk: "medium", write: true },
  cron_list: { risk: "low", write: false },
  reminder_list: { risk: "low", write: false },
  reminder_cancel: { risk: "medium", write: true },
  evolution_start_investigation: { risk: "medium", write: true },
  evolution_get_investigation: { risk: "low", write: false },
  evolution_get_report: { risk: "low", write: false },
  evolution_list_errors: { risk: "low", write: false },
  evolution_logs_query: { risk: "low", write: false },
  evolution_logs_sql: { risk: "low", write: false },
};

export function createPwaToolRegistry(definitions: readonly ToolDefinitionLike[]): ToolRegistry {
  const registry = new ToolRegistry();
  for (const definition of definitions) {
    const name = definition.function.name;
    registry.registerDefinition(
      definition,
      PWA_TOOL_META[name] ?? { risk: "low", write: false },
      name === "http_request"
        ? (args) => {
            const method = typeof args.method === "string" ? args.method.toUpperCase() : "GET";
            const write = method !== "GET" && method !== "HEAD";
            return { risk: write ? "high" : "low", write };
          }
        : name === "invoice_set_status"
          ? (args) => {
              const status = typeof args.status === "string" ? args.status : "";
              return { risk: status === "paid" || status === "cancelled" ? "high" : "medium", write: true };
            }
          : undefined,
    );
  }
  return registry;
}
