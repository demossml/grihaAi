import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";

export interface AcpClientOptions {
  command: string;
  args?: string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  onNotification?: (method: string, params: unknown) => void;
  onServerRequest?: (method: string, params: unknown) => Promise<unknown> | unknown;
}

const ACP_ENV_ALLOWLIST = ["PATH", "HOME", "TMPDIR", "TEMP", "LANG", "LC_ALL", "LC_CTYPE", "TERM"] as const;

function sanitizedAcpEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of ACP_ENV_ALLOWLIST) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  return env;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

export class AcpProcessClient {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly pending = new Map<number, PendingRequest>();
  private nextId = 1;
  private buffer = "";
  private closed = false;
  private readonly timeoutMs: number;
  private readonly onNotification?: AcpClientOptions["onNotification"];
  private readonly onServerRequest?: AcpClientOptions["onServerRequest"];

  constructor(options: AcpClientOptions) {
    this.timeoutMs = Math.min(60_000, Math.max(1000, options.timeoutMs ?? 15_000));
    this.onNotification = options.onNotification;
    this.onServerRequest = options.onServerRequest;
    const env = { ...sanitizedAcpEnv(), ...(options.env ?? {}) };
    this.child = spawn(options.command, options.args ?? [], { cwd: options.cwd, env, shell: false, stdio: ["pipe", "pipe", "pipe"] });
    this.child.stdout.setEncoding("utf8");
    this.child.stdout.on("data", (chunk: string) => this.onData(chunk));
    this.child.on("exit", (code) => this.failAll(new Error(`acp_exit:${code ?? "unknown"}`)));
    this.child.on("error", (error) => this.failAll(error));
  }

  private failAll(error: Error): void {
    this.closed = true;
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(error);
      this.pending.delete(id);
    }
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    let index = this.buffer.indexOf("\n");
    while (index >= 0) {
      const line = this.buffer.slice(0, index).trim();
      this.buffer = this.buffer.slice(index + 1);
      if (line) this.handleLine(line);
      index = this.buffer.indexOf("\n");
    }
  }

  private handleLine(line: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      return;
    }
    if (!parsed || typeof parsed !== "object") return;
    const record = parsed as { id?: number | string; method?: string; params?: unknown; result?: unknown; error?: { message?: string } };
    if (typeof record.method === "string") {
      if (record.id === undefined || record.id === null) {
        this.onNotification?.(record.method, record.params);
        return;
      }
      if (typeof record.id !== "number" || !this.pending.has(record.id)) {
        Promise.resolve(this.onServerRequest?.(record.method, record.params))
          .then((result) => this.write({ jsonrpc: "2.0", id: record.id, result }))
          .catch((error: unknown) => this.write({ jsonrpc: "2.0", id: record.id, error: { code: -32601, message: error instanceof Error ? error.message : "method_not_supported" } }));
        return;
      }
    }
    if (typeof record.id !== "number") return;
    const pending = this.pending.get(record.id);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pending.delete(record.id);
    if (record.error) pending.reject(new Error(record.error.message ?? "acp_error"));
    else pending.resolve(record.result);
  }

  private write(payload: Record<string, unknown>): void {
    if (this.closed) return;
    try {
      this.child.stdin.write(`${JSON.stringify(payload)}\n`);
    } catch {
      // child exited; pending requests will be rejected by exit handler
    }
  }

  request(method: string, params: Record<string, unknown> = {}, timeoutMs?: number): Promise<unknown> {
    if (this.closed) return Promise.reject(new Error("acp_closed"));
    const id = this.nextId++;
    const { promise, resolve, reject } = Promise.withResolvers<unknown>();
    const timer = setTimeout(() => {
      this.pending.delete(id);
      reject(new Error("acp_timeout"));
    }, timeoutMs ?? this.timeoutMs);
    this.pending.set(id, { resolve, reject, timer });
    this.write({ jsonrpc: "2.0", id, method, params });
    return promise;
  }

  async initialize(): Promise<unknown> {
    return this.request("initialize", { protocolVersion: 1, clientInfo: { name: "griha", version: "0.1.0" } });
  }

  async sessionNew(workspaceRoot?: string): Promise<{ sessionId?: string }> {
    const result = await this.request("session/new", { ...(workspaceRoot ? { cwd: workspaceRoot } : {}) });
    return result && typeof result === "object" ? (result as { sessionId?: string }) : {};
  }

  async sessionLoad(sessionId: string, workspaceRoot?: string): Promise<unknown> {
    return this.request("session/load", { sessionId, ...(workspaceRoot ? { cwd: workspaceRoot } : {}) });
  }

  async prompt(sessionId: string, text: string): Promise<unknown> {
    return this.request("session/prompt", { sessionId, prompt: [{ type: "text", text }] }, Math.max(this.timeoutMs, 60_000));
  }

  async cancel(sessionId: string): Promise<void> {
    await this.request("session/cancel", { sessionId });
  }

  close(): void {
    this.closed = true;
    try {
      this.child.kill("SIGTERM");
    } catch {
      // already exited
    }
  }
}
