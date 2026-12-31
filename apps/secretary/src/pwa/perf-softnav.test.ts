import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createSoftNavTelemetry, observeLoaf, observeSoftNavigations } from "./perf.js";

describe("soft navigation telemetry", () => {
  it("observers are no-ops without PerformanceObserver", () => {
    const stopLoaf = observeLoaf(() => undefined);
    const stopSoft = observeSoftNavigations(() => undefined);
    stopLoaf();
    stopSoft();
  });

  it("collects samples when PerformanceObserver exists", () => {
    const original = globalThis.PerformanceObserver;
    const callbacks: Array<(list: { getEntries(): unknown[] }) => void> = [];
    class FakeObserver {
      constructor(cb: (list: { getEntries(): unknown[] }) => void) {
        callbacks.push(cb);
      }
      observe(): void {}
      disconnect(): void {}
    }
    (globalThis as unknown as { PerformanceObserver?: unknown }).PerformanceObserver = FakeObserver;
    try {
      const loaf: unknown[] = [];
      const soft: unknown[] = [];
      const stop1 = observeLoaf((s) => loaf.push(s));
      const stop2 = observeSoftNavigations((s) => soft.push(s));
      callbacks[0]?.({ getEntries: () => [{ name: "frame", startTime: 100, duration: 80, blockingDuration: 30, scripts: [{}, {}] }] });
      callbacks[1]?.({ getEntries: () => [{ name: "soft-nav:1", startTime: 200, duration: 12, interactionId: 7 }] });
      assert.equal(loaf.length, 1);
      assert.equal((loaf[0] as { blockingDuration: number }).blockingDuration, 30);
      assert.equal(soft.length, 1);
      stop1();
      stop2();
      const telemetry = createSoftNavTelemetry();
      assert.deepEqual(telemetry.telemetry.softNavigations, []);
      telemetry.stop();
    } finally {
      (globalThis as unknown as { PerformanceObserver?: unknown }).PerformanceObserver = original;
    }
  });
});
