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

export interface BudgetLimits {
  readonly maxUnitsPerRun?: number;
  readonly maxCostUsdPerRun?: number;
  readonly maxUnitsPerDay?: number;
  readonly maxCostUsdPerDay?: number;
}

export interface BudgetAtomicReserveInput {
  readonly reservation: BudgetReservation;
  readonly limits: BudgetLimits;
  readonly nowIso: string;
  readonly dayStartIso: string;
}

export type BudgetAtomicReserveResult =
  | { readonly ok: true; readonly reservation: BudgetReservation }
  | { readonly ok: false; readonly code: "budget_exceeded" | "duplicate"; readonly message: string; readonly remainingUnits?: number; readonly remainingCostUsd?: number };

export interface BudgetPersistence {
  create(reservation: BudgetReservation): BudgetReservation | "exists" | Promise<BudgetReservation | "exists">;
  get(reservationId: string): BudgetReservation | null | Promise<BudgetReservation | null>;
  update(reservationId: string, patch: Partial<BudgetReservation>): BudgetReservation | null | Promise<BudgetReservation | null>;
  listActive(nowIso: string): BudgetReservation[] | Promise<BudgetReservation[]>;
  listForPeriod?(dayStartIso: string, nowIso: string): BudgetReservation[] | Promise<BudgetReservation[]>;
  reserveAtomic?(input: BudgetAtomicReserveInput): BudgetAtomicReserveResult | Promise<BudgetAtomicReserveResult>;
}

export type BudgetDecision =
  | { readonly allowed: true; readonly reservation: BudgetReservation }
  | { readonly allowed: false; readonly code: "budget_exceeded" | "hard_cap_exceeded"; readonly message: string; readonly remainingUnits?: number; readonly remainingCostUsd?: number };

export function evaluateBudgetReservation(rows: readonly BudgetReservation[], reservation: BudgetReservation, limits: BudgetLimits): BudgetDecision | null {
  const relevant = rows.filter((item) => item.tenantId === reservation.tenantId);
  const usedUnits = relevant.reduce((sum, item) => sum + item.units, 0);
  const usedCost = relevant.reduce((sum, item) => sum + item.amountUsd, 0);
  const runUnits = relevant.filter((item) => item.runId === reservation.runId).reduce((sum, item) => sum + item.units, 0);
  const runCost = relevant.filter((item) => item.runId === reservation.runId).reduce((sum, item) => sum + item.amountUsd, 0);
  const maxUnitsPerRun = limits.maxUnitsPerRun ?? Number.POSITIVE_INFINITY;
  const maxCostPerRun = limits.maxCostUsdPerRun ?? Number.POSITIVE_INFINITY;
  const maxUnitsPerDay = limits.maxUnitsPerDay ?? Number.POSITIVE_INFINITY;
  const maxCostPerDay = limits.maxCostUsdPerDay ?? Number.POSITIVE_INFINITY;
  if (runUnits + reservation.units > maxUnitsPerRun || runCost + reservation.amountUsd > maxCostPerRun) {
    return { allowed: false, code: "budget_exceeded", message: "run budget exceeded", remainingUnits: Math.max(0, maxUnitsPerRun - runUnits), remainingCostUsd: Math.max(0, maxCostPerRun - runCost) };
  }
  if (usedUnits + reservation.units > maxUnitsPerDay || usedCost + reservation.amountUsd > maxCostPerDay) {
    return { allowed: false, code: "budget_exceeded", message: "daily budget exceeded", remainingUnits: Math.max(0, maxUnitsPerDay - usedUnits), remainingCostUsd: Math.max(0, maxCostPerDay - usedCost) };
  }
  return null;
}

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

  listForPeriod(dayStartIso: string, nowIso: string): BudgetReservation[] {
    const dayStart = Date.parse(dayStartIso);
    const now = Date.parse(nowIso);
    return [...this.reservations.values()].filter((item) => {
      if (item.status === "released") return false;
      if (Date.parse(item.createdAt) < dayStart) return false;
      if (item.status === "reserved" && Date.parse(item.expiresAt) <= now) return false;
      return true;
    });
  }

  reserveAtomic(input: BudgetAtomicReserveInput): BudgetAtomicReserveResult {
    if (this.reservations.has(input.reservation.reservationId)) return { ok: false, code: "duplicate", message: "duplicate reservation" };
    const decision = evaluateBudgetReservation(this.listForPeriod(input.dayStartIso, input.nowIso), input.reservation, input.limits);
    if (decision && decision.allowed === false) return { ok: false, code: "budget_exceeded", message: decision.message, ...(decision.remainingUnits !== undefined ? { remainingUnits: decision.remainingUnits } : {}), ...(decision.remainingCostUsd !== undefined ? { remainingCostUsd: decision.remainingCostUsd } : {}) };
    this.reservations.set(input.reservation.reservationId, input.reservation);
    return { ok: true, reservation: input.reservation };
  }

  clear(): void {
    this.reservations.clear();
  }
}

function dayStartIso(now: Date): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString();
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
    if (this.persistence.reserveAtomic) {
      const atomic = await this.persistence.reserveAtomic({
        reservation,
        limits: this.limits,
        nowIso: createdAt.toISOString(),
        dayStartIso: dayStartIso(createdAt),
      });
      if (!atomic.ok) return { allowed: false, code: atomic.code === "duplicate" ? "budget_exceeded" : "budget_exceeded", message: atomic.message, ...(atomic.remainingUnits !== undefined ? { remainingUnits: atomic.remainingUnits } : {}), ...(atomic.remainingCostUsd !== undefined ? { remainingCostUsd: atomic.remainingCostUsd } : {}) };
      return { allowed: true, reservation: atomic.reservation };
    }
    const rows = this.persistence.listForPeriod
      ? await this.persistence.listForPeriod(dayStartIso(createdAt), createdAt.toISOString())
      : await this.persistence.listActive(createdAt.toISOString());
    const decision = evaluateBudgetReservation(rows, reservation, this.limits);
    if (decision && decision.allowed === false) return decision;
    const created = await this.persistence.create(reservation);
    if (created === "exists") return { allowed: false, code: "budget_exceeded", message: "duplicate reservation" };
    return { allowed: true, reservation: created };
  }

  async settle(reservationId: string, usage: CostEstimate | { readonly units: number; readonly amountUsd: number }): Promise<BudgetReservation | null> {
    const patch: { status: "settled"; units?: number; amountUsd?: number } = { status: "settled" };
    if ("units" in usage && typeof usage.units === "number") {
      patch.units = Math.max(0, Math.ceil(usage.units));
      patch.amountUsd = Math.max(0, Number(usage.amountUsd ?? 0));
    } else if ("inputTokens" in usage) {
      patch.units = Math.max(0, Math.ceil(usage.inputTokens + usage.outputTokens));
      patch.amountUsd = Math.max(0, Number(usage.costUsd ?? 0));
    }
    return this.persistence.update(reservationId, patch);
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
