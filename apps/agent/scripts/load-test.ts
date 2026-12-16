/**
 * Local load smoke: runs N durable turns through the outbox EffectWorker with
 * fake handlers (no LLM). Usage: LOAD_TURNS=200 npm run load-test -w @griha/agent
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { OrchestrationService, OrchestrationStore } from "../src/runtime/orchestration/index.js";

const total = Math.max(1, Number(process.env.LOAD_TURNS ?? "100") || 100);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griha-load-"));
const service = new OrchestrationService({
  store: new OrchestrationStore({ filePath: path.join(dir, "orchestration.sqlite") }),
});
const worker = service.createEffectWorker({
  workerId: "load-worker",
  onlyRegisteredKinds: true,
  pollMs: 5,
  maxAttempts: 1,
});
worker.register("provider.prompt", async (effect) => {
  service.startTurn(effect.aggregateId, `start:${effect.aggregateId}`);
  service.providerDone(effect.aggregateId, { text: "ok" }, `done:${effect.aggregateId}`);
  return { ok: true };
});
worker.register("turn.finalize", async (effect) => {
  service.finalizeTurn(
    effect.aggregateId,
    { ok: true, reply: { text: "ok" } },
    `fin:${effect.aggregateId}`,
  );
  return { ok: true };
});

const started = Date.now();
for (let i = 0; i < total; i++) {
  service.enqueueTurn(`load-${i}`, { sessionKey: `tg:${i % 8}:${i % 8}`, message: `m-${i}` }, `enq-${i}`);
}
worker.start();

const waitUntil = async (): Promise<void> => {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const completed = service.store.listTurns({ status: "completed", limit: total }).length;
    if (completed >= total) return;
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("load test timeout");
};

try {
  await waitUntil();
  const durationMs = Date.now() - started;
  const pending = service.store.listEffects({ status: "pending", limit: total }).length;
  console.log(
    JSON.stringify({
      ok: pending === 0,
      turns: total,
      durationMs,
      perTurnMs: Number((durationMs / total).toFixed(2)),
      pendingEffects: pending,
    }),
  );
  if (pending !== 0) process.exitCode = 1;
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
} finally {
  await worker.stop();
  service.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
