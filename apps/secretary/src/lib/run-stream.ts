/** API client + SSE subscription for the Action Center, runs and artifacts (PR-09). */

export interface ActionCenterRun {
  runId: string;
  tenantId: string;
  userId: string;
  planId: string;
  planHash?: string;
  workflowName?: string;
  status: string;
  attempt: number;
  maxAttempts: number;
  state: unknown;
  output?: unknown;
  error?: string;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
  nodeCount?: number;
}

export interface ActionCenterApproval {
  id: string;
  source: "kernel" | "legacy";
  runId?: string;
  nodeId?: string;
  action: string;
  status: string;
  reason: string;
  createdAt: string;
  expiresAt?: string;
  decidedBy?: string;
}

export interface ActionCenterArtifact {
  id: string;
  tenantId: string;
  kind: string;
  mime: string;
  sizeBytes: number;
  sha256: string;
  summary?: string;
  createdAt: string;
  expiresAt?: string;
}

export interface ActionCenterItem {
  id: string;
  type: "run" | "approval" | "artifact";
  status: string;
  title: string;
  subtitle?: string;
  createdAt: string;
  updatedAt: string;
  runId?: string;
  nodeId?: string;
  error?: string;
  source?: string;
}

export interface ActionCenterSnapshot {
  ok: boolean;
  runs: ActionCenterRun[];
  approvals: ActionCenterApproval[];
  artifacts: ActionCenterArtifact[];
  items: ActionCenterItem[];
  counts: {
    active: number;
    waiting: number;
    failed: number;
    completed: number;
    pendingApprovals: number;
    artifacts: number;
  };
}

export interface RunNodeDetail {
  runId: string;
  nodeId: string;
  status: string;
  attempt: number;
  input?: unknown;
  output?: unknown;
  error?: string;
  updatedAt: string;
}

export interface RunEffectDetail {
  effectId: string;
  runId: string;
  nodeId: string;
  toolName: string;
  sideEffect: string;
  status: string;
  error?: string;
  createdAt: string;
  committedAt?: string;
}

export interface RunDetail extends ActionCenterRun {
  nodes: RunNodeDetail[];
  effects: RunEffectDetail[];
}

export interface ArtifactDetail {
  artifact: ActionCenterArtifact;
  text?: string;
  contentBase64?: string;
}

export type FetchJson = <T>(path: string, options?: RequestInit) => Promise<T>;

export class ActionCenterClient {
  constructor(private readonly request: FetchJson) {}

  load(): Promise<ActionCenterSnapshot> {
    return this.request<ActionCenterSnapshot>("/action-center");
  }

  getRun(runId: string): Promise<{ ok: boolean; run: ActionCenterRun; nodes: RunNodeDetail[]; effects: RunEffectDetail[] }> {
    return this.request(`/runs/${encodeURIComponent(runId)}`);
  }

  createRun(input: { planId?: string; workflowName?: string; nodes: Array<{ id: string; kind: string; toolName?: string; input?: unknown; dependsOn?: string[] }> }): Promise<{ ok: boolean; run: ActionCenterRun }> {
    return this.request("/runs", { method: "POST", body: JSON.stringify(input) });
  }

  pauseRun(runId: string): Promise<{ ok: boolean; run: ActionCenterRun }> {
    return this.request(`/runs/${encodeURIComponent(runId)}/pause`, { method: "POST" });
  }

  resumeRun(runId: string): Promise<{ ok: boolean; run: ActionCenterRun }> {
    return this.request(`/runs/${encodeURIComponent(runId)}/resume`, { method: "POST" });
  }

  cancelRun(runId: string): Promise<{ ok: boolean; run: ActionCenterRun }> {
    return this.request(`/runs/${encodeURIComponent(runId)}/cancel`, { method: "POST" });
  }

  listArtifacts(limit = 50): Promise<{ ok: boolean; artifacts: ActionCenterArtifact[] }> {
    return this.request(`/artifacts?limit=${limit}`);
  }

  getArtifact(id: string): Promise<{ ok: boolean } & ArtifactDetail> {
    return this.request(`/artifacts/${encodeURIComponent(id)}`);
  }

  deleteArtifact(id: string): Promise<{ ok: boolean }> {
    return this.request(`/artifacts/${encodeURIComponent(id)}`, { method: "DELETE" });
  }

  subscribe(onChange: () => void, onError?: (error: unknown) => void): () => void {
    if (typeof EventSource === "undefined") return () => undefined;
    const base = location.pathname.startsWith("/pult/app") ? "/pult/api/app" : "/api/app";
    const source = new EventSource(`${base}/action-center/stream`);
    const listener = (): void => onChange();
    source.addEventListener("action-center", listener);
    source.onerror = (event) => onError?.(event);
    return () => {
      source.removeEventListener("action-center", listener);
      source.close();
    };
  }
}
