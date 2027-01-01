import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { defineConfig } from "@playwright/test";

function chromeExecutable(): string | undefined {
  const candidates = [
    process.env.PLAYWRIGHT_CHROME_PATH,
    process.platform === "darwin"
      ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
      : undefined,
  ].filter((value): value is string => Boolean(value));
  return candidates.find((candidate) => fs.existsSync(candidate));
}

function ensureFakeAudio(): string {
  const file = path.join(os.tmpdir(), "griha-e2e-tone.wav");
  const sampleRate = 48_000;
  const seconds = 4;
  const data = Buffer.alloc(sampleRate * seconds * 2);
  for (let i = 0; i < sampleRate * seconds; i++) {
    const t = i / sampleRate;
    const amp = t >= 0.6 && t < 2.2 ? Math.round(Math.sin(2 * Math.PI * 440 * t) * 12_000) : 0;
    data.writeInt16LE(amp, i * 2);
  }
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
  fs.writeFileSync(file, Buffer.concat([header, data]));
  return file;
}

function ensureFakeVideo(): string {
  const file = path.join(os.tmpdir(), "griha-e2e-circle.y4m");
  const width = 320;
  const height = 240;
  const fps = 10;
  const frameCount = 20;
  const ySize = width * height;
  const uvSize = (width / 2) * (height / 2);
  const frame = Buffer.alloc(ySize + uvSize * 2);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      frame[y * width + x] = ((x + y) % 2 === 0 ? 190 : 80);
    }
  }
  frame.fill(128, ySize, ySize + uvSize * 2);
  const chunks: Buffer[] = [Buffer.from(`YUV4MPEG2 W${width} H${height} F${fps}:1 Ip A1:1 C420jpeg\n`, "ascii")];
  const frameTag = Buffer.from("FRAME\n", "ascii");
  for (let i = 0; i < frameCount; i += 1) chunks.push(frameTag, frame);
  fs.writeFileSync(file, Buffer.concat(chunks));
  return file;
}

const fakeAudio = ensureFakeAudio();
const fakeVideo = ensureFakeVideo();
const executablePath = chromeExecutable();

export default defineConfig({
  testDir: "./e2e",
  timeout: 45_000,
  expect: { timeout: 10_000 },
  workers: 1,
  reporter: [["list"]],
  use: {
    baseURL: "http://127.0.0.1:8795",
    headless: true,
    viewport: { width: 390, height: 844 },
    permissions: ["camera", "microphone"],
    launchOptions: {
      args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", `--use-file-for-fake-audio-capture=${fakeAudio}`, `--use-file-for-fake-video-capture=${fakeVideo}`],
      ...(executablePath ? { executablePath } : {}),
    },
  },
  webServer: {
    command: "npm run build -w apps/api && node e2e/fixture-server.mjs",
    url: "http://127.0.0.1:8795/api/app/meta",
    reuseExistingServer: false,
    timeout: 30_000,
  },
});
