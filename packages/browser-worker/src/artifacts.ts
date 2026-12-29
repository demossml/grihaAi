import type { ArtifactRef, ArtifactStore } from "@griha/agent-kernel";

export interface BrowserArtifactLimits {
  readonly maxTextBytes: number;
  readonly maxImageBytes: number;
  readonly allowedTypes: readonly string[];
}

export const DEFAULT_BROWSER_ARTIFACT_LIMITS: BrowserArtifactLimits = {
  maxTextBytes: 128 * 1024,
  maxImageBytes: 2 * 1024 * 1024,
  allowedTypes: ["text", "json", "screenshot", "html"],
};

export class BrowserArtifactWriter {
  constructor(
    private readonly artifacts: ArtifactStore,
    private readonly limits: BrowserArtifactLimits = DEFAULT_BROWSER_ARTIFACT_LIMITS,
  ) {}

  async saveText(input: { tenantId: string; ownerUserId?: string; kind: "text" | "json" | "html"; content: string; summary?: string }): Promise<ArtifactRef> {
    if (!this.limits.allowedTypes.includes(input.kind)) throw new Error("browser_artifact_type_denied");
    return this.artifacts.put({
      tenantId: input.tenantId,
      ...(input.ownerUserId ? { ownerUserId: input.ownerUserId } : {}),
      kind: input.kind,
      mime: input.kind === "json" ? "application/json" : input.kind === "html" ? "text/html" : "text/plain",
      data: input.content,
      ...(input.summary ? { summary: input.summary } : {}),
      maxBytes: this.limits.maxTextBytes,
    });
  }

  async saveScreenshot(input: { tenantId: string; ownerUserId?: string; png: Buffer; summary?: string }): Promise<ArtifactRef> {
    if (!this.limits.allowedTypes.includes("screenshot")) throw new Error("browser_artifact_type_denied");
    return this.artifacts.put({
      tenantId: input.tenantId,
      ...(input.ownerUserId ? { ownerUserId: input.ownerUserId } : {}),
      kind: "screenshot",
      mime: "image/png",
      data: input.png,
      ...(input.summary ? { summary: input.summary } : {}),
      maxBytes: this.limits.maxImageBytes,
    });
  }
}
