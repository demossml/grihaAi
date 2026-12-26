import { emit, type EmitInput, type KernelObsEvent } from "@griha/observability";

export interface KernelEmitInput extends Omit<EmitInput, "event"> {
  readonly event: KernelObsEvent | string;
}

export function emitKernelEvent(input: KernelEmitInput): void {
  emit(input);
}
