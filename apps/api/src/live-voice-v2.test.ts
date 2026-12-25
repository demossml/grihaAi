import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  LIVE_BINARY_AUDIO_HEADER_BYTES,
  decodeLiveAudioFrame,
  encodeLiveAudioFrame,
  parseLiveClientMessage,
} from "./app/voice/live/protocol.js";
import { VadSegmenter } from "./app/voice/live/audio.js";

describe("live voice protocol v2", () => {
  it("roundtrips binary PCM frames", () => {
    const pcm = Buffer.from([0x10, 0x20, 0x30, 0x40]);
    const raw = encodeLiveAudioFrame(42, pcm);
    assert.equal(raw.length, LIVE_BINARY_AUDIO_HEADER_BYTES + pcm.length);
    const decoded = decodeLiveAudioFrame(raw);
    assert.equal(decoded.seq, 42);
    assert.deepEqual(decoded.pcm, pcm);
  });

  it("rejects malformed binary frames", () => {
    assert.throws(() => decodeLiveAudioFrame(Buffer.from([2, 0])));
    assert.throws(() => decodeLiveAudioFrame(Buffer.from([1, 1, 0, 0, 0, 0, 1, 2])));
    const badLength = Buffer.from([2, 1, 0, 0, 0, 0, 1]);
    assert.throws(() => decodeLiveAudioFrame(badLength));
  });

  it("parses v2 session start, barge-in reason and played acknowledgements", () => {
    const start = parseLiveClientMessage(JSON.stringify({
      type: "session.start",
      protocolVersion: 2,
      clientFeatures: { localVad: true, bargeIn: true, binaryAudio: true },
    }));
    assert.deepEqual(start, {
      type: "session.start",
      protocolVersion: 2,
      clientFeatures: { localVad: true, bargeIn: true, binaryAudio: true },
    });
    assert.deepEqual(
      parseLiveClientMessage(JSON.stringify({ type: "barge_in", reason: "speech", seq: 7 })),
      { type: "barge_in", reason: "speech", seq: 7 },
    );
    assert.deepEqual(
      parseLiveClientMessage(JSON.stringify({ type: "tts.played", turnId: "t1", segmentId: "s1", seq: 2, completed: true })),
      { type: "tts.played", turnId: "t1", segmentId: "s1", seq: 2, completed: true },
    );
  });
});

describe("adaptive VAD", () => {
  function frame(amplitude: number): Buffer {
    const buf = Buffer.alloc(640);
    for (let i = 0; i < 320; i += 1) buf.writeInt16LE(amplitude, i * 2);
    return buf;
  }
  it("tracks quiet noise floor and still detects loud speech", () => {
    let starts = 0;
    const vad = new VadSegmenter({}, {
      onSpeechDetected: () => { starts += 1; },
      onUtteranceStart: () => undefined,
      onFrame: () => undefined,
      onPartial: () => undefined,
      onUtteranceEnd: () => undefined,
    });
    for (let i = 0; i < 10; i += 1) vad.pushFrame(frame(200));
    const noiseFloor = vad.currentNoiseFloor();
    assert.ok(noiseFloor > 0 && noiseFloor < 0.02);
    for (let i = 0; i < 12; i += 1) vad.pushFrame(frame(9000));
    assert.equal(starts, 1);
  });
});
