import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createMetricsSink, PLATFORM_METRIC_DESCRIPTORS } from "./metrics.js";

describe("metrics sink", () => {
  it("renders counters, gauges and histograms in Prometheus text format", () => {
    const sink = createMetricsSink(PLATFORM_METRIC_DESCRIPTORS);
    sink.inc("griha_turn_cancel_late_total");
    sink.inc("griha_sse_slow_consumers", 2);
    sink.set("griha_queue_depth", 3, { queue: "turns" });
    sink.observe("griha_turn_duration_seconds", 0.3);
    sink.observe("griha_turn_duration_seconds", 0.03);
    const text = sink.snapshot();
    assert.match(text, /# TYPE griha_turn_cancel_late_total counter/);
    assert.match(text, /griha_turn_cancel_late_total 1/);
    assert.match(text, /griha_sse_slow_consumers 2/);
    assert.match(text, /griha_queue_depth\{queue="turns"\} 3/);
    assert.match(text, /griha_turn_duration_seconds_bucket\{le="0.05"\} 1/);
    assert.match(text, /griha_turn_duration_seconds_bucket\{le="\+Inf"\} 2/);
    assert.match(text, /griha_turn_duration_seconds_count 2/);
  });

  it("escapes label values and ignores unknown metric names", () => {
    const sink = createMetricsSink(PLATFORM_METRIC_DESCRIPTORS);
    sink.inc("griha_sse_dropped_total", 1, { client: 'a"b' });
    sink.inc("unknown_metric", 5);
    const text = sink.snapshot();
    assert.match(text, /griha_sse_dropped_total\{client="a\\"b"\} 1/);
    assert.doesNotMatch(text, /unknown_metric/);
  });

  it("keeps empty snapshot valid (headers only)", () => {
    const empty = createMetricsSink([]);
    assert.equal(empty.snapshot(), "\n");
  });
});
