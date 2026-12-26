/**
 * Typed fetch client for /api/mini/*.
 */

export class ApiError extends Error {
  status: number;
  code: string;
  details?: Record<string, unknown>;
  constructor(status: number, code: string, details?: Record<string, unknown>) {
    super(code);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export interface Me {
  userId: string;
  firstName?: string;
  lastName?: string;
  username?: string;
  role: "owner";
}

export interface SettingOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface EffectiveSetting {
  id: string;
  group: string;
  label: string;
  description: string;
  type: "toggle" | "segmented";
  risk: "low" | "medium" | "high";
  options?: SettingOption[];
  value: boolean | string;
  defaultValue: boolean | string;
  source: "default" | "chat" | "preset" | "system";
  sourceLabel: string;
  overridden: boolean;
}

export interface ChatSummary {
  chatId: string;
  title: string;
  chatType: string;
  status: "pending" | "active" | "archived" | "disabled";
  visibilityMode: "mentions_only" | "shared_group" | "archive_only";
  presetId: string | null;
  presetTitle: string;
  behaviorSummary: string;
  workspaceId?: string;
  capabilities: { botIsAdmin: boolean; botCanReadAll: boolean };
  updatedAt?: string;
  lastSeenAt?: string;
}

export interface CustomRule {
  id: string;
  text: string;
  kind: string;
  enabled: boolean;
  source?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface MemoryItem {
  id: string;
  chatId: string;
  kind: string;
  text: string;
  status: string;
  owner?: string;
  dueAt?: string;
  confidence: number;
  createdAt: string;
  updatedAt: string;
}

export interface ModerationRule {
  id: string;
  kind: string;
  pattern?: string;
  threshold?: number;
  windowSeconds?: number;
  action: string;
  enabled: boolean;
}

export interface ChatDetail {
  chat: ChatSummary & { scenario?: string };
  revision: string;
  settings: EffectiveSetting[];
  presets: Array<{ id: string; title: string; description: string }>;
  customRules: CustomRule[];
  moderationRules: ModerationRule[];
  memoryItems: MemoryItem[];
  memoryMode: string;
  moderationMode: string;
}

export interface OverviewResponse {
  assistant: { provider: string; model: string; style: Record<string, string>; online: boolean };
  chats: { total: number; active: number; recent: ChatSummary[] };
  counts: { approvals: number; moderation: number; learning: number; handoffs: number; errors: number };
  recentAudit: AuditEntry[];
}

export interface AuditEntry {
  at: string;
  actor: string;
  scope: string;
  targetId?: string;
  action: string;
  before?: unknown;
  after?: unknown;
  source: string;
}

export interface KernelRunSummary {
  runId: string;
  workflowName?: string;
  status: string;
  updatedAt: string;
  error?: string;
  nodeCount: number;
}

export interface KernelActionCenterResponse {
  runs: KernelRunSummary[];
  approvals: Array<{ id: string; action: string; status: string; reason: string; runId: string }>;
  counts: { active: number; waiting: number; pendingApprovals: number };
}

export interface InboxResponse {
  approvals: Array<{
    id: string; action: string; status: string; target?: string; userId: string; chatId?: string; chatTitle?: string;
    args?: Record<string, unknown>; expiresAt?: string; createdAt: string; risk: string;
  }>;
  moderation: Array<{
    id: string; chatId: string; chatTitle?: string; reason: string; userId: string; action: string; status: string; dryRun: boolean; createdAt: string;
  }>;
  learning: Array<{ id: string; title: string; status: string; createdAt: string; summary?: string; reason?: string; risk?: string }>;
  handoffs: Array<{ id: string; chatId: string; chatTitle?: string; reason: string; status: string; assignee?: string; slaDueAt?: string; createdAt: string }>;
}

export interface AssistantState {
  revision: string;
  settings: {
    revision: string;
    provider: string;
    model: string;
    models: { main?: { provider: string; model: string }; vision?: { provider: string; model: string }; learning?: { provider: string; model: string } };
    aclMode: "open" | "closed";
    ownerUserId: string | null;
    profile: string | null;
    style: { tone: string; length: string; language: string; emoji: string; address: string };
    documents: { provider: string; defaultCurrency: string };
    secrets: Record<string, boolean>;
  };
  extended: {
    tools: Record<string, boolean>;
    memoryDefault: string;
    memoryConfirm: boolean;
    approvalsThreshold: string;
    approvalsTtl: number;
    learningCollect: boolean;
    learningAuto: boolean;
    messagesPerMinute: number;
    dailyCost: number;
    redactPii: boolean;
  };
  meta: { tools: Array<{ id: string; label: string; description: string; enabled: boolean }> };
}

export interface Diagnostics {
  ok: boolean;
  configDir: string;
  node: string;
  checks: Array<{ id: string; label: string; ok: boolean; detail?: string }>;
  files: Record<string, boolean>;
  miniApp: { url: string | null; shortName: string; defaultStartapp: string; widgetsBlocked: boolean };
}

export interface InsightResponse {
  period: string;
  chatId?: string;
  metrics: { chats: number; memoryItems: number; moderation: number; handoffs: number; approvals: number };
  byChat: Array<{ chatId: string; title: string; memory: number; moderation: number; handoffs: number }>;
}

export interface WidgetItem {
  id: string;
  title: string;
  description?: string;
  kind?: string;
  status?: string;
  version?: number;
  access?: { mode: string; chatId?: string };
  chatId?: string;
  route?: string;
  previewUrl?: string | null;
  createdAt?: string;
  updatedAt: string;
}

export interface WidgetBlockView {
  type: string;
  id?: string;
  title?: string;
  text?: string;
  level?: number;
  tone?: string;
  columns?: Array<{ key: string; label: string; type?: string }>;
  rows?: Array<Record<string, string | number | boolean | null>>;
  filterBy?: string[];
  pageSize?: number;
  items?: Array<Record<string, unknown>>;
  tabs?: Array<{ label: string; blocks: WidgetBlockView[] }>;
  month?: string;
  weekStartsOn?: number;
  events?: Array<{
    date: string;
    title: string;
    subtitle?: string;
    hours?: number;
    status?: string;
    tone?: string;
    color?: string;
  }>;
}

export interface WidgetActionView {
  id: string;
  label: string;
  variant?: "default" | "secondary" | "destructive";
  confirm?: string;
  permission?: string;
  allowed?: boolean;
}

export interface WidgetView {
  id: string;
  kind: string;
  title: string;
  description?: string;
  version: number;
  updatedAt: string;
  expiresAt?: string;
  blocks: WidgetBlockView[];
  actions: WidgetActionView[];
  access: { mode: string; chatId?: string };
  viewer: { userId: string; isOwner: boolean };
}

export interface IntegrationItem {
  id: string;
  title: string;
  description: string;
  enabled: boolean;
  state: string;
}

export interface MetaResponse {
  presets: Array<{ id: string; title: string; description: string; rules: Array<{ key: string; value: string | boolean }> }>;
  settings: Array<{ id: string; group: string; label: string; description: string; type: string; risk: string; defaultValue: boolean | string; options?: SettingOption[] }>;
  labels: { memoryModes: Record<string, string>; moderationModes: Record<string, string> };
}

export interface SimulationStep { ok: boolean; label: string }

export interface SimulationResult {
  decision: "reply" | "silent" | "archive";
  reason: string;
  steps: SimulationStep[];
  explanation: string;
  usedSettings: Array<{ id: string; value: boolean | string; source: string }>;
}

export interface SimulationInput {
  text: string;
  flags: { mention: boolean; reply: boolean; owner: boolean; bot: boolean; otherMention: boolean; service?: boolean };
}

let sessionToken = "";
let widgetSessionToken = "";
let widgetLaunchToken = "";

export function setWidgetSession(token: string, launchToken = ""): void {
  widgetSessionToken = token;
  widgetLaunchToken = launchToken;
}

export function setApiToken(token: string): void {
  sessionToken = token;
}

export function getApiToken(): string {
  return sessionToken;
}

/**
 * The Pult can be mounted either at the dedicated host root (`/api`) or under
 * a shared Mini App domain path (`/pult`). In the latter case API requests
 * must stay under `/pult/api` so they do not collide with 6.7 Coffee's
 * `/api/mini/*` on the same origin.
 */
function apiPrefix(): string {
  if (typeof window === "undefined") return "/api";
  const match = /^\/(pult|griha)(?:\/|$)/.exec(window.location.pathname);
  return match ? `/${match[1]}/api` : "/api";
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers);
  headers.set("Content-Type", "application/json");
  if (sessionToken) headers.set("Authorization", `Bearer ${sessionToken}`);
  let response: Response;
  try {
    response = await fetch(`${apiPrefix()}/mini${path}`, { ...options, headers });
  } catch {
    throw new ApiError(0, "network_error");
  }
  const text = await response.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  if (!response.ok) {
    const data = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
    const code = typeof data.error === "string" ? data.error : `http_${response.status}`;
    const details = { ...data };
    delete details.ok;
    delete details.error;
    delete details.message;
    throw new ApiError(response.status, code, details);
  }
  return body as T;
}

/** Public widget auth call (no Bearer required; any Telegram user, not owner-only). */
export async function authWidgetSession(initData: string): Promise<{ token: string; expiresAt: string }> {
  const headers = new Headers({ "Content-Type": "application/json" });
  let response: Response;
  try {
    response = await fetch(`${apiPrefix()}/widgets/auth`, { method: "POST", headers, body: JSON.stringify({ initData }) });
  } catch {
    throw new ApiError(0, "network_error");
  }
  const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok || !body || body.ok !== true) {
    const code = typeof body?.error === "string" ? body.error : `http_${response.status}`;
    throw new ApiError(response.status, code);
  }
  return { token: String(body.token), expiresAt: String(body.expiresAt) };
}

async function widgetRequest<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers);
  headers.set("Content-Type", "application/json");
  if (widgetSessionToken) headers.set("Authorization", `Bearer ${widgetSessionToken}`);
  if (widgetLaunchToken) headers.set("X-Widget-Launch-Token", widgetLaunchToken);
  let response: Response;
  try {
    response = await fetch(`${apiPrefix()}/widgets${path}`, { ...options, headers });
  } catch {
    throw new ApiError(0, "network_error");
  }
  const text = await response.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  if (!response.ok) {
    const data = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
    const code = typeof data.error === "string" ? data.error : `http_${response.status}`;
    const details = { ...data };
    delete details.ok;
    delete details.error;
    delete details.message;
    throw new ApiError(response.status, code, details);
  }
  return body as T;
}

