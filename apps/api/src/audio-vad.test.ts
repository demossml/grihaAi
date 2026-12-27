import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_VAD_CONFIG, VadSegmenter, resolveLiveVadConfig } from "./app/voice/live/audio.js";

function frame(amplitude: number): Buffer {
  const buf = Buffer.alloc(640);
  for (let i = 0; i < 320; i++) buf.writeInt16LE(amplitude, i * 2);
  return buf;
}

describe("live VAD configuration", () => {
  it("uses a noise-resistant default threshold and supports env overrides", () => {
    const defaults = resolveLiveVadConfig({});
    assert.equal(defaults.speechThreshold, DEFAULT_VAD_CONFIG.speechThreshold);
    assert.ok((defaults.speechThreshold ?? 0) >= 0.03);
    assert.equal(defaults.endpointSilenceMs, 500);
    const custom = resolveLiveVadConfig({
      GRIHA_LIVE_VAD_SPEECH_THRESHOLD: "0.04",
      GRIHA_LIVE_VAD_ENDPOINT_MS: "900",
      GRIHA_LIVE_VAD_MIN_SPEECH_MS: "200",
      GRIHA_LIVE_VAD_NOISE_FLOOR_MAX: "0.09",
    });
    assert.equal(custom.speechThreshold, 0.04);
    assert.equal(custom.endpointSilenceMs, 900);
    assert.equal(custom.minSpeechMs, 200);
    assert.equal(custom.noiseFloorMax, 0.09);
  });

  it("does not trigger on 0.02 RMS microphone noise and still detects loud speech", () => {
    let starts = 0;
    const vad = new VadSegmenter({}, {
      onSpeechDetected: () => { starts += 1; },
      onUtteranceStart: () => undefined,
      onFrame: () => undefined,
      onPartial: () => undefined,
      onUtteranceEnd: () => undefined,
    });
    for (let i = 0; i < 40; i++) vad.pushFrame(frame(650));
    assert.equal(starts, 0);
    for (let i = 0; i < 15; i++) vad.pushFrame(frame(9000));
    assert.equal(starts, 1);
  });
});
