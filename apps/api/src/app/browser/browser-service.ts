import {
  BrowserPolicyError,
  BrowserWorker,
  PlaywrightBrowserDriver,
  type BrowserActor,
  type BrowserApproval,
  type BrowserDriver,
  type BrowserDriverFactory,
  type BrowserPolicy,
} from "@griha/browser-worker";
import type { ArtifactStore, ArtifactRef, ActorContext } from "@griha/agent-kernel";

export interface BrowserServiceOptions {
  readonly artifacts: ArtifactStore;
  readonly mode: "off" | "shadow" | "enforce";
  readonly policy?: Partial<BrowserPolicy>;
  readonly driverFactory?: BrowserDriverFactory;
  readonly allowedDomains?: readonly string[];
  readonly blockedDomains?: readonly string[];
  readonly headless?: boolean;
  readonly executablePath?: string;
  readonly channel?: string;
  readonly redactScreenshotHook?: (png: Buffer) => Promise<Buffer>;
}

function envList(name: string): string[] {
  return (process.env[name] ?? "").split(",").map((item) => item.trim()).filter(Boolean);
}

function actorOf(actor: ActorContext): BrowserActor {
  return { tenantId: actor.tenantId, userId: actor.userId, scopes: [...actor.scopes] };
}

export class BrowserService {
  readonly worker: BrowserWorker;

  constructor(private readonly options: BrowserServiceOptions) {
    const policy: Partial<BrowserPolicy> = {
      ...(options.allowedDomains || envList("GRIHA_BROWSER_ALLOWED_DOMAINS").length > 0
        ? { allowedDomains: options.allowedDomains ?? envList("GRIHA_BROWSER_ALLOWED_DOMAINS") }
        : {}),
      blockedDomains: options.blockedDomains ?? envList("GRIHA_BROWSER_BLOCKED_DOMAINS"),
      ...(options.policy ?? {}),
    };
    const factory: BrowserDriverFactory = options.driverFactory ?? (async () => {
      const driver = await PlaywrightBrowserDriver.launch({
        headless: options.headless !== false,
        ...(options.executablePath ? { executablePath: options.executablePath } : {}),
        ...(options.channel ? { channel: options.channel } : {}),
      });
      return driver satisfies BrowserDriver;
    });
    this.worker = new BrowserWorker({ driverFactory: factory, artifacts: options.artifacts, policy, ...(options.redactScreenshotHook ? { redactScreenshotHook: options.redactScreenshotHook } : {}) });
  }

  get enabled(): boolean {
    return this.options.mode !== "off";
  }

  private assertEnabled(): void {
    if (!this.enabled) throw new BrowserPolicyError("browser_capability_denied", "browser worker is disabled");
  }

  async open(actor: ActorContext): Promise<string> {
    this.assertEnabled();
    return this.worker.open(actorOf(actor));
  }

  async close(actor: ActorContext, sessionId: string): Promise<boolean> {
    this.assertEnabled();
    return this.worker.close(actorOf(actor), sessionId);
  }

  async read(actor: ActorContext, input: { url?: string; sessionId?: string }): Promise<{ readonly text: string; readonly url?: string; readonly artifactRef: ArtifactRef; readonly sessionId: string; readonly pages: number }> {
    this.assertEnabled();
    const browserActor = actorOf(actor);
    const ephemeral = !input.sessionId;
    const sessionId = input.sessionId ?? (await this.worker.open(browserActor));
    try {
      const result = input.url ? await this.worker.read(browserActor, sessionId, input.url) : await this.worker.read(browserActor, sessionId);
      return { ...result, ...(input.url ? { url: input.url } : {}), sessionId };
    } finally {
      if (ephemeral) await this.worker.close(browserActor, sessionId).catch(() => undefined);
    }
  }

  async screenshot(actor: ActorContext, input: { sessionId?: string; url?: string } = {}): Promise<{ readonly artifactRef: ArtifactRef; readonly redacted: boolean }> {
    this.assertEnabled();
    const browserActor = actorOf(actor);
    const ephemeral = !input.sessionId;
    const sessionId = input.sessionId ?? (await this.worker.open(browserActor));
    try {
      if (input.url) await this.worker.navigate(browserActor, sessionId, input.url);
      return await this.worker.screenshot(browserActor, sessionId);
    } finally {
      if (ephemeral) await this.worker.close(browserActor, sessionId).catch(() => undefined);
    }
  }

  async mutate(actor: ActorContext, input: { sessionId?: string; url?: string; kind: "click" | "fill"; selector: string; value?: string; approval?: BrowserApproval }): Promise<{ readonly ok: true; readonly kind: string }> {
    this.assertEnabled();
    const browserActor = actorOf(actor);
    const ephemeral = !input.sessionId;
    const sessionId = input.sessionId ?? (await this.worker.open(browserActor));
    try {
      if (input.url) await this.worker.navigate(browserActor, sessionId, input.url);
      return await this.worker.mutate(browserActor, sessionId, { kind: input.kind, selector: input.selector, ...(input.value !== undefined ? { value: input.value } : {}) }, input.approval);
    } finally {
      if (ephemeral) await this.worker.close(browserActor, sessionId).catch(() => undefined);
    }
  }

  async download(actor: ActorContext, input: { sessionId?: string; name: string }): Promise<{ readonly name: string; readonly size: number; readonly artifactRef: ArtifactRef }> {
    this.assertEnabled();
    const browserActor = actorOf(actor);
    const ephemeral = !input.sessionId;
    const sessionId = input.sessionId ?? (await this.worker.open(browserActor));
    try {
      return await this.worker.download(browserActor, sessionId, input.name);
    } finally {
      if (ephemeral) await this.worker.close(browserActor, sessionId).catch(() => undefined);
    }
  }

  async closeAll(): Promise<void> {
    await this.worker.closeAll("service_close");
  }
}
