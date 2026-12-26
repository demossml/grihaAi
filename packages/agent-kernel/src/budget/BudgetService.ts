import { randomUUID } from "node:crypto";
import type { CostEstimate } from "./CostModel.js";

export type BudgetReservationStatus = "reserved" | "settled" | "released";

export interface BudgetReservation {
  readonly reservationId: string;
  readonly runId: string;
  readonly tenantId: string;
  readonly userId?: string;
  readonly conversationId?: string;
  readonly scope: "run" | "conversation" | "personal" | "tenant";
  readonly units: number;
  readonly amountUsd: number;
  readonly status: BudgetReservationStatus;
  readonly createdAt: string;
  readonly expiresAt: string;
}

export interface BudgetPersistence {
  create(reservation: BudgetReservation): BudgetReservation | "exists" | Promise<BudgetReservation | "exists">;
  get(reservationId: string): BudgetReservation | null | Promise<BudgetReservation | null>;
  update(reservationId: string, patch: Partial<BudgetReservation>): BudgetReservation | null | Promise<BudgetReservation | null>;
  listActive(nowIso: string): BudgetReservation[] | Promise<BudgetReservation[]>;
}

export interface BudgetLimits {
  readonly maxUnitsPerRun?: number;
  readonly maxCostUsdPerRun?: number;
  readonly maxUnitsPerDay?: number;
  readonly maxCostUsdPerDay?: number;
}

export type BudgetDecision =
  | { readonly allowed: true; readonly reservation: BudgetReservation }
  | { readonly allowed: false; readonly code: "budget_exceeded" | "hard_cap_exceeded"; readonly message: string; readonly remainingUnits?: number; readonly remainingCostUsd?: number };

export class MemoryBudgetPersistence implements BudgetPersistence {
  private readonly reservations = new Map<string, BudgetReservation>();

  create(reservation: BudgetReservation): BudgetReservation | "exists" {
    if (this.reservations.has(reservation.reservationId)) return "exists";
    this.reservations.set(reservation.reservationId, reservation);
    return reservation;
  }

  get(reservationId: string): BudgetReservation | null {
    return this.reservations.get(reservationId) ?? null;
  }

  update(reservationId: string, patch: Partial<BudgetReservation>): BudgetReservation | null {
    const current = this.reservations.get(reservationId);
    if (!current) return null;
    const next = { ...current, ...patch } as BudgetReservation;
    this.reservations.set(reservationId, next);
    return next;
  }

  listActive(nowIso: string): BudgetReservation[] {
    const now = Date.parse(nowIso);
    return [...this.reservations.values()].filter((item) => item.status === "reserved" && Date.parse(item.expiresAt) > now);
  }

  clear(): void {
    this.reservations.clear();
  }
}

export class BudgetService {
  private readonly persistence: BudgetPersistence;
  private readonly now: () => Date;
  private readonly newId: () => string;
  private readonly limits: BudgetLimits;

  constructor(options: {
    readonly persistence?: BudgetPersistence;
    readonly now?: () => Date;
    readonly newId?: () => string;
    readonly limits?: BudgetLimits;
  } = {}) {
    this.persistence = options.persistence ?? new MemoryBudgetPersistence();
    this.now = options.now ?? (() => new Date());
    this.newId = options.newId ?? (() => `br_${randomUUID()}`);
    this.limits = options.limits ?? {};
  }

