import { BASE_AGENT_TOOLS, packTools, resolveToolPacks } from "./tool-packs.js";

export type Domain =
  | "chat"
  | "finance"
  | "memory"
  | "reminder"
  | "task"
  | "calendar"
  | "documents"
  | "crm"
  | "travel"
  | "web"
  | "admin"
  | "group"
 | "evolution"
  | "tgcli"
  | "knowledge"
  | "host"
  | "cli"
  | "workflow"
  | "automation"
  | "progress"
  | "rooms";

export type MemoryScope =
  | "session"
  | "profile"
  | "dialogue"
  | "personal"
  | "group"
  | "workspace"
  | "domain";

export type MemoryStrategy = "structured" | "lexical" | "hybrid";
export type DecisionChannel = "telegram" | "pwa" | "cli" | "cron";

export interface SkillDescriptor {
  id: string;
  description?: string;
  triggers?: string[];
  domains?: Domain[];
  risk?: "low" | "medium" | "high";
}

export interface ToolManifestEntry {
  name: string;
  domain: Domain;
  toolset: string;
  risk: "low" | "medium" | "high";
  scopes: string[];
  requiresApproval: boolean;
  ownerScope: "personal" | "chat" | "workspace" | "system";
  channels: Array<"telegram" | "pwa">;
  aliases?: string[];
  deprecated?: string;
  featureFlag?: string;
}

export interface DecisionInput {
  tenantId: string;
  userId: string;
  chatId?: string;
  threadId?: string;
  channel: DecisionChannel;
  sessionId: string;
  mode: "chat" | "agent" | "auto";
  text: string;
  attachments?: Array<{ kind: "image" | "pdf" | "file" | "audio"; mime?: string; name?: string }>;
  capabilities?: string[];
  role?: "owner" | "admin" | "employee" | "member" | "viewer";
  workspaceId?: string;
  skillAllowList?: string[];
  disabledSkills?: string[];
  skills?: SkillDescriptor[];
  availableTools?: string[];
  isGroupChat?: boolean;
  timezone?: string;
  historyCount?: number;
  historySummary?: string;
  featureFlags?: Record<string, boolean>;
  now?: string;
  /** Installed CLI tools for this owner, injected per turn from the dynamic registry. */
  dynamicTools?: Array<ToolManifestEntry & { keywords?: string[] }>;
}

export interface MemoryReadRequest {
  scope: MemoryScope;
  query?: string;
  limit: number;
  strategy: MemoryStrategy;
  required: boolean;
}

export interface MemoryWriteRequest {
  scope: "personal" | "group" | "profile" | "domain";
  kind?: string;
  store?: string;
  requiresApproval: boolean;
  dedupeKey?: string;
}

export interface DecisionTrace {
  planId: string;
  routerVersion: string;
  channel: DecisionChannel;
  domain: Domain;
  domainScores: Partial<Record<Domain, number>>;
  skillId?: string;
  skillReason?: string;
  allowedTools: string[];
  rejectedTools: string[];
  toolPacks: string[];
  baseTools?: string[];
  toolSelectionMode?: "base_plus_domain" | "chat_none";
  memoryRead: MemoryReadRequest[];
  memoryWrite: MemoryWriteRequest[];
  approvalRequired: boolean;
  approvalReason: string;
  reasons: string[];
}

export interface DecisionPlan {
  planId: string;
  routerVersion: string;
  intent: {
    domain: Domain;
    action: string;
    confidence: number;
    reasons: string[];
  };
  mode: "chat" | "agent";
  skill: { id: string; reason: string } | null;
  allowedTools: string[];
  toolset: string[];
  toolPacks: string[];
  memoryPlan: {
    read: MemoryReadRequest[];
    write: MemoryWriteRequest[];
    budget: { recent: number; summary: number; memory: number; structured: number };
  };
  approval: {
    required: boolean;
    action?: string;
    reason: string;
  };
  output: {
    format: "text" | "short_text" | "file";
    maxOutputTokens: number;
  };
  trace: DecisionTrace;
}

export const DECISION_ROUTER_VERSION = "dc-1";

export const FORBIDDEN_MODEL_TOOLS: ReadonlySet<string> = new Set([
  "approval_grant",
  "approval_deny",
  "approval_consume",
  "approval_cancel",
  "policy_set",
  "expense_policy_set",
  "budget_set",
  "tool_authorize",
  "tool_registry_list",
]);

export const DEFAULT_SKILLS: SkillDescriptor[] = [
  {
    id: "expenses",
    description: "Запись и сводка расходов, бюджет и чеки",
    triggers: ["расход", "потрат", "бюджет", "чек", "квитанц", "invoice", "счет", "счёт"],
    domains: ["finance", "documents"],
  },
  {
    id: "expense-invoice-tracking",
    description: "Счета, оплата и сверка расходов",
    triggers: ["счет", "счёт", "invoice", "оплат", "заплат", "сверк"],
    domains: ["finance"],
  },
  {
    id: "commitment-tracking",
    description: "Задачи, обязательства и напоминания",
    triggers: ["напомн", "задач", "обязательств", "срок", "дедлайн"],
    domains: ["reminder", "task"],
  },
  {
    id: "calendar-scheduling",
    description: "Календарь и встречи",
    triggers: ["календар", "встреч", "событ", "мероприят", "запланир"],
    domains: ["calendar"],
  },
  {
    id: "document-intake-ocr",
    description: "Документы, чеки и вложения",
    triggers: ["документ", "pdf", "excel", "xlsx", "word", "docx", "файл", "скан", "фото", "табел"],
    domains: ["documents"],
  },
  {
    id: "client-notes-crm",
    description: "Контакты и клиенты",
    triggers: ["контакт", "клиент", "перезвон", "сделк", "воронк"],
    domains: ["crm"],
  },
  {
    id: "travel-coordination",
    description: "Поездки, рейсы, отели",
    triggers: ["поезд", "рейс", "билет", "отел", "гостиниц", "маршрут"],
    domains: ["travel"],
  },
  {
    id: "http-client",
    description: "Внешние HTTP-запросы и API",
    triggers: ["http", "https://", "api", "сайт", "веб", "curl", "67coffee", "внешн", "токен", "подключ", "secret:"],
    domains: ["web"],
  },
  {
    id: "coffee-external-api",
    description: "Внешний API 6.7 Coffee: продажи, каталог, заказы, лояльность, аналитика и рейтинг продавцов",
    triggers: ["67coffee", "6.7 coffee", "кофейн", "бариста", "продавц", "продаж", "выручк", "заказ", "лояльност"],
    domains: ["web", "finance"],
  },
  {
    id: "tgcli",
    description: "Telegram CLI (GramJS): подключение и работа с пользовательским аккаунтом Telegram по api_id/api_hash",
    triggers: ["tgcli", "telegram cli", "gramjs", "api_hash", "api_id", "мой телеграм", "чаты telegram", "2fa"],
    domains: ["tgcli"],
  },
  {
    id: "approval-thresholds",
    description: "Политики и подтверждения",
    triggers: ["политик", "подтвержд", "approval", "доступ", "роль", "приглас"],
    domains: ["admin"],
  },
  {
    id: "core",
    description: "Общий секретарь и память",
    triggers: ["запомн", "помн", "предпочт", "заметк", "что решили"],
    domains: ["memory", "group", "chat"],
  },
];

