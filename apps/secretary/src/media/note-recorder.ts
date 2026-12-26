import { preferredAudioMime } from "../lib/helpers.js";

export type NoteKind = "voice_note" | "video_note";
export type NoteFacing = "user" | "environment";

export interface NoteDraft {
  kind: NoteKind;
  blob: Blob;
  mime: string;
  durationMs: number;
  waveform: number[];
}

export interface NoteRecorderSnapshot {
  kind: NoteKind | null;
  cameraOpen: boolean;
  facing: NoteFacing;
  elapsedMs: number;
  recording: boolean;
}

export interface NoteRecorderHandlers {
  onChange: (snapshot: NoteRecorderSnapshot) => void;
  onDraft: (draft: NoteDraft) => void;
  onError: (message: string) => void;
}

function preferredVideoMime(): string | undefined {
  if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") return undefined;
  const candidates = [
    "video/mp4;codecs=avc1.42E01E,mp4a.40.2",
    "video/mp4",
    "video/webm;codecs=vp9,opus",
    "video/webm;codecs=vp8,opus",
    "video/webm",
  ];
  return candidates.find((type) => MediaRecorder.isTypeSupported(type));
}

export function noteRecorderErrorMessage(error: unknown): string {
  if (error instanceof DOMException) {
    if (error.name === "NotAllowedError" || error.name === "SecurityError") return "Нет доступа к микрофону или камере. Разрешите доступ в настройках браузера.";
    if (error.name === "NotFoundError") return "Микрофон или камера не найдены.";
    if (error.name === "NotReadableError") return "Микрофон или камера заняты другим приложением.";
    if (error.name === "AbortError") return "Запись прервана.";
  }
  return "Не удалось начать запись.";
}

export class NoteRecorder {
  private readonly handlers: NoteRecorderHandlers;
  private readonly maxDurationMs: number;
  private stream: MediaStream | null = null;
  private recorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private kind: NoteKind | null = null;
  private cameraOpen = false;
  private facing: NoteFacing = "user";
  private startedAt = 0;
  private elapsedMs = 0;
  private timer: number | null = null;
  private discard = false;
  private waveform: number[] = [];
  private audioContext: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private waveTimer: number | null = null;

  constructor(handlers: NoteRecorderHandlers, maxDurationMs = 60_000) {
    this.handlers = handlers;
    this.maxDurationMs = maxDurationMs;
  }

  get isRecording(): boolean {
    return Boolean(this.recorder && this.recorder.state !== "inactive");
  }

  snapshot(): NoteRecorderSnapshot {
    return { kind: this.kind, cameraOpen: this.cameraOpen, facing: this.facing, elapsedMs: this.elapsedMs, recording: this.isRecording };
  }

  private emit(): void {
    this.handlers.onChange(this.snapshot());
  }

  attachPreview(video: HTMLVideoElement | null): void {
    if (!video || !this.stream) return;
    video.srcObject = this.stream;
    video.muted = true;
    video.playsInline = true;
    void video.play().catch(() => undefined);
  }

