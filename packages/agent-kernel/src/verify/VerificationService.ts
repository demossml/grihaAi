import { DEFAULT_INVARIANTS, type InvariantDefinition, type VerificationContext } from "./Invariants.js";

export interface VerificationResult {
  readonly ok: boolean;
  readonly failures: readonly { readonly id: string; readonly message: string }[];
}

export class VerificationService {
  constructor(private readonly invariants: readonly InvariantDefinition[] = DEFAULT_INVARIANTS) {}

  verify(context: VerificationContext, extra: readonly InvariantDefinition[] = []): VerificationResult {
    const failures: Array<{ readonly id: string; readonly message: string }> = [];
    for (const invariant of [...this.invariants, ...extra]) {
      try {
        const result = invariant.check(context);
        if (!result.ok) failures.push({ id: invariant.id, message: result.message ?? invariant.description });
      } catch (error) {
        failures.push({ id: invariant.id, message: error instanceof Error ? error.message : String(error) });
      }
    }
    return { ok: failures.length === 0, failures };
  }

  getInvariant(id: string): InvariantDefinition | undefined {
    return this.invariants.find((invariant) => invariant.id === id);
  }
}
