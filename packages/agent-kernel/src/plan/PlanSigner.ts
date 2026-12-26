import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { canonicalizeJson } from "@griha/secretary-core";
import type { DecisionPlan, PlanValidationResult } from "../contracts/plan.js";
import { decisionPlanSchema } from "../contracts/plan.js";
import { parseActorContext, type ActorContext } from "../contracts/actor.js";

export const KERNEL_PLAN_VERSION = "kp-1";

export interface SigningOptions {
  readonly secret?: string | Buffer;
  readonly now?: () => Date;
  readonly clockSkewMs?: number;
}

export function stableHash(value: unknown): string {
  return createHash("sha256").update(canonicalizeJson(value)).digest("hex");
}

function withoutHash(plan: Omit<DecisionPlan, "planHash"> | DecisionPlan): Omit<DecisionPlan, "planHash"> {
  if ("planHash" in plan) {
    const { planHash: _ignored, ...rest } = plan;
    return rest;
  }
  return plan;
}

export function hashPlan(plan: Omit<DecisionPlan, "planHash"> | DecisionPlan, secret?: string | Buffer): string {
  const payload = canonicalizeJson(withoutHash(plan));
  return secret ? createHmac("sha256", secret).update(payload).digest("hex") : createHash("sha256").update(payload).digest("hex");
}

export function signPlan(plan: Omit<DecisionPlan, "planHash">, secret?: string | Buffer): DecisionPlan {
  if (plan.planId.trim().length === 0) throw new Error("plan_id_required");
  if (plan.expiresAt <= plan.createdAt) throw new Error("plan_expiry_invalid");
  const full = { ...plan } as DecisionPlan;
  return { ...plan, planHash: hashPlan(full, secret) };
}

export class PlanSigner {
  constructor(private readonly options: SigningOptions = {}) {}

  hash(plan: Omit<DecisionPlan, "planHash"> | DecisionPlan): string {
    return hashPlan(plan, this.options.secret);
  }

  sign(plan: Omit<DecisionPlan, "planHash">): DecisionPlan {
    return signPlan(plan, this.options.secret);
  }

  validate(plan: unknown, expectedActor?: ActorContext): PlanValidationResult {
    const parsed = decisionPlanSchema.safeParse(plan);
    if (!parsed.success) {
      return { ok: false, error: { code: "invalid_schema", message: parsed.error.message } };
    }
    const candidate = parsed.data as unknown as DecisionPlan;
    if (candidate.planVersion !== KERNEL_PLAN_VERSION) {
      return { ok: false, error: { code: "unsupported_version", message: `unsupported plan version: ${candidate.planVersion}` } };
    }
    const expectedHash = this.hash(candidate);
    const actual = Buffer.from(candidate.planHash, "hex");
    const expected = Buffer.from(expectedHash, "hex");
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
      return { ok: false, error: { code: "invalid_hash", message: "plan hash mismatch" } };
    }
    const now = (this.options.now ?? (() => new Date()))().getTime();
    const skew = Math.max(0, Math.min(300_000, this.options.clockSkewMs ?? 0));
    if (Date.parse(candidate.expiresAt) + skew < now) {
      return { ok: false, error: { code: "expired", message: "plan expired" } };
    }
    if (expectedActor) {
      const actor = parseActorContext(candidate.actor);
      if (
        actor.tenantId !== expectedActor.tenantId ||
        actor.userId !== expectedActor.userId ||
        actor.channel !== expectedActor.channel ||
        actor.role !== expectedActor.role
      ) {
        return { ok: false, error: { code: "actor_mismatch", message: "plan actor does not match execution actor" } };
      }
    }
    return { ok: true };
  }

  assertValid(plan: unknown, expectedActor?: ActorContext): DecisionPlan {
    const result = this.validate(plan, expectedActor);
    if (!result.ok) throw new PlanError(result.error.code, result.error.message);
    return plan as DecisionPlan;
  }
}

export class PlanError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "PlanError";
  }
}
