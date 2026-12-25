import path from "node:path";
import { defaultSandboxPolicy, RuntimeManager } from "@griha/runtime";

interface ClaimedJob {
  id: string;
  kind: string;
  command: string;
  args: string[];
  cwd?: string;
  timeoutMs?: number;
  leaseToken?: string;
}

const apiUrl = (process.env.GRIHA_API_URL?.trim() || "http://127.0.0.1:8787").replace(/\/+$/, "");
const executorId = process.env.GRIHA_REMOTE_EXECUTOR_ID?.trim() || "";
const token = process.env.GRIHA_REMOTE_EXECUTOR_TOKEN?.trim() || "";
const workspaceRoot = path.resolve(process.env.GRIHA_REMOTE_WORKSPACE_ROOT?.trim() || process.cwd());
const pollMs = Math.min(30_000, Math.max(250, Number(process.env.GRIHA_REMOTE_POLL_MS ?? "2000") || 2000));
const allowHost = process.env.GRIHA_SANDBOX_ALLOW_HOST === "1";
const runtime = new RuntimeManager({ env: process.env });

if (!executorId || !token) {
  console.error("GRIHA_REMOTE_EXECUTOR_ID and GRIHA_REMOTE_EXECUTOR_TOKEN are required");
  process.exit(1);
}

async function callApi(pathname: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${apiUrl}/api/app${pathname}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...(init.headers ?? {}),
    },
  });
}

async function heartbeat(): Promise<void> {
  const res = await callApi("/acp/executor/heartbeat", {
    method: "POST",
    body: JSON.stringify({ status: "active", capabilities: { workspaceRoot, host: process.platform, arch: process.arch } }),
  });
  if (!res.ok) throw new Error(`heartbeat_http_${res.status}`);
}

async function claim(): Promise<ClaimedJob | null> {
  const res = await callApi("/acp/executor/claim", { method: "POST", body: JSON.stringify({}) });
  if (res.status === 204) return null;
  if (!res.ok) throw new Error(`claim_http_${res.status}`);
  const body = (await res.json()) as { job?: ClaimedJob | null };
  return body.job ?? null;
}

async function postResult(jobId: string, input: { status: "completed" | "failed"; result?: unknown; error?: string; leaseToken?: string }): Promise<void> {
  const res = await callApi(`/acp/executor/jobs/${encodeURIComponent(jobId)}/result`, { method: "POST", body: JSON.stringify(input) });
  if (!res.ok) throw new Error(`result_http_${res.status}`);
}

async function execute(job: ClaimedJob): Promise<{ status: "completed" | "failed"; result?: unknown; error?: string }> {
  const cwd = job.cwd ? path.resolve(workspaceRoot, job.cwd) : workspaceRoot;
  if (cwd !== workspaceRoot && !cwd.startsWith(`${workspaceRoot}${path.sep}`)) {
    return { status: "failed", error: "cwd_outside_workspace" };
  }
  if (!job.command || job.command.includes("\0") || job.args.some((arg) => arg.includes("\0"))) {
    return { status: "failed", error: "invalid_command" };
  }
  const policy = defaultSandboxPolicy(workspaceRoot, {
    mode: "workspace_write",
    network: { mode: "deny" },
    limits: {
      wallMs: Math.min(600_000, Math.max(1000, job.timeoutMs ?? 60_000)),
      cpuMs: Math.min(600_000, Math.max(1000, job.timeoutMs ?? 60_000)),
      memoryMb: 512,
      pids: 128,
      maxOutputBytes: 1_000_000,
    },
  });
  const result = await runtime.execute({
    policy,
    binaryPath: job.command,
    argv: job.args,
    cwd,
    env: { PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin", HOME: workspaceRoot, TMPDIR: path.join(workspaceRoot, ".tmp") },
    timeoutMs: policy.limits.wallMs,
    ...(allowHost ? { allowHostFallback: true } : {}),
  });
  return result.ok
    ? { status: "completed", result: { exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr, durationMs: result.durationMs, backend: result.backend } }
    : { status: "failed", error: result.error ?? "remote_command_failed", result: { exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr, durationMs: result.durationMs, backend: result.backend } };
}

async function main(): Promise<void> {
  console.log(JSON.stringify({ event: "remote_executor_started", executorId, apiUrl, workspaceRoot, pollMs }));
  await heartbeat();
  let stopping = false;
  process.on("SIGINT", () => { stopping = true; });
  process.on("SIGTERM", () => { stopping = true; });
  let lastHeartbeat = Date.now();
  while (!stopping) {
    try {
      if (Date.now() - lastHeartbeat > 15_000) {
        await heartbeat();
        lastHeartbeat = Date.now();
      }
      const job = await claim();
      if (!job) {
        await new Promise((resolve) => setTimeout(resolve, pollMs));
        continue;
      }
      const outcome = await execute(job);
      await postResult(job.id, { ...outcome, ...(job.leaseToken ? { leaseToken: job.leaseToken } : {}) });
    } catch (error) {
      console.error(JSON.stringify({ event: "remote_executor_error", error: error instanceof Error ? error.message : String(error) }));
      await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
  }
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
