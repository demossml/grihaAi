#!/usr/bin/env tsx
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import Database from "better-sqlite3";
import { getConfigDir } from "@griha/config";

export type DoctorStatus = "OK" | "WARN" | "FAIL";
export interface DoctorCheck {
  check: string;
  status: DoctorStatus;
  message: string;
}

const SENSITIVE_ENV = /(KEY|SECRET|TOKEN|PASSWORD)/i;

export function maskSensitive(message: string, env: NodeJS.ProcessEnv = process.env): string {
  let out = message;
  for (const [key, value] of Object.entries(env)) {
    if (!value || value.length < 4 || !SENSITIVE_ENV.test(key)) continue;
    out = out.split(value).join("***");
  }
  return out;
}

function nodeVersionCheck(): DoctorCheck {
  const required = 24;
  const actual = Number(process.versions.node.split(".")[0] ?? 0);
  return actual >= required
    ? { check: "node", status: "OK", message: `node ${process.versions.node}` }
    : { check: "node", status: "FAIL", message: `node ${process.versions.node} < required ${required}` };
}

function databasePath(env: NodeJS.ProcessEnv = process.env): string {
  return env.GRISH_AI_SECRETARY_DB?.trim() || path.join(getConfigDir(), "secretary.sqlite");
}

function databaseCheck(dbPath: string): DoctorCheck {
  if (!fs.existsSync(dbPath)) return { check: "database", status: "WARN", message: `database not found at ${dbPath}` };
  try {
    fs.accessSync(dbPath, fs.constants.R_OK);
    return { check: "database", status: "OK", message: `readable: ${dbPath}` };
  } catch {
    return { check: "database", status: "FAIL", message: `not readable: ${dbPath}` };
  }
}

function schemaCheck(dbPath: string): DoctorCheck {
  if (!fs.existsSync(dbPath)) return { check: "schema", status: "WARN", message: "skipped: database missing" };
  let db: Database.Database | null = null;
  try {
    db = new Database(dbPath, { readonly: true, fileMustExist: true });
    const rows = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as Array<{ name?: string }>;
    const names = new Set(rows.map((row) => String(row.name ?? "")));
    const required = ["memory_items", "automations", "app_approvals", "audit_events"];
    const missing = required.filter((name) => !names.has(name));
    if (missing.length > 0) return { check: "schema", status: "FAIL", message: `missing tables: ${missing.join(", ")}` };
    return { check: "schema", status: "OK", message: `tables: ${required.join(", ")}` };
  } catch (error) {
    return { check: "schema", status: "FAIL", message: error instanceof Error ? error.message : "schema read failed" };
  } finally {
    try { db?.close(); } catch { /* ignore */ }
  }
}

function sandboxCheck(env: NodeJS.ProcessEnv = process.env): DoctorCheck {
  const mode = (env.GRIHA_SKILL_SANDBOX ?? "enforce").trim();
  if (mode === "enforce") return { check: "sandbox", status: "OK", message: "mode=enforce" };
  if (mode === "shadow" || mode === "off") return { check: "sandbox", status: "WARN", message: `mode=${mode}` };
  return { check: "sandbox", status: "FAIL", message: `unknown mode=${mode}` };
}

async function portCheck(env: NodeJS.ProcessEnv = process.env): Promise<DoctorCheck> {
  const raw = env.PORT ?? env.GRIHA_API_PORT ?? "8787";
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 0 || port > 65535) return { check: "port", status: "FAIL", message: `invalid port ${raw}` };
  return new Promise<DoctorCheck>((resolve) => {
    const server = net.createServer();
    server.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "EADDRINUSE") resolve({ check: "port", status: "WARN", message: `port ${port} is in use` });
      else resolve({ check: "port", status: "FAIL", message: `port ${port}: ${error.code ?? error.message}` });
    });
    server.once("listening", () => {
      server.close(() => resolve({ check: "port", status: "OK", message: `port ${port} is free` }));
    });
    server.listen(port, "127.0.0.1");
  });
}

function dataDirCheck(dir: string): DoctorCheck {
  if (!fs.existsSync(dir)) return { check: "data-dir", status: "WARN", message: `data dir not found: ${dir}` };
  const probe = path.join(dir, `.doctor-${process.pid}-${Date.now()}`);
  try {
    fs.writeFileSync(probe, "ok", { mode: 0o600 });
    fs.unlinkSync(probe);
    return { check: "data-dir", status: "OK", message: `writable: ${dir}` };
  } catch (error) {
    try { fs.unlinkSync(probe); } catch { /* ignore */ }
    return { check: "data-dir", status: "FAIL", message: `not writable: ${dir} (${error instanceof Error ? error.message : "error"})` };
  }
}

export async function runDoctor(env: NodeJS.ProcessEnv = process.env): Promise<DoctorCheck[]> {
  const dbPath = databasePath(env);
  const checks: DoctorCheck[] = [
    nodeVersionCheck(),
    databaseCheck(dbPath),
    schemaCheck(dbPath),
    sandboxCheck(env),
    await portCheck(env),
    dataDirCheck(path.dirname(dbPath)),
  ];
  const secretCount = Object.keys(env).filter((key) => SENSITIVE_ENV.test(key) && env[key]).length;
  checks.push({
    check: "env",
    status: secretCount > 0 ? "OK" : "WARN",
    message: secretCount > 0 ? `${secretCount} sensitive env vars configured (values masked)` : "no sensitive env vars configured",
  });
  return checks.map((check) => ({ ...check, message: maskSensitive(check.message, env) }));
}

async function main(): Promise<void> {
  const json = process.argv.includes("--json");
  const checks = await runDoctor(process.env);
  if (json) {
    process.stdout.write(`${JSON.stringify(checks, null, 2)}\n`);
  } else {
    for (const check of checks) {
      const line = `${check.status} ${check.check}: ${check.message}`;
      if (check.status === "FAIL") process.stderr.write(`${line}\n`);
      else process.stdout.write(`${line}\n`);
    }
  }
  if (checks.some((check) => check.status === "FAIL")) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]))) {
  void main();
}
