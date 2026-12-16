/**
 * Durable orchestration public API.
 *
 * Feature flag: GRIHA_ORCHESTRATION=1 enables the durable turn projection in
 * the Telegram pool and any workers. OFF keeps legacy behavior 1:1.
 */
export * from "./types.js";
export { TurnOrchestrator, type OrchestratorOptions } from "./orchestrator.js";
export { OrchestrationStore, defaultOrchestrationDbPath, type OrchestrationStoreOptions } from "./store.js";
export { EventSink } from "./event-sink.js";
export {
  TurnQueueStore,
  defaultQueueDbPath,
  type DurableQueueRow,
} from "./queue-store.js";
export { EffectWorker, type EffectHandler, type EffectWorkerOptions } from "./effect-worker.js";
export {
  OrchestrationService,
  getOrchestrationService,
  resetOrchestrationServiceForTests,
  type OrchestrationServiceOptions,
} from "./service.js";

export function isOrchestrationEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.GRIHA_ORCHESTRATION;
  return raw === "1" || raw?.toLowerCase() === "true";
}
