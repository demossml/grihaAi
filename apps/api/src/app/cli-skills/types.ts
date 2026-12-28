export interface SkillScopeContext {
  tenantId: string;
  userId: string;
  role?: string;
  workspaceId?: string;
}

export type SkillCallKind = "call" | "search" | "describe" | "step_lookup" | "step_record" | "snippet";

export interface SkillBrokerCall {
  type: "call";
  requestId: string;
  kind: SkillCallKind;
  skill?: string;
  operation?: string;
  args?: Record<string, unknown>;
  query?: string;
  target?: string;
  name?: string;
  value?: unknown;
  snippet?: string;
  input?: Record<string, unknown>;
}

export interface SkillBrokerResponse {
  type: "response";
  requestId: string;
  ok: boolean;
  result?: unknown;
  error?: string;
  errorCode?: string;
  message?: string;
}

export interface SkillProgramResultMessage {
  type: "result";
  ok: boolean;
  value?: unknown;
  logs?: string[];
  error?: string;
  errorCode?: string;
}
