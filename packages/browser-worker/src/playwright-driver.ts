import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import type { BrowserDriver } from "./session.js";

export interface PlaywrightDriverOptions {
  readonly headless?: boolean;
  readonly channel?: string;
  readonly executablePath?: string;
  readonly maxDownloadBytes?: number;
}

export class PlaywrightBrowserDriver implements BrowserDriver {
  private policyGuard?: (url: string) => void;

  private constructor(
    private readonly browser: Browser,
    private readonly context: BrowserContext,
    private readonly page: Page,
  ) {}

  configurePolicy(validator: (url: string) => void): void {
    this.policyGuard = validator;
    void this.context.route("**/*", async (route) => {
      try {
        const requestUrl = route.request().url();
        if (!requestUrl.startsWith("data:") && !requestUrl.startsWith("blob:")) this.policyGuard?.(requestUrl);
        await route.continue();
      } catch {
        await route.abort("blockedbyclient");
      }
    });
  }

  static async launch(input: PlaywrightDriverOptions = {}): Promise<BrowserDriver> {
    const browser = await chromium.launch({
      headless: input.headless !== false,
      ...(input.channel ? { channel: input.channel } : {}),
      ...(input.executablePath ? { executablePath: input.executablePath } : {}),
    });
    const context = await browser.newContext({
      acceptDownloads: true,
      javaScriptEnabled: true,
      ignoreHTTPSErrors: false,
      viewport: { width: 1280, height: 800 },
    });
    const page = await context.newPage();
    return new PlaywrightBrowserDriver(browser, context, page);
  }

  async goto(url: string, timeoutMs: number): Promise<void> {
    this.policyGuard?.(url);
    await this.page.goto(url, { waitUntil: "domcontentloaded", timeout: timeoutMs });
    this.policyGuard?.(this.page.url());
  }

  async readText(maxChars: number): Promise<string> {
    const text = await this.page.locator("body").innerText({ timeout: 5_000 }).catch(() => this.page.content());
    return text.slice(0, maxChars);
  }

  async screenshot(): Promise<Buffer> {
    return this.page.screenshot({ type: "png", fullPage: false });
  }

  async click(selector: string): Promise<void> {
    await this.page.click(selector, { timeout: 10_000 });
  }

  async fill(selector: string, value: string): Promise<void> {
    await this.page.fill(selector, value, { timeout: 10_000 });
  }

  async download(name: string): Promise<{ name: string; size: number; content?: Buffer }> {
    const metadata = await this.page.evaluate((fileName) => {
      const links = [...document.querySelectorAll<HTMLAnchorElement>("a[download]")];
      const link = links.find((item) => item.download === fileName || item.href.endsWith(fileName));
      return link ? { href: link.href, name: link.download || fileName } : null;
    }, name);
    if (!metadata) return { name, size: 0 };
    this.policyGuard?.(metadata.href);
    const response = await this.page.request.get(metadata.href, { timeout: 15_000, maxRedirects: 0 });
    if (response.status() >= 300 && response.status() < 400) throw new Error("browser_download_redirect_denied");
    const buffer = await response.body();
    return { name: metadata.name, size: buffer.byteLength, content: buffer };
  }

  async close(): Promise<void> {
    await this.context.close().catch(() => undefined);
    await this.browser.close().catch(() => undefined);
  }
}
