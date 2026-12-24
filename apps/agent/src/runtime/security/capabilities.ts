/**
 * Capability-scoped session authorization (Griha 3.0).
 *
 * Delegation only narrows scopes; it can never widen a grant. Tool handlers
 * check scopes in the executor (hiding a tool from listings is not auth).
 */
export const CAPABILITIES = [
  "chat:read",
  "chat:send",
  "docs:ingest",
  "report:render",
  "learning:approve",
  "system:update",
  "fleet:operate",
  "mcp:call",
  "tools:read",
  "tools:write",
  "tools:exec",
] as const;

export type Capability = (typeof CAPABILITIES)[number];

export type RuntimeMode = "untrusted" | "read" | "standard" | "supervised" | "full";

const MODE_SCOPES: Readonly<Record<RuntimeMode, readonly Capability[]>> = {
  untrusted: ["chat:read", "tools:read"],
  read: ["chat:read", "tools:read"],
  standard: [
    "chat:read",
    "chat:send",
    "docs:ingest",
    "report:render",
    "system:update",
    "tools:read",
    "tools:write",
    "mcp:call",
  ],
  supervised: [
    "chat:read",
    "chat:send",
    "docs:ingest",
    "report:render",
    "learning:approve",
    "system:update",
    "tools:read",
    "tools:write",
    "mcp:call",
  ],
  full: [...CAPABILITIES],
};

export function scopesForMode(mode: RuntimeMode): Capability[] {
  return [...MODE_SCOPES[mode]];
}

/** Intersection of a grant with requested scopes (narrowing only). */
export function narrowScopes(granted: readonly Capability[], requested: readonly Capability[]): Capability[] {
  const set = new Set(granted);
  return requested.filter((scope) => set.has(scope));
}

/** Intersection with a mode ceiling (never widens). */
export function clampToMode(granted: readonly Capability[], ceiling: RuntimeMode): Capability[] {
  const allowed = new Set(MODE_SCOPES[ceiling]);
  return granted.filter((scope) => allowed.has(scope));
}

export function hasScope(granted: readonly Capability[], required: Capability): boolean {
  return granted.includes(required);
}

export interface ToolCapabilityRequirement {
  capability: Capability;
  write?: boolean;
}

const CLI_TOOL_CAPABILITY: Readonly<Record<string, Capability>> = {
  cli_tools_list: "tools:read",
  cli_tool_describe: "tools:read",
  cli_install_prepare: "tools:write",
  cli_tool_config: "tools:write",
  cli_tool_update: "tools:write",
  cli_tool_disable: "tools:write",
  cli_install_apply: "tools:exec",
  cli_tool_inspect: "tools:exec",
  cli_tool_register: "tools:exec",
  cli_tool_rollback: "tools:exec",
  cli_tool_remove: "tools:exec",
  cli_tool_enable: "tools:exec",
  cli_tool_call: "tools:exec",
};

const TOOL_CAPABILITY: Readonly<Record<string, Capability>> = {
  bash: "tools:exec",
  powershell: "tools:exec",
  execute_code: "tools:exec",
  edit: "tools:write",
  write: "tools:write",
  read: "tools:read",
  grep: "tools:read",
  find: "tools:read",
  ls: "tools:read",
  http_request: "tools:write",
  tgcli_status: "tools:read",
  tgcli_chats: "tools:read",
  tgcli_messages: "tools:read",
  tgcli_search: "tools:read",
  tgcli_auth_start: "tools:write",
  tgcli_auth_code: "tools:write",
  tgcli_auth_password: "tools:write",
  tgcli_logout: "tools:write",
  tgcli_send: "chat:send",
  send_file: "chat:send",
  generate_report: "report:render",
  generate_presentation: "report:render",
  export_expenses_excel: "report:render",
  export_excel: "report:render",
  system_update: "system:update",
  cleaning_check: "docs:ingest",
   cleaning_retention: "docs:ingest",
   coffee_timesheet_propose_change: "tools:write",
   coffee_timesheet_withdraw_proposal: "tools:write",
   approve_skill_proposal: "learning:approve",
  reject_skill_proposal: "learning:approve",
  rollback_skill: "learning:approve",
};

/** Capability required by a tool; unknown tools default to tools:read. */
export function capabilityForTool(toolName: string): Capability {
  if (toolName.startsWith("cli_")) return CLI_TOOL_CAPABILITY[toolName] ?? "tools:exec";
  return TOOL_CAPABILITY[toolName] ?? "tools:read";
}

const sessionScopes = new Map<string, Capability[]>();

export function setSessionScopes(sessionId: string, scopes: readonly Capability[]): void {
  sessionScopes.set(sessionId, [...scopes]);
}

export function getSessionScopes(sessionId: string): Capability[] | undefined {
  const scopes = sessionScopes.get(sessionId);
  return scopes ? [...scopes] : undefined;
}

export function clearSessionScopes(sessionId: string): void {
  sessionScopes.delete(sessionId);
}

export interface CapabilityDecision {
  allow: boolean;
  reason?: string;
}

/** Enforce a session's scopes for a tool call. */
export function evaluateToolCapability(
  toolName: string,
  scopes: readonly Capability[],
): CapabilityDecision {
  const required = capabilityForTool(toolName);
  if (hasScope(scopes, required)) return { allow: true };
  return {
    allow: false,
    reason: `missing capability ${required} for tool ${toolName}`,
  };
}