export const DEFAULT_TOOL_MANIFEST: ToolManifestEntry[] = [
  { channels: ["telegram", "pwa"], name: "expense_add", domain: "finance", toolset: "finance", risk: "medium", scopes: ["finance:write"], requiresApproval: false, ownerScope: "personal", aliases: ["secretary_record_expense"] },
  { channels: ["telegram", "pwa"], name: "expense_list", domain: "finance", toolset: "finance", risk: "low", scopes: ["finance:read"], requiresApproval: false, ownerScope: "personal", aliases: ["expenses_list"] },
  { channels: ["telegram", "pwa"], name: "finance_summary", domain: "finance", toolset: "finance", risk: "low", scopes: ["finance:read"], requiresApproval: false, ownerScope: "personal", aliases: ["expenses_sum"] },
  { channels: ["telegram", "pwa"], name: "invoice_add", domain: "finance", toolset: "finance", risk: "medium", scopes: ["finance:write"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram", "pwa"], name: "invoice_list", domain: "finance", toolset: "finance", risk: "low", scopes: ["finance:read"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram", "pwa"], name: "invoice_set_status", domain: "finance", toolset: "finance", risk: "high", scopes: ["finance:write"], requiresApproval: true, ownerScope: "personal" },
  { channels: ["telegram"], name: "generate_expense_report", domain: "documents", toolset: "documents", risk: "low", scopes: ["documents:read"], requiresApproval: false, ownerScope: "chat", aliases: ["report_data_expenses"] },
  { channels: ["telegram"], name: "report_data_problems", domain: "documents", toolset: "documents", risk: "low", scopes: ["documents:read"], requiresApproval: false, ownerScope: "chat" },
  { channels: ["telegram"], name: "document_fill", domain: "documents", toolset: "documents", risk: "medium", scopes: ["documents:write"], requiresApproval: false, ownerScope: "chat" },
  { channels: ["telegram", "pwa"], name: "memory_save", domain: "memory", toolset: "memory", risk: "medium", scopes: ["memory:write"], requiresApproval: false, ownerScope: "personal", aliases: ["memory_add"] },
  { channels: ["telegram", "pwa"], name: "memory_search", domain: "memory", toolset: "memory", risk: "low", scopes: ["memory:read"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram"], name: "memory_delete", domain: "memory", toolset: "memory", risk: "medium", scopes: ["memory:write"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram", "pwa"], name: "reminder_create", domain: "reminder", toolset: "reminder", risk: "medium", scopes: ["tasks:write"], requiresApproval: false, ownerScope: "personal", aliases: ["group_reminder_add", "commitment_add"] },
  { channels: ["telegram", "pwa"], name: "reminder_list", domain: "reminder", toolset: "reminder", risk: "low", scopes: ["tasks:read"], requiresApproval: false, ownerScope: "personal", aliases: ["group_reminder_list", "commitment_list"] },
  { channels: ["telegram", "pwa"], name: "reminder_cancel", domain: "reminder", toolset: "reminder", risk: "medium", scopes: ["tasks:write"], requiresApproval: false, ownerScope: "personal", aliases: ["commitment_cancel", "commitment_update"] },
  { channels: ["telegram", "pwa"], name: "reminder_update", domain: "reminder", toolset: "reminder", risk: "medium", scopes: ["tasks:write"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram", "pwa"], name: "automation_list", domain: "automation", toolset: "automation", risk: "low", scopes: ["tools:read"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram", "pwa"], name: "automation_update", domain: "automation", toolset: "automation", risk: "medium", scopes: ["tools:write"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram", "pwa"], name: "automation_set_enabled", domain: "automation", toolset: "automation", risk: "medium", scopes: ["tools:write"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram", "pwa"], name: "automation_runs", domain: "automation", toolset: "automation", risk: "low", scopes: ["tools:read"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram", "pwa"], name: "progress_card", domain: "progress", toolset: "progress", risk: "low", scopes: ["tools:write"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["pwa"], name: "room_list", domain: "rooms", toolset: "rooms", risk: "low", scopes: ["rooms:read"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["pwa"], name: "room_history", domain: "rooms", toolset: "rooms", risk: "low", scopes: ["rooms:read"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["pwa"], name: "room_search", domain: "rooms", toolset: "rooms", risk: "low", scopes: ["rooms:read"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram", "pwa"], name: "cron_create", domain: "reminder", toolset: "reminder", risk: "medium", scopes: ["tasks:write"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram", "pwa"], name: "cron_list", domain: "reminder", toolset: "reminder", risk: "low", scopes: ["tasks:read"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram", "pwa"], name: "task_create", domain: "task", toolset: "tasks", risk: "medium", scopes: ["tasks:write"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram", "pwa"], name: "task_list", domain: "task", toolset: "tasks", risk: "low", scopes: ["tasks:read"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram", "pwa"], name: "task_update", domain: "task", toolset: "tasks", risk: "medium", scopes: ["tasks:write"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram", "pwa"], name: "task_complete", domain: "task", toolset: "tasks", risk: "medium", scopes: ["tasks:write"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram", "pwa"], name: "task_accept", domain: "task", toolset: "tasks", risk: "medium", scopes: ["tasks:write"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram", "pwa"], name: "task_decline", domain: "task", toolset: "tasks", risk: "medium", scopes: ["tasks:write"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram", "pwa"], name: "event_create", domain: "calendar", toolset: "calendar", risk: "medium", scopes: ["calendar:write"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram", "pwa"], name: "event_update", domain: "calendar", toolset: "calendar", risk: "medium", scopes: ["calendar:write"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram", "pwa"], name: "agenda_list", domain: "calendar", toolset: "calendar", risk: "low", scopes: ["calendar:read"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram", "pwa"], name: "calendar_list", domain: "calendar", toolset: "calendar", risk: "low", scopes: ["calendar:read"], requiresApproval: false, ownerScope: "personal", aliases: ["event_list"] },
  { channels: ["telegram"], name: "event_add", domain: "calendar", toolset: "calendar", risk: "medium", scopes: ["calendar:write"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram", "pwa"], name: "email_summary", domain: "crm", toolset: "crm", risk: "low", scopes: ["crm:read"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram"], name: "contact_upsert", domain: "crm", toolset: "crm", risk: "medium", scopes: ["crm:write"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram"], name: "contact_list", domain: "crm", toolset: "crm", risk: "low", scopes: ["crm:read"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram"], name: "travel_item_add", domain: "travel", toolset: "travel", risk: "medium", scopes: ["travel:write"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram"], name: "travel_list", domain: "travel", toolset: "travel", risk: "low", scopes: ["travel:read"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram", "pwa"], name: "http_request", domain: "web", toolset: "web", risk: "low", scopes: ["web:http"], requiresApproval: false, ownerScope: "personal", featureFlag: "http-client" },
  { channels: ["telegram", "pwa"], name: "web_fetch", domain: "web", toolset: "web", risk: "low", scopes: ["web:http"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram", "pwa"], name: "web_search", domain: "web", toolset: "web", risk: "low", scopes: ["web:http"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram"], name: "group_catchup", domain: "group", toolset: "group", risk: "low", scopes: ["group:read"], requiresApproval: false, ownerScope: "chat" },
  { channels: ["telegram"], name: "policy_get", domain: "admin", toolset: "admin", risk: "low", scopes: ["policy:read"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram"], name: "add_client_note", domain: "crm", toolset: "crm", risk: "medium", scopes: ["crm:write"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram"], name: "analyze_image", domain: "web", toolset: "web", risk: "low", scopes: ["web:http"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram"], name: "anomaly_ack", domain: "chat", toolset: "legacy", risk: "low", scopes: ["tools:legacy"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram"], name: "anomaly_list", domain: "chat", toolset: "legacy", risk: "low", scopes: ["tools:legacy"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram"], name: "approval_required", domain: "admin", toolset: "admin", risk: "high", scopes: ["admin:read"], requiresApproval: true, ownerScope: "system" },
  { channels: ["telegram"], name: "approval_status", domain: "admin", toolset: "admin", risk: "low", scopes: ["admin:read"], requiresApproval: false, ownerScope: "system" },
  { channels: ["telegram"], name: "briefing_generate", domain: "crm", toolset: "crm", risk: "low", scopes: ["crm:read"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram"], name: "capabilities_list", domain: "admin", toolset: "admin", risk: "low", scopes: ["admin:read"], requiresApproval: false, ownerScope: "system" },
  { channels: ["telegram"], name: "check_subagents", domain: "chat", toolset: "legacy", risk: "low", scopes: ["tools:legacy"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram"], name: "cleaning_check", domain: "chat", toolset: "legacy", risk: "low", scopes: ["tools:legacy"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram"], name: "cleaning_retention", domain: "chat", toolset: "legacy", risk: "low", scopes: ["tools:legacy"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram"], name: "cleaning_summary", domain: "chat", toolset: "legacy", risk: "low", scopes: ["tools:legacy"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram", "pwa"], name: "tgcli_status", domain: "tgcli", toolset: "tgcli", risk: "low", scopes: ["tgcli:read"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram", "pwa"], name: "tgcli_auth_start", domain: "tgcli", toolset: "tgcli", risk: "medium", scopes: ["tgcli:write"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram", "pwa"], name: "tgcli_auth_code", domain: "tgcli", toolset: "tgcli", risk: "medium", scopes: ["tgcli:write"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram", "pwa"], name: "tgcli_auth_password", domain: "tgcli", toolset: "tgcli", risk: "medium", scopes: ["tgcli:write"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram", "pwa"], name: "tgcli_logout", domain: "tgcli", toolset: "tgcli", risk: "medium", scopes: ["tgcli:write"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram", "pwa"], name: "tgcli_chats", domain: "tgcli", toolset: "tgcli", risk: "low", scopes: ["tgcli:read"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram", "pwa"], name: "tgcli_messages", domain: "tgcli", toolset: "tgcli", risk: "low", scopes: ["tgcli:read"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram", "pwa"], name: "tgcli_search", domain: "tgcli", toolset: "tgcli", risk: "low", scopes: ["tgcli:read"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram", "pwa"], name: "tgcli_send", domain: "tgcli", toolset: "tgcli", risk: "high", scopes: ["tgcli:write"], requiresApproval: true, ownerScope: "personal" },
  { channels: ["pwa"], name: "subagent_run", domain: "chat", toolset: "subagents", risk: "low", scopes: ["tools:read"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["pwa"], name: "render_ui", domain: "chat", toolset: "generative-ui", risk: "low", scopes: ["tools:read"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["pwa"], name: "skill_list", domain: "chat", toolset: "skills", risk: "low", scopes: ["tools:read"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["pwa"], name: "skill_show", domain: "chat", toolset: "skills", risk: "low", scopes: ["tools:read"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["pwa"], name: "skill_create", domain: "chat", toolset: "skills", risk: "low", scopes: ["tools:write"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["pwa"], name: "skill_test", domain: "chat", toolset: "skills", risk: "low", scopes: ["tools:read"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["pwa"], name: "skill_run", domain: "chat", toolset: "skills", risk: "low", scopes: ["tools:read"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["pwa"], name: "skill_delete", domain: "chat", toolset: "skills", risk: "low", scopes: ["tools:write"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["pwa"], name: "skill_activate", domain: "chat", toolset: "skills", risk: "low", scopes: ["tools:write"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["pwa"], name: "skill_rollback", domain: "chat", toolset: "skills", risk: "low", scopes: ["tools:write"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["pwa"], name: "skill_run_code", domain: "chat", toolset: "skills", risk: "low", scopes: ["tools:read"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["pwa"], name: "skill_save_snippet", domain: "chat", toolset: "skills", risk: "low", scopes: ["tools:write"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["pwa"], name: "skill_list_snippets", domain: "chat", toolset: "skills", risk: "low", scopes: ["tools:read"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram", "pwa"], name: "skill_read", domain: "chat", toolset: "skills", risk: "low", scopes: ["skills:read"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram", "pwa"], name: "plan_submit", domain: "chat", toolset: "planning", risk: "low", scopes: ["plan:write"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram", "pwa"], name: "enable_tools", domain: "chat", toolset: "tooling", risk: "low", scopes: ["tools:read"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["pwa"], name: "knowledge_import", domain: "knowledge", toolset: "knowledge", risk: "low", scopes: ["memory.write"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["pwa"], name: "knowledge_save", domain: "knowledge", toolset: "knowledge", risk: "low", scopes: ["memory.write"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["pwa"], name: "knowledge_list", domain: "knowledge", toolset: "knowledge", risk: "low", scopes: ["memory.read"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["pwa"], name: "knowledge_search", domain: "knowledge", toolset: "knowledge", risk: "low", scopes: ["memory.read"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["pwa"], name: "knowledge_read", domain: "knowledge", toolset: "knowledge", risk: "low", scopes: ["memory.read"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["pwa"], name: "knowledge_delete", domain: "knowledge", toolset: "knowledge", risk: "low", scopes: ["memory.write"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["pwa"], name: "host_list_dir", domain: "host", toolset: "host", risk: "low", scopes: ["host:read"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["pwa"], name: "host_read_file", domain: "host", toolset: "host", risk: "low", scopes: ["host:read"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["pwa"], name: "host_search_files", domain: "host", toolset: "host", risk: "low", scopes: ["host:read"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["pwa"], name: "host_write_file", domain: "host", toolset: "host", risk: "high", scopes: ["host:write"], requiresApproval: true, ownerScope: "personal" },
  { channels: ["pwa"], name: "host_exec", domain: "host", toolset: "host", risk: "high", scopes: ["host:exec"], requiresApproval: true, ownerScope: "personal" },
  { channels: ["pwa"], name: "host_install_package", domain: "host", toolset: "host", risk: "high", scopes: ["host:install"], requiresApproval: true, ownerScope: "personal" },
  { channels: ["pwa"], name: "host_self_propose", domain: "host", toolset: "host", risk: "medium", scopes: ["host:write"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["pwa"], name: "host_self_apply", domain: "host", toolset: "host", risk: "high", scopes: ["host:self_update"], requiresApproval: true, ownerScope: "personal" },
  { channels: ["pwa"], name: "host_self_rollback", domain: "host", toolset: "host", risk: "high", scopes: ["host:self_update"], requiresApproval: true, ownerScope: "personal" },
  { channels: ["pwa"], name: "host_operations_list", domain: "host", toolset: "host", risk: "low", scopes: ["host:read"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram", "pwa"], name: "cli_install_prepare", domain: "cli", toolset: "cli", risk: "low", scopes: ["host:install"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram", "pwa"], name: "cli_install_apply", domain: "cli", toolset: "cli", risk: "high", scopes: ["host:install"], requiresApproval: true, ownerScope: "personal" },
  { channels: ["telegram", "pwa"], name: "cli_tools_list", domain: "cli", toolset: "cli", risk: "low", scopes: ["host:read"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram", "pwa"], name: "cli_tool_describe", domain: "cli", toolset: "cli", risk: "low", scopes: ["host:read"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram", "pwa"], name: "cli_tool_inspect", domain: "cli", toolset: "cli", risk: "high", scopes: ["host:exec"], requiresApproval: true, ownerScope: "personal" },
  { channels: ["telegram", "pwa"], name: "cli_tool_register", domain: "cli", toolset: "cli", risk: "high", scopes: ["host:install"], requiresApproval: true, ownerScope: "personal" },
  { channels: ["telegram", "pwa"], name: "cli_tool_config", domain: "cli", toolset: "cli", risk: "medium", scopes: ["host:install"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram", "pwa"], name: "cli_tool_update", domain: "cli", toolset: "cli", risk: "medium", scopes: ["host:install"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram", "pwa"], name: "cli_tool_rollback", domain: "cli", toolset: "cli", risk: "high", scopes: ["host:install"], requiresApproval: true, ownerScope: "personal" },
  { channels: ["telegram", "pwa"], name: "cli_tool_remove", domain: "cli", toolset: "cli", risk: "high", scopes: ["host:install"], requiresApproval: true, ownerScope: "personal" },
  { channels: ["telegram", "pwa"], name: "cli_tool_enable", domain: "cli", toolset: "cli", risk: "high", scopes: ["host:install"], requiresApproval: true, ownerScope: "personal" },
  { channels: ["telegram", "pwa"], name: "cli_tool_disable", domain: "cli", toolset: "cli", risk: "low", scopes: ["host:install"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram", "pwa"], name: "cli_tool_call", domain: "cli", toolset: "cli", risk: "high", scopes: ["host:exec"], requiresApproval: true, ownerScope: "personal" },
  { channels: ["pwa"], name: "workflow_start", domain: "workflow", toolset: "workflow", risk: "medium", scopes: ["workflow:write"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["pwa"], name: "workflow_status", domain: "workflow", toolset: "workflow", risk: "low", scopes: ["workflow:read"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["pwa"], name: "workflow_list", domain: "workflow", toolset: "workflow", risk: "low", scopes: ["workflow:read"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["pwa"], name: "workflow_cancel", domain: "workflow", toolset: "workflow", risk: "medium", scopes: ["workflow:write"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["pwa"], name: "workflow_signal", domain: "workflow", toolset: "workflow", risk: "low", scopes: ["workflow:write"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram", "pwa"], name: "coffee_sales_sellers", domain: "finance", toolset: "finance", risk: "low", scopes: ["finance:read"], requiresApproval: false, ownerScope: "chat" },
  { channels: ["telegram", "pwa"], name: "evolution_start_investigation", domain: "evolution", toolset: "evolution", risk: "medium", scopes: ["evolution:write"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram", "pwa"], name: "evolution_get_investigation", domain: "evolution", toolset: "evolution", risk: "low", scopes: ["evolution:read"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram", "pwa"], name: "evolution_get_report", domain: "evolution", toolset: "evolution", risk: "low", scopes: ["evolution:read"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram", "pwa"], name: "evolution_list_errors", domain: "evolution", toolset: "evolution", risk: "low", scopes: ["evolution:read"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram", "pwa"], name: "evolution_logs_query", domain: "evolution", toolset: "evolution", risk: "low", scopes: ["evolution:read"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram", "pwa"], name: "evolution_logs_sql", domain: "evolution", toolset: "evolution", risk: "low", scopes: ["evolution:read"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram", "pwa"], name: "evolution_propose_patch", domain: "evolution", toolset: "evolution", risk: "high", scopes: ["evolution:write"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram", "pwa"], name: "evolution_patch_status", domain: "evolution", toolset: "evolution", risk: "low", scopes: ["evolution:read"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram", "pwa"], name: "evolution_list_patches", domain: "evolution", toolset: "evolution", risk: "low", scopes: ["evolution:read"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram", "pwa"], name: "evolution_github_poll", domain: "evolution", toolset: "evolution", risk: "medium", scopes: ["evolution:write"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram", "pwa"], name: "evolution_github_state", domain: "evolution", toolset: "evolution", risk: "medium", scopes: ["evolution:write"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram", "pwa"], name: "evolution_self_update", domain: "evolution", toolset: "evolution", risk: "high", scopes: ["evolution:write"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram"], name: "coffee_timesheet_export", domain: "documents", toolset: "documents", risk: "medium", scopes: ["documents:write"], requiresApproval: false, ownerScope: "chat" },
  { channels: ["telegram", "pwa"], name: "coffee_timesheet_get", domain: "documents", toolset: "documents", risk: "low", scopes: ["documents:read"], requiresApproval: false, ownerScope: "chat" },
  { channels: ["telegram"], name: "coffee_timesheet_pdf", domain: "documents", toolset: "documents", risk: "low", scopes: ["documents:read"], requiresApproval: false, ownerScope: "chat" },
  { channels: ["telegram", "pwa"], name: "coffee_timesheet_periods", domain: "documents", toolset: "documents", risk: "low", scopes: ["documents:read"], requiresApproval: false, ownerScope: "chat" },
  { channels: ["telegram"], name: "coffee_timesheet_proposal_get", domain: "documents", toolset: "documents", risk: "low", scopes: ["documents:read"], requiresApproval: false, ownerScope: "chat" },
  { channels: ["telegram"], name: "coffee_timesheet_proposals_list", domain: "documents", toolset: "documents", risk: "low", scopes: ["documents:read"], requiresApproval: false, ownerScope: "chat" },
  { channels: ["telegram"], name: "coffee_timesheet_propose_change", domain: "documents", toolset: "documents", risk: "medium", scopes: ["documents:write"], requiresApproval: false, ownerScope: "chat" },
  { channels: ["telegram"], name: "coffee_timesheet_rates", domain: "documents", toolset: "documents", risk: "low", scopes: ["documents:read"], requiresApproval: false, ownerScope: "chat" },
  { channels: ["telegram", "pwa"], name: "coffee_timesheet_status", domain: "documents", toolset: "documents", risk: "low", scopes: ["documents:read"], requiresApproval: false, ownerScope: "chat" },
  { channels: ["telegram"], name: "coffee_timesheet_withdraw_proposal", domain: "documents", toolset: "documents", risk: "medium", scopes: ["documents:write"], requiresApproval: false, ownerScope: "chat" },
  { channels: ["telegram"], name: "commitment_cancel", domain: "reminder", toolset: "tasks", risk: "medium", scopes: ["tasks:write"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram"], name: "commitment_complete", domain: "reminder", toolset: "tasks", risk: "medium", scopes: ["tasks:write"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram"], name: "commitment_update", domain: "reminder", toolset: "tasks", risk: "medium", scopes: ["tasks:write"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram"], name: "connector_connect", domain: "web", toolset: "web", risk: "low", scopes: ["web:http"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram"], name: "connector_disconnect", domain: "web", toolset: "web", risk: "high", scopes: ["web:http"], requiresApproval: true, ownerScope: "personal" },
  { channels: ["telegram"], name: "connector_status", domain: "web", toolset: "web", risk: "low", scopes: ["web:http"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram"], name: "contact_briefing", domain: "crm", toolset: "crm", risk: "low", scopes: ["crm:read"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram"], name: "contact_touch", domain: "crm", toolset: "crm", risk: "medium", scopes: ["crm:write"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram"], name: "cost_status", domain: "finance", toolset: "finance", risk: "low", scopes: ["finance:read"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram"], name: "cron_disable", domain: "reminder", toolset: "tasks", risk: "medium", scopes: ["tasks:write"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram"], name: "cron_enable", domain: "reminder", toolset: "tasks", risk: "medium", scopes: ["tasks:write"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram"], name: "cron_run_now", domain: "reminder", toolset: "tasks", risk: "medium", scopes: ["tasks:read"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram"], name: "cron_update_notepad", domain: "reminder", toolset: "tasks", risk: "medium", scopes: ["tasks:write"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram"], name: "delegate_tasks", domain: "task", toolset: "tasks", risk: "low", scopes: ["tasks:read"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram"], name: "delete_client_note", domain: "crm", toolset: "crm", risk: "high", scopes: ["crm:read"], requiresApproval: true, ownerScope: "personal" },
  { channels: ["telegram"], name: "event_cancel", domain: "calendar", toolset: "tasks", risk: "medium", scopes: ["tasks:write"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram"], name: "execute_code", domain: "chat", toolset: "legacy", risk: "high", scopes: ["tools:legacy"], requiresApproval: true, ownerScope: "personal" },
  { channels: ["telegram"], name: "expense_reconcile_import", domain: "finance", toolset: "finance", risk: "medium", scopes: ["finance:write"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram"], name: "expenses_match", domain: "finance", toolset: "finance", risk: "medium", scopes: ["finance:read"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram"], name: "expenses_missing_receipts", domain: "finance", toolset: "finance", risk: "low", scopes: ["finance:read"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram"], name: "expenses_review", domain: "finance", toolset: "finance", risk: "medium", scopes: ["finance:read"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram"], name: "export_excel", domain: "documents", toolset: "documents", risk: "medium", scopes: ["documents:write"], requiresApproval: false, ownerScope: "chat" },
  { channels: ["telegram"], name: "export_expenses_excel", domain: "finance", toolset: "finance", risk: "medium", scopes: ["finance:read"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram"], name: "extract_learning", domain: "admin", toolset: "admin", risk: "low", scopes: ["admin:read"], requiresApproval: false, ownerScope: "system" },
  { channels: ["telegram"], name: "generate_presentation", domain: "documents", toolset: "documents", risk: "low", scopes: ["documents:read"], requiresApproval: false, ownerScope: "chat" },
  { channels: ["telegram"], name: "generate_report", domain: "documents", toolset: "documents", risk: "low", scopes: ["documents:read"], requiresApproval: false, ownerScope: "chat" },
  { channels: ["telegram"], name: "get_shared_insights", domain: "chat", toolset: "legacy", risk: "low", scopes: ["tools:legacy"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram"], name: "get_user_profile", domain: "chat", toolset: "legacy", risk: "low", scopes: ["tools:legacy"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram"], name: "group_decisions", domain: "group", toolset: "memory", risk: "low", scopes: ["memory:write"], requiresApproval: false, ownerScope: "chat" },
  { channels: ["telegram"], name: "group_followups", domain: "group", toolset: "memory", risk: "low", scopes: ["memory:write"], requiresApproval: false, ownerScope: "chat" },
  { channels: ["telegram"], name: "group_history", domain: "group", toolset: "memory", risk: "low", scopes: ["memory:write"], requiresApproval: false, ownerScope: "chat" },
  { channels: ["telegram"], name: "group_insights", domain: "group", toolset: "memory", risk: "low", scopes: ["memory:write"], requiresApproval: false, ownerScope: "chat" },
  { channels: ["telegram"], name: "group_memory_delete", domain: "group", toolset: "memory", risk: "high", scopes: ["memory:write"], requiresApproval: true, ownerScope: "chat" },
  { channels: ["telegram"], name: "group_memory_search", domain: "group", toolset: "memory", risk: "low", scopes: ["memory:write"], requiresApproval: false, ownerScope: "chat" },
  { channels: ["telegram"], name: "group_memory_set_mode", domain: "group", toolset: "memory", risk: "medium", scopes: ["memory:write"], requiresApproval: false, ownerScope: "chat" },
  { channels: ["telegram"], name: "group_questions", domain: "group", toolset: "memory", risk: "low", scopes: ["memory:write"], requiresApproval: false, ownerScope: "chat" },
  { channels: ["telegram"], name: "group_recent", domain: "group", toolset: "memory", risk: "low", scopes: ["memory:write"], requiresApproval: false, ownerScope: "chat" },
  { channels: ["telegram"], name: "group_reminder_confirm", domain: "group", toolset: "memory", risk: "medium", scopes: ["memory:write"], requiresApproval: false, ownerScope: "chat" },
  { channels: ["telegram"], name: "group_report", domain: "group", toolset: "memory", risk: "low", scopes: ["memory:write"], requiresApproval: false, ownerScope: "chat" },
  { channels: ["telegram"], name: "groups_compare", domain: "chat", toolset: "legacy", risk: "low", scopes: ["tools:legacy"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram"], name: "handoff_create", domain: "crm", toolset: "crm", risk: "medium", scopes: ["crm:write"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram"], name: "handoff_list", domain: "crm", toolset: "crm", risk: "low", scopes: ["crm:read"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram"], name: "handoff_update", domain: "crm", toolset: "crm", risk: "medium", scopes: ["crm:write"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram"], name: "list_client_notes", domain: "crm", toolset: "crm", risk: "low", scopes: ["crm:read"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram"], name: "list_skill_proposals", domain: "admin", toolset: "admin", risk: "low", scopes: ["admin:read"], requiresApproval: false, ownerScope: "system" },
  { channels: ["telegram"], name: "list_subagents", domain: "chat", toolset: "legacy", risk: "low", scopes: ["tools:legacy"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram"], name: "mcp_call_tool", domain: "web", toolset: "web", risk: "low", scopes: ["web:http"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram"], name: "mcp_list_tools", domain: "web", toolset: "web", risk: "low", scopes: ["web:http"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram"], name: "meeting_prep", domain: "crm", toolset: "crm", risk: "low", scopes: ["crm:read"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram"], name: "mini_widget_create", domain: "chat", toolset: "legacy", risk: "medium", scopes: ["tools:legacy"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram"], name: "mini_widget_delete", domain: "chat", toolset: "legacy", risk: "high", scopes: ["tools:legacy"], requiresApproval: true, ownerScope: "personal" },
  { channels: ["telegram"], name: "mini_widget_list", domain: "chat", toolset: "legacy", risk: "low", scopes: ["tools:legacy"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram"], name: "mini_widget_revoke", domain: "chat", toolset: "legacy", risk: "low", scopes: ["tools:legacy"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram"], name: "mini_widget_send", domain: "chat", toolset: "legacy", risk: "medium", scopes: ["tools:legacy"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram"], name: "mini_widget_update", domain: "chat", toolset: "legacy", risk: "medium", scopes: ["tools:legacy"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram"], name: "moderation_decide", domain: "admin", toolset: "admin", risk: "low", scopes: ["admin:write"], requiresApproval: false, ownerScope: "system" },
  { channels: ["telegram"], name: "moderation_execute", domain: "admin", toolset: "admin", risk: "high", scopes: ["admin:write"], requiresApproval: true, ownerScope: "system" },
  { channels: ["telegram"], name: "moderation_review", domain: "admin", toolset: "admin", risk: "medium", scopes: ["admin:read"], requiresApproval: false, ownerScope: "system" },
  { channels: ["telegram"], name: "moderation_rules_add", domain: "admin", toolset: "admin", risk: "medium", scopes: ["admin:write"], requiresApproval: false, ownerScope: "system" },
  { channels: ["telegram"], name: "moderation_rules_list", domain: "admin", toolset: "admin", risk: "low", scopes: ["admin:read"], requiresApproval: false, ownerScope: "system" },
  { channels: ["telegram"], name: "moderation_rules_remove", domain: "admin", toolset: "admin", risk: "medium", scopes: ["admin:write"], requiresApproval: false, ownerScope: "system" },
  { channels: ["telegram"], name: "moderation_stats", domain: "admin", toolset: "admin", risk: "low", scopes: ["admin:read"], requiresApproval: false, ownerScope: "system" },
  { channels: ["telegram"], name: "obs_query", domain: "admin", toolset: "admin", risk: "low", scopes: ["admin:read"], requiresApproval: false, ownerScope: "system" },
  { channels: ["telegram"], name: "obs_summary", domain: "admin", toolset: "admin", risk: "low", scopes: ["admin:read"], requiresApproval: false, ownerScope: "system" },
  { channels: ["telegram"], name: "owner_digest", domain: "admin", toolset: "admin", risk: "low", scopes: ["admin:read"], requiresApproval: false, ownerScope: "system" },
  { channels: ["telegram"], name: "propose_skill_improvement", domain: "admin", toolset: "admin", risk: "medium", scopes: ["admin:read"], requiresApproval: false, ownerScope: "system" },
  { channels: ["telegram"], name: "rules_add", domain: "admin", toolset: "admin", risk: "medium", scopes: ["admin:write"], requiresApproval: false, ownerScope: "system" },
  { channels: ["telegram"], name: "rules_delete", domain: "admin", toolset: "admin", risk: "high", scopes: ["admin:write"], requiresApproval: true, ownerScope: "system" },
  { channels: ["telegram"], name: "rules_edit", domain: "admin", toolset: "admin", risk: "medium", scopes: ["admin:write"], requiresApproval: false, ownerScope: "system" },
  { channels: ["telegram"], name: "rules_get", domain: "admin", toolset: "admin", risk: "low", scopes: ["admin:read"], requiresApproval: false, ownerScope: "system" },
  { channels: ["telegram"], name: "rules_list", domain: "admin", toolset: "admin", risk: "low", scopes: ["admin:read"], requiresApproval: false, ownerScope: "system" },
  { channels: ["telegram"], name: "send_file", domain: "chat", toolset: "legacy", risk: "medium", scopes: ["tools:legacy"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram"], name: "send_mini_app", domain: "chat", toolset: "legacy", risk: "medium", scopes: ["tools:legacy"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram"], name: "send_widget", domain: "chat", toolset: "legacy", risk: "medium", scopes: ["tools:legacy"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram"], name: "steer_subagent", domain: "chat", toolset: "legacy", risk: "low", scopes: ["tools:legacy"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram"], name: "system_update", domain: "admin", toolset: "admin", risk: "high", scopes: ["admin:write"], requiresApproval: true, ownerScope: "system" },
  { channels: ["telegram"], name: "transaction_categorize", domain: "finance", toolset: "finance", risk: "low", scopes: ["finance:write"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram"], name: "transcribe_voice", domain: "web", toolset: "web", risk: "low", scopes: ["web:http"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram"], name: "travel_itinerary", domain: "travel", toolset: "travel", risk: "low", scopes: ["travel:read"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram"], name: "update_user_profile", domain: "chat", toolset: "legacy", risk: "medium", scopes: ["tools:legacy"], requiresApproval: false, ownerScope: "personal" },
  { channels: ["telegram"], name: "users_add", domain: "admin", toolset: "admin", risk: "high", scopes: ["admin:write"], requiresApproval: true, ownerScope: "system" },
  { channels: ["telegram"], name: "users_list", domain: "admin", toolset: "admin", risk: "low", scopes: ["admin:read"], requiresApproval: false, ownerScope: "system" },
  { channels: ["telegram"], name: "users_remove", domain: "admin", toolset: "admin", risk: "high", scopes: ["admin:write"], requiresApproval: true, ownerScope: "system" },
  { channels: ["telegram"], name: "users_set_role", domain: "admin", toolset: "admin", risk: "high", scopes: ["admin:write"], requiresApproval: true, ownerScope: "system" },
  { channels: ["telegram"], name: "workspace_bind_chat", domain: "admin", toolset: "admin", risk: "medium", scopes: ["admin:write"], requiresApproval: false, ownerScope: "system" },
  { channels: ["telegram"], name: "workspace_create", domain: "admin", toolset: "admin", risk: "medium", scopes: ["admin:write"], requiresApproval: false, ownerScope: "system" },
  { channels: ["telegram"], name: "workspace_list", domain: "admin", toolset: "admin", risk: "low", scopes: ["admin:read"], requiresApproval: false, ownerScope: "system" },
  { channels: ["telegram"], name: "workspace_show", domain: "admin", toolset: "admin", risk: "low", scopes: ["admin:read"], requiresApproval: false, ownerScope: "system" },
  { channels: ["telegram"], name: "workspace_skill_disable", domain: "admin", toolset: "admin", risk: "medium", scopes: ["admin:write"], requiresApproval: false, ownerScope: "system" },
  { channels: ["telegram"], name: "workspace_skill_enable", domain: "admin", toolset: "admin", risk: "medium", scopes: ["admin:write"], requiresApproval: false, ownerScope: "system" },
  { channels: ["telegram"], name: "workspace_skill_list", domain: "admin", toolset: "admin", risk: "low", scopes: ["admin:read"], requiresApproval: false, ownerScope: "system" },
  { channels: ["telegram"], name: "workspace_topic_policy_delete", domain: "admin", toolset: "admin", risk: "high", scopes: ["admin:write"], requiresApproval: true, ownerScope: "system" },
  { channels: ["telegram"], name: "workspace_topic_policy_get", domain: "admin", toolset: "admin", risk: "low", scopes: ["admin:read"], requiresApproval: false, ownerScope: "system" },
  { channels: ["telegram"], name: "workspace_topic_policy_set", domain: "admin", toolset: "admin", risk: "high", scopes: ["admin:write"], requiresApproval: true, ownerScope: "system" },
];

const APPROVAL_ACTIONS: ReadonlySet<string> = new Set([
  "cli.install",
  "cli.update",
  "cli.remove",
  "invoice.pay",
  "finance.delete",
  "expense.delete",
  "policy.set",
  "admin.approve",
  "memory.delete",
  "tgcli.send",
]);

 const DOMAIN_RULES: Array<{ domain: Domain; pattern: RegExp; weight: number }> = [
  {
    domain: "cli",
    pattern: /(?:github\.com\/[\w.-]+\/[\w.-]+[\s\S]{0,120}(?:установ|install|поставь)|(?:установ|install|поставь)[\s\S]{0,120}github\.com\/[\w.-]+\/[\w.-]+|^npm:[@a-z0-9._/-]+|(?:^|\s)cli_(?:install|tool|tools)|(?:^|[\s,.!?])(?:установленные|какие|список|мои)\s+cli\b|(?:удал|обнов|откат|настро)[^.!?]{0,40}\bcli\b|\bcli\b[^.!?]{0,40}(?:установ|удал|обнов|откат|настро))/i,
    weight: 16,
  },
  { domain: "evolution", pattern: /(контур|контр|конр|исследовательск[а-яё]*\s+контур|подними\s+контур|поднять\s+контур|исследуй|расследуй|расследовани[еяю]|ты\s+ошиб(?:ся|лась|лись|ался|алась|ались)|ты\s+неправ|неправильн[а-яё]*\s+ответ|ответ\s+неверн|проверь\s+ошибк|проверь\s+логи|последн[а-яё]*\s+\d+\s+сообщен|(?:переда(?:й|йте|ть|вать)|отправ(?:ь|ьте|ить|лять)|сообщ(?:и|ите|ить))[^.!?]{0,80}ошибк|какие\s+ошибк|что\s+за\s+ошибк|ошибк[а-яё]*\s+(?:у\s+тебя|произошл|были|есть))/i, weight: 10 },
  { domain: "admin", pattern: /(политик|approval|подтвержд|доступ|роль|приглас|бюджет).*?(настро|измен|установ|выдай|созда|открой)|(настро|измен|установ|выдай|созда|открой).*?(политик|approval|подтвержд|доступ|роль|приглас)|^(?:\/approve|\/policy)/i, weight: 8 },
  { domain: "tgcli", pattern: /(?:\btgcli\b|tg[-_ ]?cli\b|telegram[-_ ]?(?:cli|сервис|клиент|аккаунт)|gramjs|gram\.js|userbot|мой\s+телеграм|моего\s+телеграм|телеграм[-_ ]?(?:аккаунт|клиент|сервис)|подключ[а-яё]*\s+(?:мой\s+)?(?:telegram|телеграм)|api[_\s-]?id\b|api[_\s-]?hash\b|код\s+подтверждени[а-яё]*|двухфактор|пароль\s+2fa|\b2fa\b|список\s+чатов|мои\s+чаты|чаты\s+(?:в\s+)?телеграм|найти\s+в\s+телеграм|прочитай\s+чат|отправ[ьи][^.!?]{0,80}(?:в\s+телеграм|от\s+меня|через\s+(?:мой\s+)?аккаунт))/i, weight: 14 },
  { domain: "host", pattern: /(?:host_|на\s+машине|на\s+компьютере|выполни\s+команду|запусти\s+команду|установи\s+пакет|npm\s+install|pnpm\s+add|измени\s+файл|создай\s+файл|исправь\s+свой\s+код|измени\s+себя|поправь\s+себя|прочитай\s+файл\s+на\s+машине|покажи\s+файлы\s+в|self[- ]?mod)/i, weight: 12 },
  { domain: "workflow", pattern: /(?:workflow|воркфлоу|автоматизац|сценарий|coffee_sales_report|knowledge_brief|task_overview|запусти\s+сценарий)/i, weight: 10 },
  { domain: "web", pattern: /(https?:\/\/|app\.67coffee|67coffee|\bapi\b|сайт|веб|curl|web[-_ ]?(?:fetch|search)|поиск(?:ать)?\s+в\s+интернете|поищ(?:и|ите)\s+в\s+интернете|найди\s+в\s+интернете|открой\s+сайт|страниц|http[- ]?запрос|внешн[а-я]*\s+(?:api|сайт|ip)|сводк[а-я]*\s+по\s+кофейн|кофейн[а-я]*\s+сводк|\bsecret:[A-Z][A-Z0-9_]+|секрет\s+сохран[её]н|(?:токен|token|api[_-]?ключ|секрет)\s+для\s+[a-z0-9._-]+|подключ[а-я]*\s+(?:к\s+)?(?:api|сайт|веб|сервис|внешн)|\bбэк(?:енд)?\b|\bbackend\b|\bhealth(?:[- ]?check)?\b|доступ[а-я]*\s+(?:к\s+)?(?:бэк|backend|сервер|api|нашему)|(?:сдела(?:й|ть)|отправ(?:ь|ить|ил|лять)|выполни(?:ть)?|повтори(?:ть)?|запроси(?:ть)?|можешь\s+(?:сделать|отправить))\s+(?:[а-яё]+\s+){0,2}запрос)/i, weight: 7 },
  { domain: "finance", pattern: /(расход|потрат|бюджет|счет|счёт|invoice|оплат|заплат|финанс|выручк|продаж|баланс|чек|квитанц|касс)/i, weight: 6 },
  { domain: "knowledge", pattern: /(база\s+знаний|knowledge|инструкц[а-яё]*|документ\s+знаний|сохрани\s+(?:этот\s+)?файл\s+как\s+инструкц|сохрани\s+как\s+инструкц)/i, weight: 8 },
  { domain: "memory", pattern: /(запомн|запомнить|remember|что\s+ты\s+(?:обо\s+мне\s+)?помн|что\s+помн|забудь|из\s+памяти|предпочтени|заметк|(?:запиши|сохрани|добавь)\s+(?:себе\s+)?в\s+(?:контекст|память)|найди\s+в\s+памяти|поищи\s+в\s+памяти|поиск\s+в\s+памяти|что\s+в\s+памяти|в\s+контекст)/i, weight: 6 },
  { domain: "reminder", pattern: /(напомн|напомин|напоминани|remind)/i, weight: 6 },
  { domain: "task", pattern: /(задач|поручен|сделать|план|todo|надо\s+сделать)/i, weight: 7 },
  { domain: "calendar", pattern: /(календар|встреч|событ|мероприят|запланир)/i, weight: 5 },
  { domain: "documents", pattern: /(документ|pdf|excel|xlsx|word|docx|табел|отч[её]т|файл|скан|фото|прикреп)/i, weight: 5 },
  { domain: "crm", pattern: /(контакт|клиент|перезвон|сделк|воронк|почт|письм|email|gmail)/i, weight: 5 },
  { domain: "travel", pattern: /(поезд|рейс|билет|отел|гостиниц|маршрут)/i, weight: 5 },
  { domain: "group", pattern: /(что\s+решили|решения\s+чата|follow[- ]?up|итоги\s+чата|саммари\s+чата|открытые\s+вопросы)/i, weight: 5 },
  {
    domain: "rooms",
    pattern: /(?:(?:истори|контекст|переписк|сообщени|письм|обсужд|список|покажи|перечисли|что\s+(?:писали|обсуждали|решили|происходило)|найди|поиск|поищи|посмотри|прочитай|проверь|есть\s+ли)[\s\S]{0,80}(?:комнат|чатал?|чате\b)|(?:комнат|чатал?|чате\b)[\s\S]{0,80}(?:истори|контекст|переписк|сообщени|что\s+(?:писали|обсуждали|решили)|найди|поиск|поищи|есть\s+ли)|(?:^|\s)room_(?:list|history|search)\b)/i,
    weight: 13,
  },
];

const DOMAIN_ACTIONS: Record<Domain, Array<{ pattern: RegExp; action: string; weight: number }>> = {
  chat: [],
  tgcli: [
    { pattern: /(отключ|logout|выйти|разлогин)/i, action: "tgcli.logout", weight: 12 },
    { pattern: /(код|code)/i, action: "tgcli.auth.code", weight: 12 },
    { pattern: /(пароль|password|2fa|двухфактор)/i, action: "tgcli.auth.password", weight: 12 },
    { pattern: /(подключ|настро|auth|api[_\s-]?id|api[_\s-]?hash|телефон|номер)/i, action: "tgcli.auth.start", weight: 12 },
    { pattern: /(список\s+чатов|мои\s+чаты|чаты|диалог)/i, action: "tgcli.chats", weight: 10 },
    { pattern: /(поиск|найди|найти|search)/i, action: "tgcli.search", weight: 10 },
    { pattern: /(отправ|напиши|send)/i, action: "tgcli.send", weight: 11 },
    { pattern: /(сообщен|прочитай|переписк|истори|messages)/i, action: "tgcli.messages", weight: 10 },
    { pattern: /./i, action: "tgcli.status", weight: 1 },
  ],
  evolution: [
    { pattern: /ты\s+ошиб|ты\s+неправ|неправильн|ответ\s+неверн|ошиб(?:ся|лась|ался|алась)/i, action: "evolution.feedback", weight: 12 },
    { pattern: /последн[а-яё]*\s+\d+\s+сообщен|last_messages/i, action: "evolution.messages", weight: 10 },
    { pattern: /ошибк|error|сбо[йя]/i, action: "evolution.errors", weight: 9 },
    { pattern: /./i, action: "evolution.investigate", weight: 1 },
  ],
  finance: [
    { pattern: /(запомн|сохран).*(чек|квитанц)|(?:чек|квитанц).*(запомн|сохран)/i, action: "expense.record", weight: 12 },
    { pattern: /(оплат|заплат|paid|провед[её]н)/i, action: "invoice.pay", weight: 10 },
    { pattern: /(созда|выстав|добав|нов[а-я]*\s+сч[её]т)/i, action: "invoice.create", weight: 8 },
    { pattern: /(сколько|покаж|список|сводк|итог|отч[её]т|статистик|бюджет)/i, action: "expense.summary", weight: 9 },
    { pattern: /(запиш|добав|сохран|внес|потрат|расход)/i, action: "expense.record", weight: 8 },
  ],
  workflow: [
    { pattern: /(список|покажи|какие).*(workflow|запуск|сценари)|workflow_list/i, action: "workflow.list", weight: 12 },
    { pattern: /(статус|проверь|где).*(workflow|запуск|сценари)|workflow_status/i, action: "workflow.status", weight: 12 },
    { pattern: /(отмени|останови|cancel).*(workflow|запуск|сценари)|workflow_cancel/i, action: "workflow.cancel", weight: 12 },
    { pattern: /(сигнал|signal).*(workflow|запуск)|workflow_signal/i, action: "workflow.signal", weight: 12 },
    { pattern: /./i, action: "workflow.start", weight: 1 },
  ],
  cli: [
    { pattern: /(список|покажи|какие|покажи).*(cli|инструмент)|cli_tools_list|cli_tool_describe/i, action: "cli.list", weight: 12 },
    { pattern: /(подготов|провер|установ).*(cli|github|релиз)|cli_install_prepare/i, action: "cli.install.prepare", weight: 12 },
    { pattern: /cli_install_apply|установи.*(?:cli|github)/i, action: "cli.install", weight: 12 },
    { pattern: /(обнов|update).*(cli|github)|cli_tool_update/i, action: "cli.update", weight: 11 },
    { pattern: /(удал|remove|rollback|откат).*(cli|github)|cli_tool_(?:remove|rollback)/i, action: "cli.remove", weight: 11 },
    { pattern: /(настро|config|секрет|токен).*(cli)|cli_tool_config/i, action: "cli.config", weight: 10 },
    { pattern: /cli_tool_call|./i, action: "cli.invoke", weight: 1 },
  ],
  host: [
    { pattern: /(установи|install|добавь).*(пакет|зависимост)|npm\s+install|pnpm\s+add/i, action: "host.install", weight: 12 },
    { pattern: /(выполни|запусти)\s+команду|host_exec|терминал/i, action: "host.exec", weight: 12 },
    { pattern: /(создай|измени|запиши|перезапиши)\s+файл|host_write_file/i, action: "host.write", weight: 12 },
    { pattern: /(покажи|прочитай|найди).*(файл|папк|директор)|host_(?:read|list|search)/i, action: "host.read", weight: 10 },
    { pattern: /./i, action: "host.read", weight: 1 },
  ],
  knowledge: [
    { pattern: /(сохрани|добавь|загрузи).*(инструкц|документ|файл|знани)|knowledge_save/i, action: "knowledge.write", weight: 12 },
    { pattern: /(удал|сотри).*(инструкц|документ|знани)|knowledge_delete/i, action: "knowledge.delete", weight: 11 },
    { pattern: /(найди|поищи|покаж|прочитай|открой|список).*(инструкц|документ|знани)|knowledge_(?:search|read|list)/i, action: "knowledge.read", weight: 10 },
    { pattern: /./i, action: "knowledge.read", weight: 1 },
  ],
  memory: [
    { pattern: /(запомн|запомнить|remember|(?:запиши|сохрани|добавь)\s+(?:себе\s+)?в\s+(?:контекст|память))/i, action: "memory.write", weight: 12 },
    { pattern: /(забудь|удал)/i, action: "memory.delete", weight: 10 },
    { pattern: /(что\s+ты\s+(?:обо\s+мне\s+)?помн|что\s+помн|из\s+памяти|предпочтени|найди\s+в\s+памяти|поищи\s+в\s+памяти|поиск\s+в\s+памяти|что\s+в\s+памяти)/i, action: "memory.read", weight: 9 },
  ],
  reminder: [
    { pattern: /(отмен|удал|убери|сними).*(напомин|напоминани)|^(?:отмен|удал).*напомин/i, action: "reminder.cancel", weight: 12 },
    { pattern: /(покаж|список|какие|мои|покажи).*(напомин|напоминани)|напоминания/i, action: "reminder.list", weight: 11 },
    { pattern: /(кажд|ежеднев|регулярн|по\s+расписанию|расписан|каждое\s+утро|каждую\s+неделю)/i, action: "reminder.schedule", weight: 10 },
    { pattern: /(напомн|напомин|напоминани|remind)/i, action: "reminder.create", weight: 9 },
    { pattern: /(список|покаж|какие)/i, action: "reminder.list", weight: 7 },
  ],
  task: [
    { pattern: /(созда|добав|постав|надо\s+сделать)/i, action: "task.create", weight: 8 },
    { pattern: /(список|покаж|какие|что\s+у\s+меня)/i, action: "task.list", weight: 7 },
  ],
  calendar: [
    { pattern: /(добав|созда|запланир|встреч)/i, action: "calendar.add", weight: 7 },
    { pattern: /(покаж|список|какие|календар)/i, action: "calendar.list", weight: 7 },
  ],
  documents: [
    { pattern: /(табел|кто\s+(?:завтра\s+|сегодня\s+)?работает|график\s+работы|смен[аы])/i, action: "documents.timesheet", weight: 12 },
    { pattern: /(табел|pdf|отч[её]т|excel|xlsx|word|docx)/i, action: "documents.generate", weight: 8 },
    { pattern: /(заполн|исправ|дозаполн)/i, action: "documents.fill", weight: 8 },
    { pattern: /(проблем|ошибк|проверь)/i, action: "documents.problems", weight: 6 },
  ],
  crm: [
    { pattern: /(почт|письм|email|gmail)/i, action: "crm.email", weight: 9 },
    { pattern: /(добав|созда|сохран|запиш)/i, action: "crm.upsert", weight: 7 },
    { pattern: /(покаж|список|найди)/i, action: "crm.list", weight: 6 },
  ],
  travel: [
    { pattern: /(добав|созда|запиш)/i, action: "travel.add", weight: 7 },
    { pattern: /(покаж|список|маршрут)/i, action: "travel.list", weight: 6 },
  ],
  web: [
    { pattern: /(поиск|найди|search|поищ(?:и|ите)|поиск(?:ать)?\s+в\s+интернете)/i, action: "http.search", weight: 8 },
    { pattern: /(открой|страниц|fetch|извлеки|прочитай\s+сайт)/i, action: "http.fetch", weight: 8 },
    { pattern: /./i, action: "http.request", weight: 1 },
  ],
  admin: [
    { pattern: /(покаж|прочитай|get)/i, action: "policy.read", weight: 5 },
    { pattern: /(настро|измен|установ|выдай)/i, action: "policy.set", weight: 8 },
  ],
  group: [{ pattern: /./i, action: "group.summary", weight: 1 }],
  automation: [
    { pattern: /(список|покажи|какие).*(автоматизац|сценари)|automation_list/i, action: "automation.list", weight: 12 },
    { pattern: /(включ|выключ|пауза|enable|disable).*(автоматизац)|automation_set_enabled/i, action: "automation.set_enabled", weight: 12 },
    { pattern: /(истори|запуск|runs|выполн).*(автоматизац)|automation_runs/i, action: "automation.runs", weight: 11 },
    { pattern: /(измен|обнов|update|переимен|расписан).*(автоматизац)|automation_update/i, action: "automation.update", weight: 11 },
    { pattern: /automation_|./i, action: "automation.list", weight: 1 },
  ],
  progress: [
    { pattern: /progress_card/i, action: "progress.card", weight: 12 },
  ],
  rooms: [
    { pattern: /room_list|(?:список|какие|покажи|перечисли)[\s\S]{0,50}(?:комнат|чатов)|(?:комнат|чатов)[\s\S]{0,30}(?:список|какие)/i, action: "rooms.list", weight: 14 },
    { pattern: /room_search|(?:найди|поиск|поищи|ищи|ищем|упомина)[\s\S]{0,60}(?:комнат|чатал?)|(?:комнат|чатал?)[\s\S]{0,60}(?:найди|поиск|поищи|ищи|упомина)/i, action: "rooms.search", weight: 13 },
    { pattern: /./i, action: "rooms.history", weight: 1 },
  ],
};

function normalizeText(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function clampLimit(limit: number, min: number, max: number): number {
  if (!Number.isFinite(limit)) return max;
  return Math.min(max, Math.max(min, Math.trunc(limit)));
}

function scoreDomain(text: string): { domain: Domain; score: number; action: string; reasons: string[] } {
  const scores: Array<{ domain: Domain; score: number; reason: string }> = [];
  for (const rule of DOMAIN_RULES) {
    if (rule.pattern.test(text)) scores.push({ domain: rule.domain, score: rule.weight, reason: `matched:${rule.domain}` });
  }
  if (scores.length === 0) return { domain: "chat", score: 1, action: "chat.reply", reasons: ["no_domain_match"] };
  scores.sort((a, b) => b.score - a.score);
  const top = scores[0]!;
  const actions = DOMAIN_ACTIONS[top.domain];
  let action = `${top.domain}.default`;
  let bestActionScore = 0;
  const actionReasons: string[] = [];
  for (const entry of actions) {
    if (entry.pattern.test(text) && entry.weight > bestActionScore) {
      bestActionScore = entry.weight;
      action = entry.action;
      actionReasons.push(`action:${entry.action}`);
    }
  }
  if (bestActionScore === 0) actionReasons.push(`fallback_action:${action}`);
  return { domain: top.domain, score: top.score, action, reasons: [top.reason, ...actionReasons] };
}

function selectSkill(input: DecisionInput, domain: Domain, text: string): { skill: { id: string; reason: string } | null; trace: string } {
  const catalog = input.skills ?? DEFAULT_SKILLS;
  const allowed = input.skillAllowList ? new Set(input.skillAllowList) : null;
  const disabled = new Set(input.disabledSkills ?? []);
  const usable = catalog.filter((skill) => (!allowed || allowed.has(skill.id)) && !disabled.has(skill.id));
  const explicit = /^\/skill\s+([\w-]+)/i.exec(text) ?? /Use the "([^"]+)" skill/i.exec(text);
  if (explicit) {
    const found = usable.find((skill) => skill.id === explicit[1]);
    if (found) return { skill: { id: found.id, reason: "explicit_skill_request" }, trace: "explicit" };
  }
  let best: { skill: SkillDescriptor; score: number; reason: string } | null = null;
  for (const skill of usable) {
    let score = 0;
    const reasons: string[] = [];
    for (const trigger of skill.triggers ?? []) {
      const token = trigger.trim();
      if (!token) continue;
      if (text.toLowerCase().includes(token.toLowerCase())) {
        score += 3;
        reasons.push(`trigger:${token}`);
      }
    }
    if (skill.domains?.includes(domain)) {
      score += 2;
      reasons.push(`domain:${domain}`);
    }
    if (score > 0 && (!best || score > best.score)) best = { skill, score, reason: reasons.join(",") };
  }
  return best ? { skill: { id: best.skill.id, reason: best.reason }, trace: `score:${best.score}` } : { skill: null, trace: "no_skill" };
}

/** Tools of the self-authored CLI skills surface (mirrors apps/api context-builder skill block). */
export const SKILL_TOOL_NAMES: readonly string[] = [
  "skill_list",
  "skill_show",
  "skill_create",
  "skill_test",
  "skill_activate",
  "skill_rollback",
  "skill_run",
  "skill_run_code",
  "skill_save_snippet",
  "skill_list_snippets",
  "skill_delete",
];

const SKILLS_INTENT_PATTERN = /(cli[- ]?(?:навык|прилож)|self-authored|\bskills?\b|скилл|навык)/i;

/** «CLI-приложение / CLI-навык / skill» intent: без доменного правила такие фразы падали в chat (CLI-01). */
export function skillsIntent(text: string): boolean {
  return SKILLS_INTENT_PATTERN.test(text);
}

const COFFEE_CONTEXT_PATTERN = /(?:67coffee|67\s*coffee|6\.7\s*coffee|кофейн|coffee|бариста|десерт|продавц)/i;
const COFFEE_SALES_PATTERN = /(?:продаж|выручк|касс|чек|заказ|аналитик|отч[её]т|статистик|показател)/i;
const COFFEE_QUERY_TOOLS = [
  "coffee_sales_sellers",
  "coffee_timesheet_get",
  "coffee_timesheet_periods",
  "coffee_timesheet_status",
  "http_request",
];

/** «Кофейня/6.7 Coffee» без явного sales-намерения: раньше такие фразы падали в chat (COF-01). */
export function coffeeQueryIntent(text: string): boolean {
  return COFFEE_CONTEXT_PATTERN.test(text);
}

/** Sales-намерение по кофейне (переиспользуется и для не-chat доменов). */
export function coffeeSalesIntent(text: string): boolean {
  return (
    (COFFEE_CONTEXT_PATTERN.test(text) && COFFEE_SALES_PATTERN.test(text)) ||
    /(?:рейтинг|топ|лидер|лучш|сравн|результат)[\s\S]{0,80}(?:продавц|сотрудник|бариста|продаж|выручк|десерт)/i.test(text) ||
    /(?:продавц|сотрудник|бариста)[\s\S]{0,80}(?:продаж|выручк|десерт|касс|чек|карт)/i.test(text) ||
    /(?:продаж|выручк)[\s\S]{0,80}(?:десерт|продавц)/i.test(text)
  );
}

function selectCanonicalTools(
  domain: Domain,
  action: string,
  input: DecisionInput,
): { canonical: string[]; reasons: string[]; packs: string[]; baseTools: string[] } {
  const selectedPacks = resolveToolPacks(domain, action);
  const selected = packTools(selectedPacks);
  const reasons = selectedPacks.map((pack) => `pack:${pack.id}`);
  const baseTools: string[] =
    input.availableTools?.length && input.role !== "employee" && input.role !== "viewer"
      ? [...(BASE_AGENT_TOOLS[input.channel] ?? [])]
      : [];
  const mergeBase = (names: string[]): string[] => {
    const merged = [...names];
    for (const name of baseTools) if (!merged.includes(name)) merged.push(name);
    return merged;
  };
  const add = (name: string, reason: string) => {
    if (!selected.includes(name)) selected.push(name);
    reasons.push(reason);
  };
  if (domain === "chat") {
    if (skillsIntent(input.text)) {
      // CLI-01/D25: «CLI-навык для кофейни» — это создание навыка, а не coffee-tools.
      return {
        canonical: mergeBase([...SKILL_TOOL_NAMES]),
        reasons: ["self_authored_skills_intent", "chat_skills_override"],
        packs: [],
        baseTools: [...baseTools],
      };
    }
    if (coffeeSalesIntent(input.text)) {
      // COF-01: coffee sales/rating questions must not be swallowed by chat mode.
      return {
        canonical: mergeBase(["coffee_sales_sellers", "http_request"]),
        reasons: ["coffee_sales_intent", "pack:finance.coffee.sales.sellers", "pack:web.cross_domain"],
        packs: ["finance.coffee.sales.sellers", "web.cross_domain"],
        baseTools: [...baseTools],
      };
    }
    if (coffeeQueryIntent(input.text)) {
      // COF-01: «покажи кофейню / точки / смены бариста» → coffee tools instead of chat.
      return {
        canonical: mergeBase(COFFEE_QUERY_TOOLS),
        reasons: ["coffee_query_intent", "coffee_tools_override", "pack:web.cross_domain"],
        packs: ["web.cross_domain"],
        baseTools: [...baseTools],
      };
    }
    if (input.mode === "agent") {
      return { canonical: [...baseTools], reasons: ["forced_agent_base_tools"], packs: [], baseTools: [...baseTools] };
    }
    return { canonical: [], reasons: ["chat_mode_no_tools"], packs: [], baseTools: [] };
  }
  if (coffeeSalesIntent(input.text)) {
    // Seller rating/sales questions must not inherit unrelated finance-pack tools
    // (e.g. invoice_add) just because the domain classifier matched "продажа".
    return {
      canonical: mergeBase(["coffee_sales_sellers", "http_request"]),
      reasons: ["coffee_sales_intent", "pack:finance.coffee.sales.sellers", "coffee_sales_http_fallback", "pack:web.cross_domain"],
      packs: ["finance.coffee.sales.sellers", "web.cross_domain"],
      baseTools: [...baseTools],
    };
  }
  if (/https?:\/\/|app\.67coffee|67coffee|\bapi\b/i.test(input.text)) {
    add("http_request", "http_signal_in_other_domain");
    reasons.push("pack:web.cross_domain");
  }
  const packs = selectedPacks.map((pack) => pack.id);
  if (selected.includes("http_request") && domain !== "web") packs.push("web.cross_domain");
  for (const name of matchingDynamicToolNames(input, input.text)) {
    if (!selected.includes(name)) {
      selected.push(name);
      reasons.push(`dynamic:${name}`);
    }
  }
  return { canonical: mergeBase(selected), reasons, packs, baseTools: [...baseTools] };
}

function manifestLookup(name: string, input: DecisionInput): ToolManifestEntry | undefined {
  const staticEntry = DEFAULT_TOOL_MANIFEST.find((tool) => tool.name === name || tool.aliases?.includes(name));
  if (staticEntry) return staticEntry;
  return input.dynamicTools?.find((tool) => tool.name === name || tool.aliases?.includes(name));
}

function matchingDynamicToolNames(input: DecisionInput, text: string): string[] {
  const lower = text.toLowerCase();
  const names: string[] = [];
  for (const tool of input.dynamicTools ?? []) {
    const keywords = [tool.name, ...(tool.aliases ?? []), ...(tool.keywords ?? [])]
      .map((keyword) => keyword.toLowerCase().trim())
      .filter((keyword) => keyword.length >= 3);
    if (!keywords.some((keyword) => lower.includes(keyword))) continue;
    if (!names.includes(tool.name)) names.push(tool.name);
  }
  return names;
}

function resolveAvailableTools(canonical: string[], input: DecisionInput): { allowed: string[]; rejected: string[] } {
  const allowed: string[] = [];
  const rejected: string[] = [];
  const manifest = input.availableTools ? new Set(input.availableTools) : null;
  const max = clampLimit(Number(input.featureFlags?.maxTools ?? 14), 1, 20);
  for (const name of canonical) {
    if (FORBIDDEN_MODEL_TOOLS.has(name)) {
      rejected.push(name);
      continue;
    }
    const entry = manifestLookup(name, input);
    if (!entry) {
      rejected.push(name);
      continue;
    }
    if (input.channel !== "cli" && input.channel !== "cron" && !entry.channels.includes(input.channel)) {
      rejected.push(name);
      continue;
    }
    if (manifest) {
      const resolved = manifest.has(entry.name) ? entry.name : entry.aliases?.find((alias) => manifest.has(alias));
      if (!resolved) {
        rejected.push(name);
        continue;
      }
      if (!allowed.includes(resolved) && allowed.length < max) allowed.push(resolved);
    } else if (!allowed.includes(name) && allowed.length < max) {
      allowed.push(name);
    }
  }
  return { allowed, rejected };
}

function buildMemoryPlan(domain: Domain, action: string, input: DecisionInput): DecisionPlan["memoryPlan"] {
  const read: MemoryReadRequest[] = [
    { scope: "session", limit: 8, strategy: "structured", required: true },
    { scope: "profile", limit: 1, strategy: "structured", required: true },
  ];
  const shouldReadDialogue = (input.historyCount ?? 0) > 12;
  if (shouldReadDialogue) read.push({ scope: "dialogue", limit: 1, strategy: "structured", required: false });
  if (domain === "chat") read.push({ scope: "personal", query: input.text, limit: 3, strategy: "hybrid", required: false });
  const needsPersonal = domain === "memory" || domain === "task" || domain === "reminder" || domain === "finance" || domain === "calendar" || domain === "crm" || domain === "travel" || domain === "documents" || domain === "tgcli";
  if (needsPersonal) read.push({ scope: "personal", query: input.text, limit: 5, strategy: "hybrid", required: false });
  if (input.isGroupChat && (domain === "group" || domain === "memory" || domain === "reminder" || domain === "task" || input.chatId)) {
    read.push({ scope: "group", query: input.text, limit: 5, strategy: "hybrid", required: false });
  }
  if (domain !== "chat" && domain !== "memory") {
    read.push({ scope: "domain", query: input.text, limit: 10, strategy: "structured", required: true });
  }
  const write: MemoryWriteRequest[] = [];
  if (domain === "memory") {
    if (action === "memory.write") write.push({ scope: input.isGroupChat ? "group" : "personal", kind: input.isGroupChat ? "decision" : "preference", requiresApproval: false, dedupeKey: `${input.userId}:${input.sessionId}:${normalizeText(input.text).slice(0, 80)}` });
    if (action === "memory.delete") write.push({ scope: input.isGroupChat ? "group" : "personal", kind: "delete", requiresApproval: true });
  }
  if (domain === "finance" && action === "expense.record") write.push({ scope: "domain", store: "finance", kind: "expense", requiresApproval: false, dedupeKey: `${input.chatId ?? input.userId}:${input.sessionId}` });
  if (domain === "reminder" && (action === "reminder.create" || action === "reminder.schedule")) write.push({ scope: input.isGroupChat ? "group" : "personal", kind: "reminder", requiresApproval: false, dedupeKey: `${input.chatId ?? input.userId}:${input.sessionId}` });
  if (domain === "task" && action === "task.create") write.push({ scope: input.isGroupChat ? "group" : "personal", kind: "task", requiresApproval: false });
  if (domain === "calendar" && action === "calendar.add") write.push({ scope: "domain", store: "calendar", kind: "event", requiresApproval: false });
  return {
    read,
    write,
    budget: {
      recent: 600,
      summary: 180,
      memory: 160,
      structured: 200,
    },
  };
}

export function buildDecisionPlan(input: DecisionInput): DecisionPlan {
  const text = normalizeText(input.text);
  const scored = scoreDomain(text);
  const matchedDynamic = matchingDynamicToolNames(input, text);
  // CLI-01: generic «сделать» can score as task; an explicit CLI-skill request belongs to the chat/skills path.
  const scoredDomain: Domain = scored.domain === "task" && skillsIntent(text) ? "chat" : scored.domain;
  const domain: Domain = scoredDomain === "chat" && matchedDynamic.length > 0 && input.role !== "employee" && input.role !== "viewer" ? "cli" : scoredDomain;
  const action = domain === "cli" && scoredDomain === "chat" ? "cli.invoke" : scored.action;
  const confidence = domain === "chat" ? 0.5 : Math.min(1, scored.score / 10);
  const skillChoice = selectSkill(input, domain, text);
  const canonical = selectCanonicalTools(domain, action, input);
  const disabledTools = new Set(input.disabledSkills ?? []);
  const filteredCanonical = canonical.canonical.filter((name) => {
    const manifest = manifestLookup(name, input);
    return !(manifest?.featureFlag && disabledTools.has(manifest.featureFlag));
  });
  const available = resolveAvailableTools(filteredCanonical, input);
  const memoryPlan = buildMemoryPlan(domain, action, input);
  const requestedMode = input.mode ?? "auto";
  const chatIntentNeedsAgent =
    domain === "chat" && (skillsIntent(text) || coffeeQueryIntent(text) || coffeeSalesIntent(text));
  const mode: "chat" | "agent" =
    requestedMode === "chat"
      ? "chat"
      : requestedMode === "agent"
        ? "agent"
        : chatIntentNeedsAgent
          ? "agent"
          : domain === "chat"
            ? "chat"
            : "agent";
  const approvalRequired = APPROVAL_ACTIONS.has(action) || (filteredCanonical.includes("invoice_set_status") && action === "invoice.pay");
  const approvalReason = approvalRequired ? `action_requires_approval:${action}` : "no_approval_required";
  const planId = `dp_${input.sessionId}_${input.now ?? new Date().toISOString()}`;
  const reasons = [...scored.reasons, `mode:${mode}`, `skill:${skillChoice.trace}`];
  const trace: DecisionTrace = {
    planId,
    routerVersion: DECISION_ROUTER_VERSION,
    channel: input.channel,
    domain,
    domainScores: { [domain]: scored.score },
    ...(skillChoice.skill ? { skillId: skillChoice.skill.id, skillReason: skillChoice.skill.reason } : {}),
    allowedTools: available.allowed,
    rejectedTools: available.rejected,
    toolPacks: canonical.packs,
    baseTools: canonical.baseTools,
    toolSelectionMode: mode === "chat" ? "chat_none" : "base_plus_domain",
    memoryRead: memoryPlan.read,
    memoryWrite: memoryPlan.write,
    approvalRequired,
    approvalReason,
    reasons,
  };
  return {
    planId,
    routerVersion: DECISION_ROUTER_VERSION,
    intent: { domain, action, confidence, reasons: scored.reasons },
    mode,
    skill: skillChoice.skill,
    allowedTools: mode === "chat" ? [] : available.allowed,
    toolset: [...new Set(filteredCanonical.map((name) => manifestLookup(name, input)?.toolset ?? "core"))],
    toolPacks: canonical.packs,
    memoryPlan,
    approval: { required: approvalRequired, ...(approvalRequired ? { action } : {}), reason: approvalReason },
    output: {
      format: mode === "chat" ? "short_text" : domain === "documents" ? "file" : "text",
      maxOutputTokens: mode === "chat" ? 300 : 600,
    },
    trace,
  };
}

export function resolveToolAlias(inputName: string): string | undefined {
  const entry = DEFAULT_TOOL_MANIFEST.find((tool) => tool.name === inputName || tool.aliases?.includes(inputName));
  return entry?.name;
}

/**
 * Short follow-ups ("Багратиона", "почему не отвечаешь") have no tool intent
 * of their own. Keep the previous turn's tool allowlist for such turns so the
 * gateway does not block the tool the model is still expected to call.
 * Admin plans are never widened.
 */
export function inheritFollowUpPlan(plan: DecisionPlan, previous: DecisionPlan | undefined): DecisionPlan {
  if (plan.allowedTools.length > 0 || !previous || previous.allowedTools.length === 0) return plan;
  if (plan.intent.domain === "admin") return plan;
  return {
    ...plan,
    mode: previous.mode,
    allowedTools: [...previous.allowedTools],
    toolset: [...previous.toolset],
    toolPacks: [...previous.toolPacks],
    skill: previous.skill ?? plan.skill,
    trace: {
      ...plan.trace,
      allowedTools: [...previous.allowedTools],
      reasons: [...plan.trace.reasons, "inherited_followup_tools"],
    },
  };
}

export type DecisionRouterMode = "off" | "shadow" | "enforce";

export function decisionRouterMode(env: NodeJS.ProcessEnv = process.env): DecisionRouterMode {
  const raw = (env.GRIHA_DECISION_ROUTER ?? "").trim().toLowerCase();
  if (raw === "off" || raw === "shadow" || raw === "enforce") return raw;
  return "enforce";
}

export function enforceDecisionRouter(env: NodeJS.ProcessEnv = process.env): boolean {
  return decisionRouterMode(env) === "enforce";
}

export function isForbiddenModelTool(name: string): boolean {
  return FORBIDDEN_MODEL_TOOLS.has(name);
}

export function explainDecision(plan: DecisionPlan): string {
  const read = plan.memoryPlan.read.map((item) => `${item.scope}(${item.limit})`).join(", ") || "none";
  const write = plan.memoryPlan.write.map((item) => `${item.scope}:${item.kind ?? "unknown"}`).join(", ") || "none";
  return [
    `domain=${plan.intent.domain} action=${plan.intent.action} mode=${plan.mode}`,
    `skill=${plan.skill?.id ?? "none"} (${plan.skill?.reason ?? "no_skill"})`,
    `packs=${plan.toolPacks.join(",") || "none"}`,
    `tools=${plan.allowedTools.join(",") || "none"}`,
    `memoryRead=${read}`,
    `memoryWrite=${write}`,
    `approval=${plan.approval.required ? plan.approval.reason : "not_required"}`,
  ].join("\n");
}

export function toolManifestFor(name: string): ToolManifestEntry | undefined {
  return DEFAULT_TOOL_MANIFEST.find((entry) => entry.name === name || entry.aliases?.includes(name));
}

export * from "./tool-packs.js";