export const widgetApi = {
  get: (widgetId: string) => widgetRequest<{ ok: true; widget: WidgetView }>(`/${encodeURIComponent(widgetId)}`),
  refresh: (widgetId: string) =>
    widgetRequest<{ ok: true; widget: WidgetView }>(`/${encodeURIComponent(widgetId)}/refresh`, { method: "POST", body: "{}" }),
  action: (widgetId: string, actionId: string, payload: Record<string, unknown> = {}, idempotencyKey = "") =>
    widgetRequest<{ ok: true; actionId: string; result: unknown; idempotent?: boolean }>(
      `/${encodeURIComponent(widgetId)}/actions/${encodeURIComponent(actionId)}`,
      {
        method: "POST",
        headers: idempotencyKey ? { "Idempotency-Key": idempotencyKey } : undefined,
        body: JSON.stringify({ payload }),
      },
    ),
};

/** Public auth call (no Bearer required). */
export async function authWithTelegram(initData: string): Promise<{ token: string; expiresAt: string; me: Me }> {
  const headers = new Headers({ "Content-Type": "application/json" });
  let response: Response;
  try {
    response = await fetch(`${apiPrefix()}/mini/auth/telegram`, { method: "POST", headers, body: JSON.stringify({ initData }) });
  } catch {
    throw new ApiError(0, "network_error");
  }
  const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok || !body || body.ok !== true) {
    const code = typeof body?.error === "string" ? body.error : `http_${response.status}`;
    throw new ApiError(response.status, code);
  }
  return { token: String(body.token), expiresAt: String(body.expiresAt), me: body.me as Me };
}

