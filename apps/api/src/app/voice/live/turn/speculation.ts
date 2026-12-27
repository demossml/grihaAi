/**
 * Port of Pipecat's SpeculationGate (BSD-2-Clause).
 * Source: pipecat-ai/pipecat src/pipecat/turns/speculation_gate.py (commit 7d96b511).
 * A speculative response is held until its turn is confirmed and discarded if withdrawn.
 */

export type SpeculationState = "open" | "holding" | "dropping";

export type SpeculationFrameKind = "response_start" | "response_end" | "content" | "tool" | "system";

export interface SpeculationFrame<T = unknown> {
  readonly kind: SpeculationFrameKind;
  readonly interruptible?: boolean;
  readonly payload?: T;
}

export class SpeculationGate<T = unknown> {
  private gateState: SpeculationState = "open";
  private speculating = false;
  private turnEnded = false;
  private readonly buffer: Array<SpeculationFrame<T>> = [];

  get state(): SpeculationState {
    return this.gateState;
  }

  get isSpeculating(): boolean {
    return this.speculating;
  }

  get bufferedCount(): number {
    return this.buffer.length;
  }

  beginSpeculation(speculation = true): void {
    this.speculating = speculation && !this.turnEnded;
  }

  onUserStartedSpeaking(): void {
    this.turnEnded = false;
  }

  onUserStoppedSpeaking(): SpeculationFrame<T>[] {
    this.turnEnded = true;
    this.speculating = false;
    return this.release();
  }

  confirmTurn(): SpeculationFrame<T>[] {
    return this.onUserStoppedSpeaking();
  }

  cancelSpeculation(): SpeculationFrame<T>[] {
    this.turnEnded = true;
    this.speculating = false;
    return this.discard();
  }

  process(frame: SpeculationFrame<T>): SpeculationFrame<T>[] {
    if (frame.kind === "system" || frame.kind === "response_start" || frame.kind === "response_end") {
      const emitted: SpeculationFrame<T>[] = [];
      if (frame.kind === "response_start") emitted.push(...this.startResponse());
      if (this.gateState === "holding") {
        this.buffer.push(frame);
      } else if (this.gateState === "dropping") {
        if (frame.interruptible === false || frame.kind === "system") emitted.push(frame);
        if (frame.kind === "response_end") this.gateState = "open";
      } else {
        emitted.push(frame);
      }
      if (frame.kind === "system") emitted.unshift(frame);
      return emitted;
    }

    if (this.gateState === "holding") {
      this.buffer.push(frame);
      return [];
    }
    if (this.gateState === "dropping") {
      if (frame.interruptible === false) return [frame];
      return [];
    }
    return [frame];
  }

  private startResponse(): SpeculationFrame<T>[] {
    const emitted: SpeculationFrame<T>[] = [];
    if (this.gateState !== "open") {
      emitted.push(...this.dropHeld());
    }
    if (!this.speculating) return emitted;
    this.gateState = "holding";
    return emitted;
  }

  private release(): SpeculationFrame<T>[] {
    const emitted = [...this.buffer];
    this.buffer.length = 0;
    this.gateState = "open";
    return emitted;
  }

  private discard(): SpeculationFrame<T>[] {
    const emitted: SpeculationFrame<T>[] = [];
    const dropped = this.buffer.splice(0, this.buffer.length);
    for (const frame of dropped) {
      if (frame.interruptible === false || frame.kind === "system") emitted.push(frame);
    }
    this.gateState = "dropping";
    return emitted;
  }

  private dropHeld(): SpeculationFrame<T>[] {
    const emitted = this.discard();
    this.gateState = "open";
    return emitted;
  }

  reset(): void {
    this.gateState = "open";
    this.speculating = false;
    this.turnEnded = false;
    this.buffer.length = 0;
  }
}
