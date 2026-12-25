/** Client-side v2 binary audio frame encoder. */
export const LIVE_BINARY_AUDIO_VERSION = 2;
export const LIVE_BINARY_AUDIO_HEADER_BYTES = 6;

export function encodeLiveAudioFrame(seq: number, pcm: ArrayBuffer | Uint8Array, flags = 0): ArrayBuffer {
  const bytes = pcm instanceof Uint8Array ? pcm : new Uint8Array(pcm);
  if (bytes.byteLength === 0 || bytes.byteLength % 2 !== 0) throw new Error("PCM16LE must have non-zero even byte length");
  const frame = new ArrayBuffer(LIVE_BINARY_AUDIO_HEADER_BYTES + bytes.byteLength);
  const view = new DataView(frame);
  view.setUint8(0, LIVE_BINARY_AUDIO_VERSION);
  view.setUint32(1, seq >>> 0, true);
  view.setUint8(5, flags & 0xff);
  new Uint8Array(frame, LIVE_BINARY_AUDIO_HEADER_BYTES).set(bytes);
  return frame;
}
