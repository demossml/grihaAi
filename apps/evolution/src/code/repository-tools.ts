import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

export interface RepoSnapshot {
  root: string;
  base_commit: string;
  branch: string | null;
  dirty: boolean;
  captured_at: string;
}

export interface ToolResult<T = unknown> {
  ok: boolean;
  tool: string;
  data?: T;
  error?: string;
  duration_ms: number;
  truncated: boolean;
}

const DEFAULT_IGNORE = new Set([".git", "node_modules", "dist", "coverage", ".turbo", ".next", "data", "logs"]);
const MAX_FILE_BYTES = 256 * 1024;
const MAX_OUTPUT_CHARS = 24_000;

export class RepositoryTools {
  private readonly root: string;
  private readonly maxOutputChars: number;

  constructor(root: string, opts: { maxOutputChars?: number } = {}) {
    this.root = resolve(root);
    this.maxOutputChars = Math.max(1000, opts.maxOutputChars ?? MAX_OUTPUT_CHARS);
  }

  private run(command: string, args: string[], cwd = this.root, timeoutMs = 15000): { ok: boolean; stdout: string; stderr: string; exitCode: number | null } {
    try {
      const stdout = execFileSync(command, args, {
        cwd,
        timeout: timeoutMs,
        encoding: "utf8",
        maxBuffer: 4 * 1024 * 1024,
        stdio: ["ignore", "pipe", "pipe"],
        env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", LANG: process.env.LANG ?? "C.UTF-8" },
      });
      return { ok: true, stdout, stderr: "", exitCode: 0 };
    } catch (err) {
      const e = err as { status?: number | null; stdout?: Buffer | string; stderr?: Buffer | string; message?: string };
      return {
        ok: false,
        stdout: typeof e.stdout === "string" ? e.stdout : e.stdout?.toString("utf8") ?? "",
        stderr: typeof e.stderr === "string" ? e.stderr : e.stderr?.toString("utf8") ?? e.message ?? "",
        exitCode: typeof e.status === "number" ? e.status : null,
      };
    }
  }

  snapshot(): ToolResult<RepoSnapshot> {
    const started = Date.now();
    const rev = this.run("git", ["rev-parse", "HEAD"]);
    const branch = this.run("git", ["rev-parse", "--abbrev-ref", "HEAD"]);
    const status = this.run("git", ["status", "--porcelain"]);
    const commit = rev.ok ? rev.stdout.trim() : "unknown";
    const data: RepoSnapshot = {
      root: this.root,
      base_commit: commit,
      branch: branch.ok ? branch.stdout.trim() : null,
      dirty: status.ok ? status.stdout.trim().length > 0 : false,
      captured_at: new Date().toISOString(),
    };
    return { ok: rev.ok, tool: "repo.get_snapshot", data, ...(rev.ok ? {} : { error: rev.stderr.trim().slice(0, 300) }), duration_ms: Date.now() - started, truncated: false };
  }

  private resolveInsideRoot(pathValue: string): string {
    const requested = isAbsolute(pathValue) ? pathValue : join(this.root, pathValue);
    const absolute = resolve(requested);
    const rel = relative(this.root, absolute);
    if (rel.startsWith("..") || isAbsolute(rel)) throw new Error(`path_outside_repo:${pathValue}`);
    return absolute;
  }

  private safeRelative(pathValue: string): string {
    const absolute = this.resolveInsideRoot(pathValue);
    const rel = relative(this.root, absolute).split(sep).join("/");
    if (!rel || rel.startsWith("..")) throw new Error(`invalid_repo_path:${pathValue}`);
    return rel;
  }