export const api = {
  me: () => request<{ ok: true; me: Me }>("/me"),
  meta: () => request<{ ok: true } & MetaResponse>("/meta"),
  overview: () => request<{ ok: true } & OverviewResponse>("/overview"),
  chats: (query = "", status = "all") => {
    const params = new URLSearchParams();
    if (query) params.set("query", query);
    if (status && status !== "all") params.set("status", status);
    const qs = params.toString();
    return request<{ ok: true; chats: ChatSummary[] }>(`/chats${qs ? `?${qs}` : ""}`);
  },
  chat: (chatId: string) => request<{ ok: true; detail: ChatDetail }>(`/chats/${encodeURIComponent(chatId)}`),
  updateChatSettings: (chatId: string, revision: string, changes: Array<{ id: string; value?: unknown; reset?: boolean }>) =>
    request<{ ok: true; changed: string[]; undoToken: string; detail: ChatDetail }>(`/chats/${encodeURIComponent(chatId)}/settings`, {
      method: "PATCH",
      body: JSON.stringify({ revision, changes }),
    }),
  undo: (undoToken: string) =>
    request<{ ok: true; chatId: string; detail: ChatDetail }>("/undo", { method: "POST", body: JSON.stringify({ undoToken }) }),
  previewPreset: (chatId: string, presetId: string) =>
    request<{ ok: true; preset: { id: string; title: string; description: string }; changes: Array<{ id: string; label: string; from: boolean | string; to: boolean | string }>; replacesOverrides: number }>(
      `/chats/${encodeURIComponent(chatId)}/preset/preview`,
      { method: "POST", body: JSON.stringify({ presetId }) },
    ),
  applyPreset: (chatId: string, presetId: string, revision: string) =>
    request<{ ok: true; detail: ChatDetail }>(`/chats/${encodeURIComponent(chatId)}/preset`, {
      method: "POST",
      body: JSON.stringify({ presetId, revision }),
    }),
  simulate: (chatId: string, input: SimulationInput) =>
    request<{ ok: true } & SimulationResult>(`/chats/${encodeURIComponent(chatId)}/simulate`, { method: "POST", body: JSON.stringify(input) }),
  addCustomRule: (chatId: string, text: string, kind = "soft") =>
    request<{ ok: true; rule: CustomRule }>(`/chats/${encodeURIComponent(chatId)}/rules`, { method: "POST", body: JSON.stringify({ text, kind }) }),
  updateCustomRule: (chatId: string, ruleId: string, patch: { text?: string; enabled?: boolean }) =>
    request<{ ok: true; rule: CustomRule }>(`/chats/${encodeURIComponent(chatId)}/rules/${encodeURIComponent(ruleId)}`, { method: "PATCH", body: JSON.stringify(patch) }),
  deleteCustomRule: (chatId: string, ruleId: string) =>
    request<{ ok: true }>(`/chats/${encodeURIComponent(chatId)}/rules/${encodeURIComponent(ruleId)}`, { method: "DELETE" }),
  inbox: () => request<{ ok: true; inbox: InboxResponse }>("/inbox"),
  actionCenter: () => request<{ ok: true } & KernelActionCenterResponse>("/action-center"),
  kernelRunAction: (runId: string, action: "pause" | "resume" | "cancel") =>
    request<{ ok: true; run: KernelRunSummary | null }>(`/runs/${encodeURIComponent(runId)}/${action}`, { method: "POST", body: "{}" }),
  approvalDecision: (id: string, decision: "approve" | "deny") =>
    request<{ ok: true; status: string }>(`/approvals/${encodeURIComponent(id)}/decision`, { method: "POST", body: JSON.stringify({ decision }) }),
  moderationDecision: (id: string, decision: "approve" | "reject") =>
    request<{ ok: true; status: string; dryRun: boolean; executed: false }>(`/moderation/${encodeURIComponent(id)}/decision`, { method: "POST", body: JSON.stringify({ decision }) }),
  learningDecision: (id: string, decision: "approve" | "reject") =>
    request<{ ok: true }>(`/learning/${encodeURIComponent(id)}/decision`, { method: "POST", body: JSON.stringify({ decision }) }),
  handoffAction: (id: string, action: "assign" | "close") =>
    request<{ ok: true; status: string }>(`/handoffs/${encodeURIComponent(id)}/action`, { method: "POST", body: JSON.stringify({ action }) }),
  memory: (filter: { chatId?: string; kind?: string; status?: string } = {}) => {
    const params = new URLSearchParams();
    if (filter.chatId) params.set("chatId", filter.chatId);
    if (filter.kind && filter.kind !== "all") params.set("kind", filter.kind);
    if (filter.status) params.set("status", filter.status);
    const qs = params.toString();
    return request<{ ok: true; items: MemoryItem[] }>(`/memory${qs ? `?${qs}` : ""}`);
  },
  updateMemoryStatus: (id: string, status: string) =>
    request<{ ok: true; item: MemoryItem }>(`/memory/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ status }) }),
  deleteMemory: (id: string) =>
    request<{ ok: true }>(`/memory/${encodeURIComponent(id)}`, { method: "DELETE" }),
  insights: (chatId?: string, period = "24h") => {
    const params = new URLSearchParams({ period });
    if (chatId) params.set("chatId", chatId);
    return request<{ ok: true; insights: InsightResponse }>(`/insights?${params.toString()}`);
  },
  assistant: () => request<{ ok: true; assistant: AssistantState }>("/assistant"),
  updateAssistant: (revision: string, patch: Record<string, unknown>) =>
    request<{ ok: true; assistant: AssistantState; changed: string[]; requiresRestart: boolean }>("/assistant", {
      method: "PATCH",
      body: JSON.stringify({ revision, patch }),
    }),
  widgets: () => request<{ ok: true; widgets: WidgetItem[] }>("/widgets"),
  createWidget: (title: string, description?: string) =>
    request<{ ok: true; widget: WidgetItem }>("/widgets", { method: "POST", body: JSON.stringify({ title, ...(description ? { description } : {}) }) }),
  deleteWidget: (id: string) => request<{ ok: true }>(`/widgets/${encodeURIComponent(id)}`, { method: "DELETE" }),
  integrations: () => request<{ ok: true; integrations: IntegrationItem[] }>("/integrations"),
  toggleIntegration: (id: string, enabled: boolean) =>
    request<{ ok: true; integration: IntegrationItem }>(`/integrations/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ enabled }) }),
  diagnostics: () => request<{ ok: true; diagnostics: Diagnostics }>("/diagnostics"),
  audit: (limit = 100) => request<{ ok: true; entries: AuditEntry[] }>(`/audit?limit=${limit}`),
};
