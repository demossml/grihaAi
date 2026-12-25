/**
 * Live voice capture processor: mono float input -> 16 kHz / 20 ms / PCM16 frames.
 * Posts { type: "frame", pcm, level, speech } with a transferable PCM buffer.
 */
class LivePcmProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const opts = options?.processorOptions ?? {};
    this.targetRate = opts.targetRate ?? 16000;
    this.frameSamples = 320;
    this.ratio = sampleRate / this.targetRate;
    this.samples = [];
    this.readPos = 0;
    this.frame = new Int16Array(this.frameSamples);
    this.pos = 0;
    this.noiseFloor = 0;
    this.speechFrames = 0;
    this.level = 0;
  }

  process(inputs) {
    const input = inputs[0]?.[0];
    if (!input || input.length === 0) return true;
    for (let i = 0; i < input.length; i++) this.samples.push(input[i]);
    let speech = false;
    while (this.samples.length - this.readPos >= 2) {
      const index = Math.floor(this.readPos);
      const fraction = this.readPos - index;
      const current = this.samples[index] ?? 0;
      const next = this.samples[index + 1] ?? current;
      const value = current + (next - current) * fraction;
      const clamped = Math.max(-1, Math.min(1, value));
      this.level += clamped * clamped;
      this.frame[this.pos++] = clamped < 0 ? clamped * 32768 : clamped * 32767;
      if (this.pos >= this.frameSamples) {
        const rms = Math.sqrt(this.level / this.frameSamples);
        const threshold = Math.max(0.02, Math.min(0.08, this.noiseFloor * 2.5));
        if (rms >= threshold) {
          this.speechFrames++;
          speech = this.speechFrames >= 2;
        } else {
          this.speechFrames = 0;
          this.noiseFloor = this.noiseFloor === 0 ? rms : this.noiseFloor * 0.95 + rms * 0.05;
        }
        const out = new Int16Array(this.frame);
        this.port.postMessage(
          { type: "frame", pcm: out.buffer, level: Math.min(1, rms * 4), speech },
          [out.buffer],
        );
        this.frame = new Int16Array(this.frameSamples);
        this.pos = 0;
        this.level = 0;
      }
      this.readPos += this.ratio;
    }
    const consumed = Math.floor(this.readPos);
    if (consumed > 0) {
      this.samples = this.samples.slice(consumed);
      this.readPos -= consumed;
    }
    if (this.samples.length > 4800) {
      const drop = this.samples.length - 4800;
      this.samples = this.samples.slice(drop);
      this.readPos = Math.max(0, this.readPos - drop);
    }
    return true;
  }
}

registerProcessor("live-pcm-processor", LivePcmProcessor);