  listFiles(globPrefix = ""): ToolResult<string[]> {
    const started = Date.now();
    const git = this.run("git", ["ls-files"]);
    let files: string[];
    if (git.ok) {
      files = git.stdout.split(/\r?\n/).filter(Boolean);
    } else {
      const out: string[] = [];
      const walk = (dir: string): void => {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
          if (DEFAULT_IGNORE.has(entry.name)) continue;
          const full = join(dir, entry.name);
          if (entry.isDirectory()) walk(full);
          else out.push(relative(this.root, full).split(sep).join("/"));
        }
      };
      walk(this.root);
      files = out;
    }
    const filtered = globPrefix ? files.filter((file) => file.startsWith(globPrefix)) : files;
    const truncated = filtered.length > 5000;
    return { ok: true, tool: "repo.list_files", data: truncated ? filtered.slice(0, 5000) : filtered, duration_ms: Date.now() - started, truncated };
  }

  readFile(pathValue: string, opts: { startLine?: number; endLine?: number; maxBytes?: number } = {}): ToolResult<Record<string, unknown>> {
    const started = Date.now();
    try {
      const rel = this.safeRelative(pathValue);
      const absolute = this.resolveInsideRoot(rel);
      if (!existsSync(absolute)) return { ok: false, tool: "repo.read_file", error: "file_not_found", duration_ms: Date.now() - started, truncated: false };
      const stat = statSync(absolute);
      if (!stat.isFile()) return { ok: false, tool: "repo.read_file", error: "not_a_file", duration_ms: Date.now() - started, truncated: false };
      const maxBytes = Math.min(opts.maxBytes ?? MAX_FILE_BYTES, MAX_FILE_BYTES);
      const buffer = readFileSync(absolute);
      const truncated = buffer.byteLength > maxBytes;
      const content = buffer.subarray(0, maxBytes).toString("utf8");
      const lines = content.split(/\r?\n/);
      const start = Math.max(1, opts.startLine ?? 1);
      const end = Math.min(lines.length, opts.endLine ?? lines.length);
      const selected = lines.slice(start - 1, end).map((line, index) => `${start + index}: ${line}`).join("\n");
      const bounded = selected.length > this.maxOutputChars;
      return {
        ok: true,
        tool: "repo.read_file",
        data: {
          path: rel,
          commit_sha: this.snapshot().data?.base_commit ?? "unknown",
          sha256: createHash("sha256").update(buffer).digest("hex"),
          size_bytes: buffer.byteLength,
          start_line: start,
          end_line: end,
          content: bounded ? `${selected.slice(0, this.maxOutputChars)}\n...[truncated]` : selected,
        },
        duration_ms: Date.now() - started,
        truncated: truncated || bounded,
      };
    } catch (err) {
      return { ok: false, tool: "repo.read_file", error: err instanceof Error ? err.message : String(err), duration_ms: Date.now() - started, truncated: false };
    }
  }

  searchText(query: string, opts: { pathPrefix?: string; maxResults?: number } = {}): ToolResult<Record<string, unknown>> {
    const started = Date.now();
    const q = query.trim();
    if (!q) return { ok: false, tool: "repo.search_text", error: "query_required", duration_ms: Date.now() - started, truncated: false };
    const args = ["-n", "--fixed-strings", "--glob", "!node_modules/**", "--glob", "!dist/**", "--glob", "!data/**"];
    if (opts.pathPrefix) args.push("--", q, opts.pathPrefix);
    else args.push("--", q, ".");
    const result = this.run("rg", args, this.root, 15000);
    if (!result.ok && result.exitCode !== 1) {
      return { ok: false, tool: "repo.search_text", error: result.stderr.slice(0, 300) || "search_failed", duration_ms: Date.now() - started, truncated: false };
    }
    const lines = result.stdout.split(/\r?\n/).filter(Boolean);
    const limit = Math.min(Math.max(opts.maxResults ?? 100, 1), 500);
    const truncated = lines.length > limit || result.stdout.length > this.maxOutputChars;
    const text = lines.slice(0, limit).join("\n");
    return {
      ok: true,
      tool: "repo.search_text",
      data: { query: q, matches: text.slice(0, this.maxOutputChars), count: lines.length },
      duration_ms: Date.now() - started,
      truncated,
    };
  }

  gitHistory(pathValue: string, limit = 20): ToolResult<Record<string, unknown>> {
    const started = Date.now();
    try {
      const rel = this.safeRelative(pathValue);
      const result = this.run("git", ["log", `-${Math.min(Math.max(limit, 1), 100)}`, "--oneline", "--", rel]);
      if (!result.ok) return { ok: false, tool: "repo.git_history", error: result.stderr.slice(0, 300), duration_ms: Date.now() - started, truncated: false };
      const text = result.stdout.slice(0, this.maxOutputChars);
      return { ok: true, tool: "repo.git_history", data: { path: rel, history: text }, duration_ms: Date.now() - started, truncated: result.stdout.length > text.length };
    } catch (err) {
      return { ok: false, tool: "repo.git_history", error: err instanceof Error ? err.message : String(err), duration_ms: Date.now() - started, truncated: false };
    }
  }

  gitDiff(base: string, head = "HEAD", paths: string[] = []): ToolResult<Record<string, unknown>> {
    const started = Date.now();
    if (!/^[a-zA-Z0-9._~^/-]+$/.test(base) || !/^[a-zA-Z0-9._~^/-]+$/.test(head)) {
      return { ok: false, tool: "repo.diff", error: "invalid_git_ref", duration_ms: Date.now() - started, truncated: false };
    }
    const args = ["diff", "--no-ext-diff", "--unified=3", base, head];
    if (paths.length > 0) {
      try {
        args.push("--", ...paths.map((p) => this.safeRelative(p)));
      } catch (err) {
        return { ok: false, tool: "repo.diff", error: err instanceof Error ? err.message : String(err), duration_ms: Date.now() - started, truncated: false };
      }
    }
    const result = this.run("git", args, this.root, 20000);
    if (!result.ok) return { ok: false, tool: "repo.diff", error: result.stderr.slice(0, 300), duration_ms: Date.now() - started, truncated: false };
    const truncated = result.stdout.length > this.maxOutputChars;
    return { ok: true, tool: "repo.diff", data: { base, head, diff: result.stdout.slice(0, this.maxOutputChars) }, duration_ms: Date.now() - started, truncated };
  }

  /** Run a controller-allowlisted command. Never accepts arbitrary shell strings. */
  runGate(commandId: string, cwd = this.root, timeoutMs = 60_000): ToolResult<Record<string, unknown>> {
    const allowed: Record<string, [string, string[]]> = {
      typecheck: ["npm", ["run", "typecheck"]],
      lint: ["npm", ["run", "lint"]],
      test: ["npm", ["test"]],
      "evolution-test": ["npm", ["test", "-w", "@griha/evolution"]],
      "git-status": ["git", ["status", "--short"]],
    };
    const entry = allowed[commandId];
    const started = Date.now();
    if (!entry) return { ok: false, tool: "repo.command", error: `command_not_allowed:${commandId}`, duration_ms: Date.now() - started, truncated: false };
    const [cmd, args] = entry;
    const result = this.run(cmd, args, resolve(cwd), timeoutMs);
    const output = `${result.stdout}\n${result.stderr}`.trim().slice(0, this.maxOutputChars);
    return {
      ok: result.ok,
      tool: `repo.${commandId}`,
      data: { command: `${cmd} ${args.join(" ")}`, exit_code: result.exitCode, output },
      ...(result.ok ? {} : { error: result.stderr.trim().slice(0, 500) || "command_failed" }),
      duration_ms: Date.now() - started,
      truncated: (result.stdout.length + result.stderr.length) > this.maxOutputChars,
    };
  }

  dependencyGraph(opts: { maxFiles?: number } = {}): { files: number; edges: Array<{ from: string; to: string }>; cycles: string[][] } {
    const listed = this.listFiles();
    const files = (listed.data ?? []).filter((file) => /\.(ts|tsx|js|mjs)$/.test(file) && !file.includes("node_modules")).slice(0, opts.maxFiles ?? 2000);
    const edges: Array<{ from: string; to: string }> = [];
    const importRe = /(?:from\s+["']|import\s*\(\s*["']|require\(\s*["'])(\.[^"']+)["']/g;
    for (const file of files) {
      try {
        const text = readFileSync(join(this.root, file), "utf8");
        for (const match of text.matchAll(importRe)) {
          const targetRaw = match[1]!;
          const base = resolve(join(this.root, file), "..", targetRaw);
          const relBase = relative(this.root, base).split(sep).join("/");
          const candidates = [relBase, `${relBase}.ts`, `${relBase}.tsx`, `${relBase}/index.ts`, `${relBase}.js`];
          const target = candidates.find((candidate) => files.includes(candidate));
          if (target) edges.push({ from: file, to: target });
        }
      } catch {
        // ignore unreadable files
      }
    }
    const adj = new Map<string, string[]>();
    for (const edge of edges) {
      if (!adj.has(edge.from)) adj.set(edge.from, []);
      adj.get(edge.from)!.push(edge.to);
    }
    const cycles: string[][] = [];
    const visiting = new Set<string>();
    const visited = new Set<string>();
    const stack: string[] = [];
    const dfs = (node: string): void => {
      if (visiting.has(node)) {
        const idx = stack.indexOf(node);
        if (idx >= 0) cycles.push([...stack.slice(idx), node]);
        return;
      }
      if (visited.has(node)) return;
      visiting.add(node);
      stack.push(node);
      for (const next of adj.get(node) ?? []) dfs(next);
      stack.pop();
      visiting.delete(node);
      visited.add(node);
    };
    for (const node of adj.keys()) dfs(node);
    return { files: files.length, edges, cycles: cycles.slice(0, 50) };
  }
}
