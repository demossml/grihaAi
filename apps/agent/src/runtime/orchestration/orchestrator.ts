/**
 * Pure turn state machine. No I/O: given a command and the current turn
 * projection it returns events, the next projection, outbox effects and a
 * receipt. EventSink persists the whole decision atomically.
 *
 * Transitions:
 *   (none) --enqueue_turn--> queued -> outbox provider.prompt
 *   queued --start_turn--> running
 *   running --provider_done--> provider_done -> outbox turn.finalize
 *   provider_done --finalize_turn--> completed | failed
 *   queued|running|provider_done --timeout_turn--> timeout
 *   queued|running|provider_done --cancel_turn--> cancelled
 *   queued|running|provider_done --fail_turn--> failed
 */
import { randomUUID } from "node:crypto";
import type {
  DomainEvent,
  EnqueueTurnPayload,
  OrchestrationCommand,
  OutboxEffect,
  TurnDecision,
  TurnRecord,
  TurnReply,
  TurnStatus,
} from "./types.js";

export interface OrchestratorOptions {
  idFactory?: () => string;
  now?: () => string;
}

const ACTIVE_STATUSES: Readonly<Partial<Record<TurnStatus, true>>> = {
  queued: true,
  running: true,
  provider_done: true,
};

function makeEvent(
  cmd: OrchestrationCommand,
  type: string,
  payload: Record<string, unknown>,
  at: string,
  idFactory: () => string,
): DomainEvent {
  return {
    id: idFactory(),
    type,
    aggregateType: "turn",
    aggregateId: cmd.aggregateId,
    payload,
    createdAt: at,
  };
}

function makeEffect(
  cmd: OrchestrationCommand,
  kind: string,
  payload: Record<string, unknown>,
  at: string,
  idFactory: () => string,
): OutboxEffect {
  return {
    id: idFactory(),
    kind,
    aggregateId: cmd.aggregateId,
    status: "pending",
    attempts: 0,
    availableAt: at,
    payload,
    createdAt: at,
    updatedAt: at,
  };
}

export class TurnOrchestrator {
  private readonly idFactory: () => string;
  private readonly now: () => string;

  constructor(options: OrchestratorOptions = {}) {
    this.idFactory = options.idFactory ?? (() => randomUUID());
    this.now = options.now ?? (() => new Date().toISOString());
  }