  async openCamera(facing: NoteFacing = this.facing): Promise<void> {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      throw new DOMException("unsupported", "NotSupportedError");
    }
    this.stopStream();
    this.facing = facing;
    const stream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: { ideal: facing },
        width: { ideal: 480 },
        height: { ideal: 480 },
        frameRate: { ideal: 25, max: 30 },
      },
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    this.stream = stream;
    this.cameraOpen = true;
    this.kind = "video_note";
    this.elapsedMs = 0;
    this.emit();
  }

  async startVoice(): Promise<void> {
    if (this.isRecording) return;
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      this.handlers.onError("Запись голосовых недоступна в этом браузере.");
      return;
    }
    this.stopStream();
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    this.stream = stream;
    this.kind = "voice_note";
    this.cameraOpen = false;
    this.startRecorder();
  }

  async startVideoRecording(): Promise<void> {
    if (this.isRecording) return;
    if (!this.stream || !this.cameraOpen) await this.openCamera(this.facing);
    if (!this.stream) return;
    this.kind = "video_note";
    this.startRecorder();
  }

  private startRecorder(): void {
    if (!this.stream || !this.kind) return;
    const mime = this.kind === "video_note" ? preferredVideoMime() : preferredAudioMime();
    let recorder: MediaRecorder;
    try {
      recorder = new MediaRecorder(
        this.stream,
        mime
          ? {
              mimeType: mime,
              ...(this.kind === "video_note" ? { videoBitsPerSecond: 800_000 } : {}),
              audioBitsPerSecond: 64_000,
            }
          : undefined,
      );
    } catch {
      this.handlers.onError("Браузер не поддерживает запись в этом формате.");
      this.cleanup();
      return;
    }
    this.recorder = recorder;
    this.chunks = [];
    this.waveform = [];
    this.discard = false;
    this.startedAt = Date.now();
    this.elapsedMs = 0;
    recorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) this.chunks.push(event.data);
    };
    recorder.onstop = () => this.finishRecording(recorder);
    recorder.start(250);
    this.startWaveform();
    this.timer = window.setInterval(() => {
      if (!this.isRecording) return;
      this.elapsedMs = Date.now() - this.startedAt;
      if (this.elapsedMs >= this.maxDurationMs) {
        this.stopAndSend();
        return;
      }
      this.emit();
    }, 100);
    this.emit();
  }

  private startWaveform(): void {
    this.stopWaveform();
    if (!this.stream || this.kind !== "voice_note") return;
    try {
      const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return;
      const context = new Ctor();
      const source = context.createMediaStreamSource(this.stream);
      const analyser = context.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);
      this.audioContext = context;
      this.analyser = analyser;
      this.waveTimer = window.setInterval(() => {
        if (!this.analyser || this.waveform.length >= 64) return;
        const data = new Float32Array(this.analyser.fftSize);
        this.analyser.getFloatTimeDomainData(data);
        let sum = 0;
        for (const sample of data) sum += sample * sample;
        const rms = Math.sqrt(sum / data.length);
        this.waveform.push(Math.max(4, Math.min(100, Math.round(rms * 400))));
      }, 120);
    } catch {
      /* waveform is best-effort; server computes canonical waveform */
    }
  }

  private stopWaveform(): void {
    if (this.waveTimer !== null) {
      clearInterval(this.waveTimer);
      this.waveTimer = null;
    }
    this.analyser = null;
    if (this.audioContext) {
      void this.audioContext.close().catch(() => undefined);
      this.audioContext = null;
    }
  }

  stopAndSend(): void {
    if (!this.recorder || !this.isRecording) {
      this.cleanup();
      return;
    }
    if (Date.now() - this.startedAt < 300) {
      this.discard = true;
      this.recorder.stop();
      this.handlers.onError("Запись слишком короткая.");
      return;
    }
    this.discard = false;
    this.recorder.stop();
  }

  cancel(): void {
    if (this.recorder && this.isRecording) {
      this.discard = true;
      this.recorder.stop();
      return;
    }
    this.cleanup();
  }

  closeCamera(): void {
    if (this.recorder && this.isRecording) {
      this.cancel();
      return;
    }
    this.cleanup();
  }

  async switchCamera(): Promise<void> {
    if (this.isRecording) return;
    const next: NoteFacing = this.facing === "user" ? "environment" : "user";
    await this.openCamera(next);
  }

  private finishRecording(recorder: MediaRecorder): void {
    const kind = this.kind;
    const discard = this.discard;
    const chunks = this.chunks;
    const mime = recorder.mimeType || (kind === "video_note" ? "video/webm" : "audio/webm");
    const durationMs = Math.max(0, Date.now() - this.startedAt);
    const waveform = this.waveform.slice(0, 64);
    this.cleanup();
    if (!discard && kind && chunks.length > 0 && durationMs >= 300) {
      this.handlers.onDraft({ kind, blob: new Blob(chunks, { type: mime }), mime, durationMs, waveform });
    }
  }

  cleanup(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.stopWaveform();
    this.recorder = null;
    this.chunks = [];
    this.stopStream();
    this.kind = null;
    this.cameraOpen = false;
    this.elapsedMs = 0;
    this.discard = false;
    this.emit();
  }

  private stopStream(): void {
    if (this.stream) {
      for (const track of this.stream.getTracks()) track.stop();
      this.stream = null;
    }
  }
}
