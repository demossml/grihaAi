export interface TtsRequest {
  text: string;
  voice?: string;
  format?: "mp3" | "opus" | "wav";
  signal?: AbortSignal;
}

export interface TtsResult {
  audio: Buffer;
  mime: string;
}

export interface TtsProvider {
  readonly id: string;
  synthesize(req: TtsRequest): Promise<TtsResult>;
}

/** Deterministic silent WAV (8 kHz mono 0.1s) for local dev/tests. */
export class MockTtsProvider implements TtsProvider {
  readonly id = "mock";

  async synthesize(_req: TtsRequest): Promise<TtsResult> {
    const sampleRate = 8000;
    const samples = 800;
    const data = Buffer.alloc(samples * 2);
    const header = Buffer.alloc(44);
    header.write("RIFF", 0);
    header.writeUInt32LE(36 + data.length, 4);
    header.write("WAVE", 8);
    header.write("fmt ", 12);
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20);
    header.writeUInt16LE(1, 22);
    header.writeUInt32LE(sampleRate, 24);
    header.writeUInt32LE(sampleRate * 2, 28);
    header.writeUInt16LE(2, 32);
    header.writeUInt16LE(16, 34);
    header.write("data", 36);
    header.writeUInt32LE(data.length, 40);
    return { audio: Buffer.concat([header, data]), mime: "audio/wav" };
  }
}

/** OpenAI-compatible /audio/speech adapter. */
export class OpenAiCompatibleTtsProvider implements TtsProvider {
  readonly id = "openai-compatible";

  constructor(private readonly opts: { baseUrl: string; apiKey: string; model?: string; fetchImpl?: typeof fetch }) {}

  async synthesize(req: TtsRequest): Promise<TtsResult> {
    const fetchImpl = this.opts.fetchImpl ?? fetch;
    const format = req.format ?? "mp3";
    const res = await fetchImpl(`${this.opts.baseUrl.replace(/\/+$/, "")}/audio/speech`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${this.opts.apiKey}` },
      body: JSON.stringify({
        model: this.opts.model ?? "tts-1",
        input: req.text.slice(0, 4000),
        voice: req.voice ?? "alloy",
        response_format: format,
      }),
      ...(req.signal ? { signal: req.signal } : {}),
    });
    if (!res.ok) throw new Error(`tts_http_${res.status}`);
    const audio = Buffer.from(await res.arrayBuffer());
    return { audio, mime: format === "mp3" ? "audio/mpeg" : `audio/${format}` };
  }
}
