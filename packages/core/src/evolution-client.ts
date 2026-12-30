export interface EvolutionClientOptions {
  url: string;
  token: string;
  timeoutMs?: number;
}

export class EvolutionClientError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

export class EvolutionClient {
  private readonly url: string;
  private readonly token: string;
  private readonly timeoutMs: number;

  constructor(opts: EvolutionClientOptions) {
    this.url = opts.url.replace(/\/+$/, "");
    this.token = opts.token;
    this.timeoutMs = opts.timeoutMs ?? 30_000;
  }

  get configured(): boolean {
    return Boolean(this.url && this.token);
  }

  private async request<T>(
    method: "GET" | "POST",
    path: string,
    body?: Record<string, unknown>,
  ): Promise<T> {
    if (!this.configured) throw new EvolutionClientError("evolution_not_configured");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await fetch(`${this.url}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${this.token}`,
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: controller.signal,
      });
      const text = await res.text();
      let parsed: unknown = null;
      try {
        parsed = text ? JSON.parse(text) : null;
      } catch {
        parsed = null;
      }
      if (!res.ok) {
        const record = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
        const error = typeof record.error === "string" ? record.error : `http_${res.status}`;
        throw new EvolutionClientError(error, res.status);
      }
      return parsed as T;
    } catch (err) {
      if (err instanceof EvolutionClientError) throw err;
      if (controller.signal.aborted) throw new EvolutionClientError("evolution_timeout");
      throw new EvolutionClientError(err instanceof Error ? err.message : "evolution_request_failed");
    } finally {
      clearTimeout(timer);
    }
  }

  async startInvestigation(input: {
    trigger?: string;
    question?: string;
    scope?: Record<string, unknown>;
    context?: Record<string, unknown>;
    budget?: Record<string, unknown>;
  }): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>("POST", "/api/v1/investigations", {
      trigger: input.trigger ?? "manual",
      ...(input.question ? { question: input.question } : {}),
      ...(input.scope ? { scope: input.scope } : {}),
      ...(input.context ? { context: input.context } : {}),
      ...(input.budget ? { budget: input.budget } : {}),
    });
  }

  async getInvestigation(investigationId: string): Promise<Record<string, unknown>> {
    return this.request("GET", `/api/v1/investigations/${encodeURIComponent(investigationId)}`);
  }

  async getReport(reportId: string): Promise<Record<string, unknown>> {
    return this.request("GET", `/api/v1/reports/${encodeURIComponent(reportId)}`);
  }

  async listErrors(status?: string, limit?: number): Promise<Record<string, unknown>> {
    const params = new URLSearchParams();
    if (status) params.set("status", status);
    if (limit !== undefined) params.set("limit", String(limit));
    const query = params.toString();
    return this.request("GET", `/api/v1/errors${query ? `?${query}` : ""}`);
  }

  async logsQuery(filters: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.request("POST", "/api/v1/logs/query", filters);
  }

  async logsSql(query: string): Promise<Record<string, unknown>> {
    return this.request("POST", "/api/v1/logs/sql", { query });
  }

  async cancelInvestigation(investigationId: string): Promise<Record<string, unknown>> {
    return this.request("POST", `/api/v1/investigations/${encodeURIComponent(investigationId)}/cancel`, {});
  }

  async proposePatch(input: {
    findingId: string;
    title: string;
    spec: string;
    targetPaths: string[];
    acceptanceTest: string;
    context?: string;
    agent?: boolean;
  }): Promise<Record<string, unknown>> {
    return this.request("POST", "/api/v1/patches", {
      findingId: input.findingId,
      title: input.title,
      spec: input.spec,
      targetPaths: input.targetPaths,
      acceptanceTest: input.acceptanceTest,
      ...(input.context ? { context: input.context } : {}),
      ...(input.agent ? { agent: true } : {}),
    });
  }

  async listPatches(): Promise<Record<string, unknown>> {
    return this.request("GET", "/api/v1/patches");
  }

  async getPatch(patchId: string): Promise<Record<string, unknown>> {
    return this.request("GET", `/api/v1/patches/${encodeURIComponent(patchId)}`);
  }

  async pollGithubIssues(): Promise<Record<string, unknown>> {
    return this.request("POST", "/api/v1/github/poll", {});
  }

  async archiveState(label?: string): Promise<Record<string, unknown>> {
    return this.request("POST", "/api/v1/github/state", label ? { label } : {});
  }

  async selfUpdate(): Promise<Record<string, unknown>> {
    return this.request("POST", "/api/v1/self-update", {});
  }

  async githubSync(): Promise<Record<string, unknown>> {
    return this.request("POST", "/api/v1/github/sync", {});
  }

  async autonomyStatus(): Promise<Record<string, unknown>> {
    return this.request("GET", "/api/v1/autonomy/status");
  }

  async pauseAutonomy(paused: boolean): Promise<Record<string, unknown>> {
    return this.request("POST", "/api/v1/autonomy/pause", { paused });
  }
}

export function createEvolutionClientFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): EvolutionClient | undefined {
  const url = env.EVOLUTION_URL?.trim() ?? "";
  const token = env.EVOLUTION_AGENT_TOKEN?.trim() ?? "";
  if (!url || !token) return undefined;
  return new EvolutionClient({ url, token });
}
