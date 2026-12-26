export type SubagentRole = "researcher" | "analyst" | "operator" | "reviewer" | "executor" | "memory-curator";

export interface SubagentSpec {
  readonly role: SubagentRole;
  readonly systemInstructions: string;
  readonly allowedToolPacks: readonly string[];
  readonly allowedScopes: readonly string[];
  readonly maxDepth: number;
  readonly maxTokens: number;
  readonly maxWallMs: number;
  readonly outputSchema: Record<string, unknown>;
  readonly allowedArtifactTypes: readonly string[];
}

export const SUBAGENT_SPECS: Readonly<Record<SubagentRole, SubagentSpec>> = {
  researcher: {
    role: "researcher",
    systemInstructions: "Find facts, cite sources, never mutate state.",
    allowedToolPacks: ["web.search", "web.fetch", "web.http", "knowledge.read", "memory.read"],
    allowedScopes: ["tools:read", "memory:read", "artifacts:read", "artifacts:write", "browser:read"],
    maxDepth: 1,
    maxTokens: 8_000,
    maxWallMs: 120_000,
    outputSchema: { type: "object", properties: { answer: { type: "string" }, evidence: { type: "array" } }, required: ["answer"] },
    allowedArtifactTypes: ["text", "json", "web_page", "screenshot_redacted"],
  },
  analyst: {
    role: "analyst",
    systemInstructions: "Analyze data, validate numbers, produce structured findings.",
    allowedToolPacks: ["web.search", "web.fetch", "knowledge.read", "memory.read", "documents.report"],
    allowedScopes: ["tools:read", "memory:read", "artifacts:read", "artifacts:write"],
    maxDepth: 1,
    maxTokens: 12_000,
    maxWallMs: 180_000,
    outputSchema: { type: "object", properties: { answer: { type: "string" }, findings: { type: "array" } }, required: ["answer"] },
    allowedArtifactTypes: ["text", "json", "table", "report"],
  },
  operator: {
    role: "operator",
    systemInstructions: "Prepare operational actions; request approval for mutations.",
    allowedToolPacks: ["task.create", "reminder.create", "calendar.add", "workflow.all"],
    allowedScopes: ["tools:read", "tools:write", "chat:read", "artifacts:read", "artifacts:write"],
    maxDepth: 1,
    maxTokens: 10_000,
    maxWallMs: 120_000,
    outputSchema: { type: "object", properties: { answer: { type: "string" }, actions: { type: "array" } }, required: ["answer"] },
    allowedArtifactTypes: ["text", "json"],
  },
  reviewer: {
    role: "reviewer",
    systemInstructions: "Independently verify results and report defects; never mutate.",
    allowedToolPacks: ["memory.read"],
    allowedScopes: ["tools:read", "memory:read", "artifacts:read", "runs:read"],
    maxDepth: 1,
    maxTokens: 8_000,
    maxWallMs: 90_000,
    outputSchema: { type: "object", properties: { answer: { type: "string" }, passed: { type: "boolean" } }, required: ["answer", "passed"] },
    allowedArtifactTypes: ["text", "json"],
  },
  executor: {
    role: "executor",
    systemInstructions: "Execute an approved plan; respect idempotency and budgets.",
    allowedToolPacks: ["task.create", "reminder.create", "calendar.add", "workflow.all", "http.request"],
    allowedScopes: ["tools:read", "tools:write", "runs:write", "artifacts:read", "artifacts:write"],
    maxDepth: 2,
    maxTokens: 16_000,
    maxWallMs: 300_000,
    outputSchema: { type: "object", properties: { answer: { type: "string" }, completed: { type: "array" } }, required: ["answer"] },
    allowedArtifactTypes: ["text", "json", "file"],
  },
  "memory-curator": {
    role: "memory-curator",
    systemInstructions: "Propose memory updates; only low-risk preferences may activate automatically.",
    allowedToolPacks: ["memory.read"],
    allowedScopes: ["memory:read", "memory:write", "artifacts:read"],
    maxDepth: 1,
    maxTokens: 6_000,
    maxWallMs: 60_000,
    outputSchema: { type: "object", properties: { answer: { type: "string" }, proposals: { type: "array" } }, required: ["answer"] },
    allowedArtifactTypes: ["text", "json"],
  },
};

export function getSubagentSpec(role: string): SubagentSpec | undefined {
  return SUBAGENT_SPECS[role as SubagentRole];
}
