/**
 * EventSink: atomically commits a command decision (events, turn projection,
 * outbox effects and command receipt) in one SQLite transaction.
 *
 * A repeated command id returns the stored receipt and applies nothing: this is
 * the idempotency boundary for duplicate Telegram updates and retried effects.
 */
import type { OrchestrationStore } from "./store.js";
import type { TurnOrchestrator } from "./orchestrator.js";
import type { CommitResult, OrchestrationCommand } from "./types.js";

export class EventSink {
  constructor(
    private readonly store: OrchestrationStore,
    private readonly orchestrator: TurnOrchestrator,
  ) {}

  apply(command: OrchestrationCommand): CommitResult {
    return this.store.transaction(() => {
      const existing = this.store.getReceipt(command.id);
      if (existing) {
        return {
          duplicate: true,
          events: [],
          effects: [],
          receipt: existing,
        };
      }
      const current = this.store.getTurn(command.aggregateId);
      const decision = this.orchestrator.decide(command, current);
      for (const event of decision.events) {
        this.store.appendEvent(event);
      }
      if (decision.turn) {
        this.store.saveTurn(decision.turn);
      }
      for (const effect of decision.effects ?? []) {
        this.store.insertEffect(effect);
      }
      this.store.saveReceipt(command.id, command.aggregateId, decision.receipt);
      return {
        duplicate: false,
        events: decision.events,
        effects: decision.effects ?? [],
        receipt: decision.receipt,
        error: decision.error,
      };
    });
  }
}
