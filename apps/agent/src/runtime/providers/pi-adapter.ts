/**
 * Adapter for the pi.dev AgentSession. The session loop itself stays in the
 * platform; this boundary gives orchestration a capability manifest and a
 * uniform prompt/health surface.
 */
import {
  DEFAULT_CAPABILITIES,
  type ProviderAdapter,
  type ProviderCapabilities,
  type ProviderPromptRequest,
  type ProviderPromptResult,
} from "./types.js";

export interface PiSessionPort {
  prompt(text: string): Promise<string>;
  cancel?(): Promise<void>;
}

export interface PiProviderAdapterOptions {
  id?: string;
  model: string;
  configured: boolean;
  session?: PiSessionPort;
  capabilities?: Partial<ProviderCapabilities>;
  /** Injected for tests; production uses the attached pi session. */
  call?: (request: ProviderPromptRequest) => Promise<ProviderPromptResult>;
}

export class PiProviderAdapter implements ProviderAdapter {
  readonly id: string;
  readonly kind = "pi";
  readonly capabilities: ProviderCapabilities;
  private readonly options: PiProviderAdapterOptions;

  constructor(options: PiProviderAdapterOptions) {
    this.options = options;
    this.id = options.id ?? `pi:${options.model}`;
    this.capabilities = {
      ...DEFAULT_CAPABILITIES,
      tools: true,
      streaming: false,
      ...options.capabilities,
    };
  }

  async prompt(request: ProviderPromptRequest): Promise<ProviderPromptResult> {
    if (this.options.call) return this.options.call(request);
    const session = this.options.session;
    if (!session) {
      throw new Error(`pi session is not attached for provider ${this.id}`);
    }
    const text = request.messages
      .map((m) => (m.role === "system" ? `[system]\n${m.content}` : m.content))
      .join("\n\n");
    const reply = await session.prompt(text);
    return { text: reply };
  }

  async cancel(sessionId: string): Promise<void> {
    void sessionId;
    await this.options.session?.cancel?.();
  }

  async healthCheck(): Promise<{ ok: boolean; status: "configured" | "not_configured"; passive: true }> {
    return {
      ok: this.options.configured,
      status: this.options.configured ? "configured" : "not_configured",
      passive: true,
    };
  }
}

/** Build an adapter around a plain model call function (used by model router/tests). */
export function createPiProviderAdapter(options: PiProviderAdapterOptions): PiProviderAdapter {
  return new PiProviderAdapter(options);
}