  decide(command: OrchestrationCommand, current: TurnRecord | null): TurnDecision {
    const at = command.at ?? this.now();
    const payload = command.payload ?? {};
    const noop = (reason: string): TurnDecision => ({
      events: [],
      receipt: { ok: false, reason, turnId: command.aggregateId },
      error: reason,
    });

    switch (command.type) {
      case "enqueue_turn":
        return this.enqueue(command, current, payload as unknown as EnqueueTurnPayload, at);
      case "start_turn": {
        if (!current) return noop("turn_not_found");
        if (current.status !== "queued") return noop(`invalid_transition:${current.status}->running`);
        const next = this.withTurn(current, { status: "running" }, at);
        return {
          events: [makeEvent(command, "turn.started", {}, at, this.idFactory)],
          turn: next,
          receipt: { ok: true, turnId: current.id, status: next.status },
        };
      }
      case "provider_done": {
        if (!current) return noop("turn_not_found");
        if (current.status !== "running") {
          return noop(`invalid_transition:${current.status}->provider_done`);
        }
        const reply = payload.reply as TurnReply | undefined;
        const next = this.withTurn(
          current,
          { status: "provider_done", reply: reply ?? current.reply },
          at,
        );
        const effect = makeEffect(
          command,
          "turn.finalize",
          { turnId: current.id, reply: reply ?? current.reply },
          at,
          this.idFactory,
        );
        return {
          events: [makeEvent(command, "turn.provider_done", { hasReply: !!reply }, at, this.idFactory)],
          turn: next,
          effects: [effect],
          receipt: { ok: true, turnId: current.id, status: next.status, effectId: effect.id },
        };
      }
      case "finalize_turn": {
        if (!current) return noop("turn_not_found");
        if (current.status !== "provider_done") {
          return noop(`invalid_transition:${current.status}->finalizing`);
        }
        const ok = payload.ok !== false;
        let status: TurnStatus = ok ? "completed" : "failed";
        const errorCode = typeof payload.errorCode === "string" ? payload.errorCode : undefined;
        if (errorCode === "timeout") status = "timeout";
        const reply = payload.reply as TurnReply | undefined;
        const next = this.withTurn(
          current,
          { status, reply: reply ?? current.reply, errorCode },
          at,
        );
        return {
          events: [
            makeEvent(
              command,
              "turn.finalized",
              { status, errorCode: errorCode ?? null },
              at,
              this.idFactory,
            ),
          ],
          turn: next,
          receipt: { ok: true, turnId: current.id, status },
        };
      }
      case "timeout_turn": {
        if (!current) return noop("turn_not_found");
        if (current.status === "completed" || current.status === "failed" || current.status === "timeout" || current.status === "cancelled") {
          return noop(`invalid_transition:${current.status}->timeout`);
        }
        const next = this.withTurn(current, { status: "timeout", errorCode: "timeout" }, at);
        return {
          events: [makeEvent(command, "turn.timed_out", {}, at, this.idFactory)],
          turn: next,
          receipt: { ok: true, turnId: current.id, status: next.status },
        };
      }
      case "steer_turn": {
        if (!current) return noop("turn_not_found");
        if (current.status !== "running" && current.status !== "queued") {
          return noop(`invalid_transition:${current.status}->steered`);
        }
        const message = typeof payload.message === "string" ? payload.message : "";
        if (!message.trim()) return noop("empty_steer_message");
        const next = this.withTurn(current, {}, at);
        return {
          events: [
            makeEvent(
              command,
              "turn.steered",
              { turnId: current.id, message, sessionKey: current.sessionKey },
              at,
              this.idFactory,
            ),
          ],
          turn: next,
          receipt: { ok: true, turnId: current.id, status: current.status },
        };
      }
      case "cancel_turn": {
        if (!current) return noop("turn_not_found");
        if (current.status === "completed" || current.status === "failed" || current.status === "cancelled") {
          return noop(`invalid_transition:${current.status}->cancelled`);
        }
        const next = this.withTurn(current, { status: "cancelled", errorCode: "cancelled" }, at);
        return {
          events: [makeEvent(command, "turn.cancelled", {}, at, this.idFactory)],
          turn: next,
          receipt: { ok: true, turnId: current.id, status: next.status },
        };
      }
      case "fail_turn": {
        if (!current) return noop("turn_not_found");
        if (ACTIVE_STATUSES[current.status] !== true) {
          return noop(`invalid_transition:${current.status}->failed`);
        }
        const errorCode = typeof payload.errorCode === "string" ? payload.errorCode : "failed";
        const next = this.withTurn(current, { status: "failed", errorCode }, at);
        return {
          events: [makeEvent(command, "turn.failed", { errorCode }, at, this.idFactory)],
          turn: next,
          receipt: { ok: true, turnId: current.id, status: next.status },
        };
      }
      default:
        return noop("unknown_command");
    }
  }

  private enqueue(
    command: OrchestrationCommand,
    current: TurnRecord | null,
    payload: Partial<EnqueueTurnPayload>,
    at: string,
  ): TurnDecision {
    if (current) {
      return {
        events: [],
        receipt: { ok: true, turnId: current.id, status: current.status, duplicate: true },
      };
    }
    if (!payload.sessionKey || typeof payload.sessionKey !== "string" || !payload.sessionKey.trim()) {
      return {
        events: [],
        receipt: { ok: false, reason: "missing_session_key" },
        error: "missing_session_key",
      };
    }
    const turn: TurnRecord = {
      id: command.aggregateId,
      sessionKey: payload.sessionKey,
      chatId: payload.chatId,
      userId: payload.userId,
      threadId: payload.threadId,
      updateId: payload.updateId,
      status: "queued",
      message: typeof payload.message === "string" ? payload.message : "",
      createdAt: at,
      updatedAt: at,
    };
    const effect = makeEffect(
      command,
      "provider.prompt",
      {
        turnId: turn.id,
        sessionKey: turn.sessionKey,
        chatId: turn.chatId,
        userId: turn.userId,
        threadId: turn.threadId,
        updateId: turn.updateId,
        message: turn.message,
      },
      at,
      this.idFactory,
    );
    return {
      events: [makeEvent(command, "turn.enqueued", { sessionKey: turn.sessionKey }, at, this.idFactory)],
      turn,
      effects: [effect],
      receipt: { ok: true, turnId: turn.id, status: "queued", effectId: effect.id },
    };
  }

  private withTurn(
    current: TurnRecord,
    patch: Partial<TurnRecord>,
    at: string,
  ): TurnRecord {
    return { ...current, ...patch, updatedAt: at };
  }
}
