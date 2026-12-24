import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getConfigDir } from "@griha/config";
import { discoverSkills } from "@griha/skills";
import type { SecretaryStore } from "@griha/secretary-data";
import type { User } from "@griha/secretary-core";

export type BoundarySeverity = "fail" | "warn" | "info";

export interface DataBoundaryFinding {
  id: string;
  severity: BoundarySeverity;
  title: string;
  potentialDataPath: string;
  evidence: string;
  recommendation: string;
  location?: string;
}

export interface DataBoundaryReport {
  schemaVersion: 1;
  generatedAt: string;
  profile: string;
  summary: { fail: number; warn: number; info: number };
  findings: DataBoundaryFinding[];
}

export interface BuildDataBoundaryOptions {
  store?: SecretaryStore;
  user?: User;
  env?: NodeJS.ProcessEnv;
  showPaths?: boolean;
  now?: () => Date;
}

const LOCAL_KINDS = new Set(["mock", "ollama", "llama.cpp", "llamacpp", "local", "vllm"]);
const ENV_SECRET_RE = /(?:^|_)(?:API_KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIALS?)$/i;

function redactPath(value: string, showPaths: boolean): string {
  if (showPaths) return value;
  const home = process.env.HOME ?? os.homedir();
  return value.startsWith(home) ? `~${value.slice(home.length)}` : value;
}

export async function buildDataBoundaryReport(options: BuildDataBoundaryOptions = {}): Promise<DataBoundaryReport> {
  const env = options.env ?? process.env;
  const showPaths = options.showPaths === true;
  const findings: DataBoundaryFinding[] = [];
  const add = (finding: DataBoundaryFinding): void => {
    findings.push(finding);
  };

  if (options.store && options.user) {
    const providers = options.store.listProviders(options.user.tenantId, options.user.id);
    const cloud = providers.filter((provider) => provider.enabled && !LOCAL_KINDS.has(provider.kind));
    if (cloud.length > 0) {
      add({
        id: "cloud.providers",
        severity: "warn",
        title: "Cloud model providers are enabled",
        potentialDataPath: "Dialogue context, attachments and tool results can be sent to cloud providers",
        evidence: `${cloud.length} enabled cloud provider(s): ${cloud.map((p) => p.kind).join(", ")}`,
        recommendation: "Review provider retention policy; use local providers for sensitive chats.",
      });
    }
    const connectors = options.store.listConnectors(options.user.tenantId, options.user.id).filter((connector) => connector.status === "connected");
    if (connectors.length > 0) {
      add({
        id: "connectors.connected",
        severity: "info",
        title: "External connectors are connected",
        potentialDataPath: "Connected account data can be pulled into agent context",
        evidence: `${connectors.length} connected connector(s): ${connectors.map((c) => c.provider).join(", ")}`,
        recommendation: "Review connected accounts and scopes regularly.",
      });
    }
    const cliApps = options.store.listCliApps(options.user.tenantId, options.user.id).filter((app) => app.enabled);
    if (cliApps.length > 0) {
      add({
        id: "cli.apps.enabled",
        severity: "warn",
        title: "Installed CLI tools are enabled",
        potentialDataPath: "CLI subprocesses can read config, write artifacts and access the network if allowed by their manifest",
        evidence: `${cliApps.length} enabled CLI app(s): ${cliApps.map((app) => app.slug).join(", ")}`,
        recommendation: "Review CLI manifests, network/write actions and approvals.",
      });
    }
  }

  const skills = await discoverSkills();
  const unreviewed = skills.filter((skill) => skill.trustTier === "unreviewed");
  const withScripts = skills.filter((skill) => skill.scripts?.length);
  if (unreviewed.length > 0) {
    add({
      id: "skills.unreviewed",
      severity: "warn",
      title: "Unreviewed skills are installed",
      potentialDataPath: "Imported skill instructions can influence model behavior",
      evidence: `${unreviewed.length} unreviewed skill(s): ${unreviewed.map((skill) => skill.name).join(", ")}`,
      recommendation: "Review imported skills and enable them only after manual verification.",
    });
  }
  if (withScripts.length > 0) {
    add({
      id: "skills.scripts",
      severity: "warn",
      title: "Skills ship scripts",
      potentialDataPath: "Skill scripts can execute local code when invoked through tools",
      evidence: `${withScripts.length} skill(s) with scripts: ${withScripts.map((skill) => skill.name).join(", ")}`,
      recommendation: "Ensure scripts are only executed through approval-gated tools.",
    });
  }

  const boundaryMode = (env.GRIHA_BOUNDARY_MODE ?? "warn").trim();
  if (boundaryMode === "off") {
    add({
      id: "boundary.disabled",
      severity: "warn",
      title: "Outbound secret/PII boundary is disabled",
      potentialDataPath: "Secrets/PII may leave the runtime without detection",
      evidence: "GRIHA_BOUNDARY_MODE=off",
      recommendation: "Set GRIHA_BOUNDARY_MODE=warn or redact.",
    });
  } else if (boundaryMode === "warn") {
    add({
      id: "boundary.warn_only",
      severity: "info",
      title: "Outbound boundary is in warn-only mode",
      potentialDataPath: "Secrets/PII are detected but passed through",
      evidence: "GRIHA_BOUNDARY_MODE=warn",
      recommendation: "Review audit events and consider redact/block for high-risk sinks.",
    });
  }

  const storage = [
    { id: "store.sqlite", path: path.join(getConfigDir(), "secretary.sqlite"), label: "secretary.sqlite" },
    { id: "store.attachments", path: path.join(getConfigDir(), "attachments"), label: "attachments directory" },
    { id: "store.voice", path: path.join(getConfigDir(), "voice"), label: "voice assets directory" },
  ];
  for (const item of storage) {
    if (!fs.existsSync(item.path)) continue;
    add({
      id: item.id,
      severity: "info",
      title: `Local ${item.label} exists`,
      potentialDataPath: "Local runtime storage",
      evidence: `${item.label} is present`,
      location: redactPath(item.path, showPaths),
      recommendation: "Ensure backup/encryption and retention policy match your data-class policy.",
    });
  }

  const secretEnvNames = Object.keys(env)
    .filter((key) => ENV_SECRET_RE.test(key) && Boolean(env[key]?.trim()))
    .sort();
  if (secretEnvNames.length > 0) {
    add({
      id: "env.credential_presence",
      severity: "info",
      title: "Credential-like environment variables are present",
      potentialDataPath: "Process environment is readable by child processes",
      evidence: `Present keys (names only): ${secretEnvNames.join(", ")}`,
      recommendation: "Keep secrets out of spawned-process environments unless explicitly required.",
    });
  }

  const summary = {
    fail: findings.filter((finding) => finding.severity === "fail").length,
    warn: findings.filter((finding) => finding.severity === "warn").length,
    info: findings.filter((finding) => finding.severity === "info").length,
  };
  return {
    schemaVersion: 1,
    generatedAt: (options.now ?? (() => new Date()))().toISOString(),
    profile: (env.GRIHA_SECURITY_PROFILE ?? "personal").trim() || "personal",
    summary,
    findings,
  };
}
