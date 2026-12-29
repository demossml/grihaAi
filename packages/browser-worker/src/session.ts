import { randomUUID } from "node:crypto";
import type { ArtifactRef, ArtifactStore } from "@griha/agent-kernel";
import {
  BrowserPolicyError,
  DEFAULT_BROWSER_POLICY,
  assertBrowserCapability,
  assertDownloadSize,
  assertMutationApproval,
  assertSafeDownloadName,
  validateBrowserUrl,
  type BrowserPolicy,
} from "./policy.js";
import { redactBrowserText } from "./redaction.js";
import { BrowserArtifactWriter } from "./artifacts.js";

export interface BrowserActor {
  readonly tenantId: string;
  readonly userId: string;
  readonly scopes: readonly string[];
}

export interface BrowserApproval {
  readonly approved: boolean;
  readonly approvalId: string;
}

export interface BrowserDriver {
  goto(url: string, timeoutMs: number): Promise<void>;
  readText(maxChars: number): Promise<string>;
  screenshot(): Promise<Buffer>;
  click(selector: string): Promise<void>;
  fill(selector: string, value: string): Promise<void>;
  download(name: string): Promise<{ name: string; size: number; content?: Buffer }>;
  configurePolicy?(validator: (url: string) => void): void;
  close(): Promise<void>;
}

export type BrowserDriverFactory = (input: { tenantId: string; userId: string; sessionId: string }) => Promise<BrowserDriver>;

export interface BrowserSession {
  readonly sessionId: string;
  readonly tenantId: string;
  readonly userId: string;
  pages: number;
  readonly driver: BrowserDriver;
  createdAt: string;
}

export interface BrowserReadResult {
  readonly url: string;
  readonly text: string;
  readonly artifactRef: ArtifactRef;
  readonly pages: number;
}

export class BrowserWorker {
  private readonly sessions = new Map<string, BrowserSession>();
  private readonly policy: BrowserPolicy;
  private readonly artifacts: BrowserArtifactWriter;

  constructor(
    private readonly options: {
      readonly driverFactory: BrowserDriverFactory;
      readonly artifacts: ArtifactStore;
      readonly policy?: Partial<BrowserPolicy>;
      readonly now?: () => Date;
      readonly redactScreenshotHook?: (png: Buffer) => Promise<Buffer>;
    },
  ) {
    this.policy = { ...DEFAULT_BROWSER_POLICY, ...(options.policy ?? {}) };
    this.artifacts = new BrowserArtifactWriter(options.artifacts, {
      maxTextBytes: this.policy.maxOutputBytes * 2,
      maxImageBytes: this.policy.maxDownloadsBytes,
      allowedTypes: ["text", "json", "html", "screenshot"],
    });
  }

  async open(actor: BrowserActor): Promise<string> {
    assertBrowserCapability(actor.scopes, "browser:read");
    const activeForTenant = [...this.sessions.values()].filter((session) => session.tenantId === actor.tenantId).length;
    if (activeForTenant >= this.policy.maxSessionsPerTenant) throw new BrowserPolicyError("browser_session_limit", "browser session limit reached for tenant");
    const sessionId = `bs_${randomUUID()}`;
    const driver = await this.options.driverFactory({ tenantId: actor.tenantId, userId: actor.userId, sessionId });
    driver.configurePolicy?.((url) => validateBrowserUrl(url, this.policy));
    this.sessions.set(sessionId, {
      sessionId,
      tenantId: actor.tenantId,
      userId: actor.userId,
      pages: 0,
      driver,
      createdAt: (this.options.now ?? (() => new Date()))().toISOString(),
    });
    return sessionId;
  }

  getSession(sessionId: string, actor: BrowserActor): BrowserSession {
    const session = this.sessions.get(sessionId);
    if (!session || session.tenantId !== actor.tenantId || session.userId !== actor.userId) {
      throw new BrowserPolicyError("browser_capability_denied", "browser session not found for actor");
    }
    return session;
  }