  async reserve(input: {
    readonly runId: string;
    readonly tenantId: string;
    readonly userId?: string;
    readonly conversationId?: string;
    readonly scope?: BudgetReservation["scope"];
    readonly units: number;
    readonly amountUsd?: number;
    readonly ttlMs?: number;
  }): Promise<BudgetDecision> {
    const units = Math.max(0, Math.ceil(input.units));
    const amountUsd = Math.max(0, input.amountUsd ?? 0);
    if (units === 0 && amountUsd === 0) {
      const empty: BudgetReservation = {
        reservationId: this.newId(),
        runId: input.runId,
        tenantId: input.tenantId,
        ...(input.userId ? { userId: input.userId } : {}),
        ...(input.conversationId ? { conversationId: input.conversationId } : {}),
        scope: input.scope ?? "run",
        units,
        amountUsd,
        status: "reserved",
        createdAt: this.now().toISOString(),
        expiresAt: new Date(this.now().getTime() + (input.ttlMs ?? 300_000)).toISOString(),
      };
      await this.persistence.create(empty);
      return { allowed: true, reservation: empty };
    }
    const active = (await this.persistence.listActive(this.now().toISOString())).filter((item) => item.tenantId === input.tenantId);
    const usedUnits = active.reduce((sum, item) => sum + item.units, 0);
    const usedCost = active.reduce((sum, item) => sum + item.amountUsd, 0);
    const runUnits = active.filter((item) => item.runId === input.runId).reduce((sum, item) => sum + item.units, 0);
    const runCost = active.filter((item) => item.runId === input.runId).reduce((sum, item) => sum + item.amountUsd, 0);
    const maxUnitsPerRun = this.limits.maxUnitsPerRun ?? Number.POSITIVE_INFINITY;
    const maxCostPerRun = this.limits.maxCostUsdPerRun ?? Number.POSITIVE_INFINITY;
    const maxUnitsPerDay = this.limits.maxUnitsPerDay ?? Number.POSITIVE_INFINITY;
    const maxCostPerDay = this.limits.maxCostUsdPerDay ?? Number.POSITIVE_INFINITY;
    if (runUnits + units > maxUnitsPerRun || runCost + amountUsd > maxCostPerRun) {
      return { allowed: false, code: "budget_exceeded", message: "run budget exceeded", remainingUnits: Math.max(0, maxUnitsPerRun - runUnits), remainingCostUsd: Math.max(0, maxCostPerRun - runCost) };
    }
    if (usedUnits + units > maxUnitsPerDay || usedCost + amountUsd > maxCostPerDay) {
      return { allowed: false, code: "budget_exceeded", message: "daily budget exceeded", remainingUnits: Math.max(0, maxUnitsPerDay - usedUnits), remainingCostUsd: Math.max(0, maxCostPerDay - usedCost) };
    }
    const createdAt = this.now();
    const reservation: BudgetReservation = {
      reservationId: this.newId(),
      runId: input.runId,
      tenantId: input.tenantId,
      ...(input.userId ? { userId: input.userId } : {}),
      ...(input.conversationId ? { conversationId: input.conversationId } : {}),
      scope: input.scope ?? "run",
      units,
      amountUsd,
      status: "reserved",
      createdAt: createdAt.toISOString(),
      expiresAt: new Date(createdAt.getTime() + (input.ttlMs ?? 300_000)).toISOString(),
    };
    const created = await this.persistence.create(reservation);
    if (created === "exists") return { allowed: false, code: "budget_exceeded", message: "duplicate reservation" };
    return { allowed: true, reservation: created };
  }

  async settle(reservationId: string, usage: CostEstimate | { readonly units: number; readonly amountUsd: number }): Promise<BudgetReservation | null> {
    const updated = await this.persistence.update(reservationId, { status: "settled" });
    void usage;
    return updated;
  }

  async release(reservationId: string): Promise<BudgetReservation | null> {
    return this.persistence.update(reservationId, { status: "released" });
  }

  async get(reservationId: string): Promise<BudgetReservation | null> {
    return this.persistence.get(reservationId);
  }
}

export function hardCapDecision(estimate: CostEstimate, maxCostUsd: number): { ok: boolean; message?: string } {
  if (estimate.estimated && estimate.costUsd > maxCostUsd) {
    return { ok: false, message: "estimated_cost_exceeds_hard_cap" };
  }
  if (estimate.costUsd > maxCostUsd) return { ok: false, message: "cost_exceeds_hard_cap" };
  return { ok: true };
}
