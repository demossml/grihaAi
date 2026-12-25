/** Gapless live TTS playback with generation guards and fade-out barge-in. */
import { base64ToBytes } from "../lib/helpers.js";

export class LivePlayback {
  private context: AudioContext | null = null;
  private sources = new Set<AudioBufferSourceNode>();
  private gains = new Set<GainNode>();
  private nextAt = 0;
  private epoch = 0;
  private serverGeneration = 0;
  private minGeneration = 0;

  attach(context: AudioContext | null): void {
    this.context = context;
    this.nextAt = 0;
    if (!context) this.reset();
  }

  noteGeneration(generation?: number): void {
    if (generation === undefined) return;
    if (generation < this.minGeneration) return;
    this.serverGeneration = Math.max(this.serverGeneration, generation);
  }

  confirmStop(generation?: number): void {
    if (generation === undefined) return;
    this.serverGeneration = Math.max(this.serverGeneration, generation);
    this.minGeneration = Math.max(this.minGeneration, generation);
  }

  play(audioBase64: string, generation?: number, onEnded?: () => void): void {
    const context = this.context;
    if (!context) return;
    if (generation !== undefined) {
      if (generation < this.minGeneration) return;
      this.serverGeneration = Math.max(this.serverGeneration, generation);
    }
    const epoch = this.epoch;
    const bytes = base64ToBytes(audioBase64);
    const copy = new Uint8Array(bytes).buffer;
    void context.decodeAudioData(copy).then((buffer) => {
      if (this.context !== context || epoch !== this.epoch) return;
      if (generation !== undefined && generation < this.minGeneration) return;
      const source = context.createBufferSource();
      const gain = context.createGain();
      source.buffer = buffer;
      source.connect(gain);
      gain.connect(context.destination);
      this.sources.add(source);
      this.gains.add(gain);
      const startAt = Math.max(context.currentTime + 0.06, this.nextAt);
      source.start(startAt);
      this.nextAt = startAt + buffer.duration;
      source.onended = () => {
        this.sources.delete(source);
        this.gains.delete(gain);
        try {
          gain.disconnect();
        } catch {
          /* ignore */
        }
        if (epoch === this.epoch) onEnded?.();
      };
    }).catch(() => undefined);
  }

  stop(fadeMs = 60): void {
    this.epoch++;
    this.minGeneration = Math.max(this.minGeneration, this.serverGeneration + 1);
    const context = this.context;
    if (!context) {
      this.sources.clear();
      this.gains.clear();
      this.nextAt = 0;
      return;
    }
    const now = context.currentTime;
    const fade = Math.max(0.01, fadeMs / 1000);
    for (const source of this.sources) {
      try {
        source.stop(now + fade);
      } catch {
        /* ignore */
      }
    }
    for (const gain of this.gains) {
      try {
        gain.gain.cancelScheduledValues(now);
        gain.gain.setValueAtTime(gain.gain.value, now);
        gain.gain.linearRampToValueAtTime(0, now + fade);
      } catch {
        /* ignore */
      }
    }
    this.sources.clear();
    this.gains.clear();
    this.nextAt = 0;
  }

  reset(): void {
    this.stop(20);
    this.epoch++;
    this.serverGeneration = 0;
    this.minGeneration = 0;
    this.nextAt = 0;
  }
}
