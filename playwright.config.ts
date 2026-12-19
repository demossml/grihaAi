import fs from "node:fs";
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
    launchOptions: {
      args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
      ...(executablePath ? { executablePath } : {}),
    },
  },
  webServer: {
    command: "node e2e/fixture-server.mjs",
    url: "http://127.0.0.1:8795/api/app/meta",
    reuseExistingServer: false,
    timeout: 30_000,
  },
});
