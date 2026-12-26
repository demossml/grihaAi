export interface VerificationContext {
  readonly tenantId: string;
  readonly userId: string;
  readonly planHash?: string;
  readonly output: unknown;
  readonly approvedMutations?: readonly string[];
  readonly effects?: readonly { readonly toolName: string; readonly sideEffect: string; readonly status: string }[];
  readonly budget?: { readonly usedCostUsd: number; readonly maxCostUsd: number };
  readonly expectedSchemaRequired?: readonly string[];
}

export interface InvariantDefinition {
  readonly id: string;
  readonly description: string;
  check(context: VerificationContext): { readonly ok: boolean; readonly message?: string };
}

export const DEFAULT_INVARIANTS: readonly InvariantDefinition[] = [
  {
    id: "tenant_identity",
    description: "Tenant and user must be present",
    check: (context) => ({ ok: context.tenantId.length > 0 && context.userId.length > 0, ...(context.tenantId.length === 0 ? { message: "missing_tenant" } : {}) }),
  },
  {
    id: "non_empty_output",
    description: "Output must not be null or undefined",
    check: (context) => ({ ok: context.output !== undefined && context.output !== null, ...(context.output === undefined || context.output === null ? { message: "empty_output" } : {}) }),
  },
  {
    id: "budget_within_cap",
    description: "Used cost must not exceed plan cap",
    check: (context) => {
      if (!context.budget) return { ok: true };
      return { ok: context.budget.usedCostUsd <= context.budget.maxCostUsd, ...(context.budget.usedCostUsd > context.budget.maxCostUsd ? { message: "budget_exceeded" } : {}) };
    },
  },
  {
    id: "approved_mutations",
    description: "Every committed mutation must be approved when required",
    check: (context) => {
      const committed = (context.effects ?? []).filter((effect) => effect.status === "committed" && effect.sideEffect !== "none");
      if (committed.length === 0) return { ok: true };
      const approved = new Set(context.approvedMutations ?? []);
      const missing = committed.filter((effect) => effect.sideEffect !== "local" && !approved.has(effect.toolName));
      return { ok: missing.length === 0, ...(missing.length > 0 ? { message: `unapproved_mutations:${missing.map((item) => item.toolName).join(",")}` } : {}) };
    },
  },
  {
    id: "schema_required",
    description: "Required output fields must exist",
    check: (context) => {
      const required = context.expectedSchemaRequired ?? [];
      if (required.length === 0) return { ok: true };
      if (!context.output || typeof context.output !== "object" || Array.isArray(context.output)) return { ok: false, message: "output_not_object" };
      const output = context.output;
      const missing = required.filter((key) => !(key in output));
      return { ok: missing.length === 0, ...(missing.length > 0 ? { message: `missing_fields:${missing.join(",")}` } : {}) };
    },
  },
];