  async navigate(actor: BrowserActor, sessionId: string, url: string): Promise<{ url: string; pages: number }> {
    assertBrowserCapability(actor.scopes, "browser:read");
    const session = this.getSession(sessionId, actor);
    const validated = validateBrowserUrl(url, this.policy);
    if (session.pages >= this.policy.maxPages) throw new BrowserPolicyError("browser_page_limit", "browser page limit reached");
    await session.driver.goto(validated.toString(), this.policy.timeoutMs);
    session.pages += 1;
    return { url: validated.toString(), pages: session.pages };
  }

  async read(actor: BrowserActor, sessionId: string, url?: string): Promise<BrowserReadResult> {
    assertBrowserCapability(actor.scopes, "browser:read");
    const session = this.getSession(sessionId, actor);
    if (url) await this.navigate(actor, sessionId, url);
    const raw = await session.driver.readText(this.policy.maxOutputBytes);
    const text = redactBrowserText(raw, this.policy.maxOutputBytes);
    const artifactRef = await this.artifacts.saveText({ tenantId: actor.tenantId, ownerUserId: actor.userId, kind: "text", content: text, summary: `browser read (${text.length} chars)` });
    return { url: url ?? "", text, artifactRef, pages: session.pages };
  }

  async screenshot(actor: BrowserActor, sessionId: string): Promise<{ artifactRef: ArtifactRef; redacted: boolean }> {
    assertBrowserCapability(actor.scopes, "browser:read");
    if (this.policy.redactScreenshots && !this.options.redactScreenshotHook) {
      throw new BrowserPolicyError("browser_screenshot_redaction_unavailable", "screenshot redaction hook is required by policy");
    }
    const session = this.getSession(sessionId, actor);
    const raw = await session.driver.screenshot();
    const png = this.options.redactScreenshotHook ? await this.options.redactScreenshotHook(raw) : raw;
    const artifactRef = await this.artifacts.saveScreenshot({ tenantId: actor.tenantId, ownerUserId: actor.userId, png, summary: `browser screenshot (${png.byteLength} bytes)` });
    return { artifactRef, redacted: Boolean(this.options.redactScreenshotHook) };
  }

  async mutate(actor: BrowserActor, sessionId: string, action: { readonly kind: "click" | "fill"; readonly selector: string; readonly value?: string }, approval?: BrowserApproval): Promise<{ ok: true; kind: string }> {
    assertBrowserCapability(actor.scopes, "browser:write");
    assertMutationApproval({ requireApproval: this.policy.requireApprovalForMutations, ...(approval ? { approval } : {}) });
    const session = this.getSession(sessionId, actor);
    if (action.kind === "click") await session.driver.click(action.selector);
    else await session.driver.fill(action.selector, action.value ?? "");
    return { ok: true, kind: action.kind };
  }

  async download(actor: BrowserActor, sessionId: string, name: string): Promise<{ name: string; size: number; artifactRef: ArtifactRef }> {
    assertBrowserCapability(actor.scopes, "browser:read");
    const session = this.getSession(sessionId, actor);
    const safeName = assertSafeDownloadName(name);
    const result = await session.driver.download(safeName);
    assertDownloadSize(result.size, this.policy);
    const content = result.content ?? Buffer.alloc(0);
    assertDownloadSize(Math.max(result.size, content.byteLength), this.policy);
    const artifactRef = await this.options.artifacts.put({
      tenantId: actor.tenantId,
      ownerUserId: actor.userId,
      kind: "browser_download",
      mime: "application/octet-stream",
      data: content,
      summary: `download ${safeName} (${result.size} bytes)`,
      maxBytes: this.policy.maxDownloadsBytes,
    });
    return { name: safeName, size: result.size, artifactRef };
  }

  async close(actor: BrowserActor, sessionId: string): Promise<boolean> {
    const session = this.sessions.get(sessionId);
    if (!session || session.tenantId !== actor.tenantId || session.userId !== actor.userId) return false;
    await session.driver.close().catch(() => undefined);
    this.sessions.delete(sessionId);
    return true;
  }

  async closeAll(reason: string): Promise<void> {
    for (const session of [...this.sessions.values()]) {
      await session.driver.close().catch(() => undefined);
      this.sessions.delete(session.sessionId);
    }
    void reason;
  }

  activeSessionCount(): number {
    return this.sessions.size;
  }

  policySnapshot(): BrowserPolicy {
    return this.policy;
  }
}
