export type ObsLevel = "debug" | "info" | "warn" | "error";

export interface ObsEvent {
  ts: string; // ISO
  level: ObsLevel;
  component: string; // e.g. "telegram.bot", "report.render"
  event: string; // e.g. "polling.started", "gate.block"
  correlationId?: string;
  chatId?: string;
  threadId?: string;
  userId?: string;
  messageId?: number;
  updateId?: number;
  sessionKey?: string;
  traceId?: string;
  planId?: string;
  runId?: string;
  nodeId?: string;
  artifactId?: string;
  durationMs?: number;
  ok?: boolean;
  code?: string; // машинный код ошибки/логики
  data?: Record<string, unknown>; // уже redact-нутый
}

export type KernelObsEvent =
  | "plan.created"
  | "plan.validated"
  | "plan.failed"
  | "node.started"
  | "node.succeeded"
  | "node.failed"
  | "node.waiting"
  | "artifact.created"
  | "artifact.deleted"
  | "run.created"
  | "run.running"
  | "run.waiting"
  | "run.succeeded"
  | "run.failed"
  | "run.cancelled"
  | "run.dead_letter"
  | "effect.claimed"
  | "effect.committed"
  | "effect.failed"
  | "approval.requested"
  | "approval.decided"
  | "memory.proposed"
  | "memory.activated";

export interface ObsSink {
  write(event: ObsEvent): void | Promise<void>;
}
