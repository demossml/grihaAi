import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { encodeLiveAudioFrame, LIVE_BINARY_AUDIO_HEADER_BYTES, LIVE_BINARY_AUDIO_VERSION } from "./frames.js";

describe("live binary audio frames", () => {
  it("encodes version, sequence, flags and PCM16LE payload", () => {
    const pcm = new Uint8Array([0x01, 0x02, 0x03, 0x04]);
    const frame = encodeLiveAudioFrame(0x01020304, pcm, 0);
    const view = new DataView(frame);
    assert.equal(frame.byteLength, LIVE_BINARY_AUDIO_HEADER_BYTES + pcm.length);
    assert.equal(view.getUint8(0), LIVE_BINARY_AUDIO_VERSION);
    assert.equal(view.getUint32(1, true), 0x01020304);
    assert.equal(view.getUint8(5), 0);
    assert.deepEqual([...new Uint8Array(frame, LIVE_BINARY_AUDIO_HEADER_BYTES)], [1, 2, 3, 4]);
  });

  it("rejects empty or odd PCM payloads", () => {
    assert.throws(() => encodeLiveAudioFrame(1, new Uint8Array()));
    assert.throws(() => encodeLiveAudioFrame(1, new Uint8Array([1, 2, 3])));
  });
});
