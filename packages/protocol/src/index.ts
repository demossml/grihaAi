export interface SessionEventEnvelope {
  conversationId: string;
  seq: number;
  type: string;
  payload: Record<string, unknown>;
  createdAt: string;
  eventLogId: string;
  durable: boolean;
}

export interface CursorSnapshot {
  conversationId: string;
  seq: number;
  eventLogId: string;
}

/** Contiguous cursor buffer: out-of-order durable events wait until the gap is filled. */
export class SeqCursorBuffer {
  private readonly buffered = new Map<number, SessionEventEnvelope>();
  private contiguousSeq: number;
  private readonly eventLogId: string;

  constructor(eventLogId: string, startSeq = 0) {
    this.eventLogId = eventLogId;
    this.contiguousSeq = Math.max(0, Math.trunc(startSeq));
  }

  get cursor(): CursorSnapshot {
    return { conversationId: this.eventLogId, seq: this.contiguousSeq, eventLogId: this.eventLogId };
  }

  get pendingCount(): number {
    return this.buffered.size;
  }

  /** Returns usable events in seq order; a gap leaves later events buffered. */
  push(event: SessionEventEnvelope): { applied: SessionEventEnvelope[]; gap?: { expected: number; received: number } } {
    if (!event.durable) return { applied: [event] };
    if (!Number.isFinite(event.seq) || event.seq <= 0) return { applied: [] };
    if (event.seq <= this.contiguousSeq) return { applied: [] };
    if (event.seq > this.contiguousSeq + 1) {
      this.buffered.set(event.seq, event);
      return { applied: [], gap: { expected: this.contiguousSeq + 1, received: event.seq } };
    }
    const applied: SessionEventEnvelope[] = [event];
    this.contiguousSeq = event.seq;
    for (;;) {
      const next = this.buffered.get(this.contiguousSeq + 1);
      if (!next) break;
      this.buffered.delete(next.seq);
      applied.push(next);
      this.contiguousSeq = next.seq;
    }
    return { applied };
  }

  /** Mark applied from a trusted replay/snapshot; drops buffered events up to seq. */
  advanceTo(seq: number): void {
    const target = Math.max(0, Math.trunc(seq));
    if (target <= this.contiguousSeq) return;
    this.contiguousSeq = target;
    for (const key of [...this.buffered.keys()]) {
      if (key <= this.contiguousSeq) this.buffered.delete(key);
    }
  }

  missingSeqs(limit = 100): number[] {
    const missing: number[] = [];
    if (this.buffered.size === 0) return missing;
    const max = Math.max(...this.buffered.keys());
    for (let seq = this.contiguousSeq + 1; seq < max && missing.length < limit; seq++) {
      if (!this.buffered.has(seq)) missing.push(seq);
    }
    return missing;
  }
}

export function isDurableEventType(type: string): boolean {
  return type !== "message.delta" && type !== "typing" && type !== "assistant.stream";
}

export function cursorSeq(cursor: { seq?: number } | undefined): number {
  const seq = Number(cursor?.seq ?? 0);
  return Number.isFinite(seq) && seq > 0 ? Math.trunc(seq) : 0;
}

export interface AppRpcRequest {
  jsonrpc: "2.0";
  id: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface AppRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

export function isAppRpcRequest(value: unknown): value is AppRpcRequest {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return record.jsonrpc === "2.0" && typeof record.method === "string" && (typeof record.id === "string" || typeof record.id === "number" || record.id === null);
}
