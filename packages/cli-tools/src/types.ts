export type CliRisk = "low" | "medium" | "high";

export interface CliConfigField {
  key: string;
  env: string;
  secretRef?: string;
  value?: string;
  required?: boolean;
}

export type CliArgvToken =
  | string
  | {
      param: string;
      option?: string;
      positional?: boolean;
      after?: "--";
      repeat?: boolean;
      when?: boolean;
      map?: Record<string, string>;
    };

export interface CliAction {
  /** Full function-tool name, e.g. cli_ytdlp_info. */
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  argv: CliArgvToken[];
  cwd?: "run";
  risk: CliRisk;
  write: boolean;
  requiresApproval: boolean;
  timeoutMs?: number;
  output?: {
    format?: "text" | "json";
    maxBytes?: number;
  };
  artifacts?: {
    maxFiles?: number;
    maxBytes?: number;
  };
}

export interface CliManifest {
  schemaVersion: 1;
  app: string;
  displayName: string;
  description?: string;
  version?: string;
  actions: CliAction[];
  config?: CliConfigField[];
  keywords?: string[];
}

export interface CliInstallPlan {
  id: string;
  tenantId: string;
  userId: string;
  kind: "install" | "update";
  sourceKind: "github_release" | "npm" | "direct";
  sourceUrl: string;
  requestedRef?: string;
  resolvedRef?: string;
  resolvedCommit?: string;
  version: string;
  strategy: string;
  platform: string;
  arch: string;
  libc: string;
  hostId: string;
  slug?: string;
  displayName?: string;
  description?: string;
  repoOwner?: string;
  repoName?: string;
  assetName: string;
  assetUrl: string;
  binaryRelpath?: string;
  binaryHints?: string[];
  checksumType: "sha256" | "sri" | "none";
  checksum?: string;
  risk: CliRisk;
  manifestJson?: string;
  manifestHash?: string;
  planHash: string;
  warnings: string[];
  status: "prepared" | "applying" | "installed" | "failed" | "expired" | "cancelled";
  error?: string;
  approvalId?: string;
  createdAt: string;
  expiresAt?: string;
  completedAt?: string;
}

export type CliInstallPlanInput = Omit<CliInstallPlan, "id" | "planHash" | "status" | "createdAt"> & {
  id?: string;
  planHash?: string;
  status?: CliInstallPlan["status"];
  createdAt?: string;
};

export interface CliApp {
  id: string;
  tenantId: string;
  userId: string;
  hostId: string;
  slug: string;
  displayName: string;
  description?: string;
  sourceKind: string;
  sourceUrl: string;
  repoOwner?: string;
  repoName?: string;
  activeVersionId?: string;
  enabled: boolean;
  status: string;
  config: Record<string, string>;
  createdAt: string;
  updatedAt: string;
}

export interface CliAppVersion {
  id: string;
  appId: string;
  version: string;
  resolvedRef?: string;
  resolvedCommit?: string;
  installDir: string;
  binaryRelpath?: string;
  binarySha256?: string;
  manifestJson?: string;
  manifestHash?: string;
  status: "staged" | "active" | "previous" | "failed" | "removed";
  installedAt: string;
  removedAt?: string;
}

export interface CliEnabledCliTool {
  app: CliApp;
  version: CliAppVersion;
  manifest: CliManifest;
}

export interface CliToolDescriptor {
  toolName: string;
  app: string;
  appDisplayName: string;
  actionName: string;
  description: string;
  parameters: Record<string, unknown>;
  risk: CliRisk;
  write: boolean;
  requiresApproval: boolean;
  keywords: string[];
  manifestHash: string;
  binarySha256?: string;
}

export interface CliToolStore {
  createCliInstallPlan(input: CliInstallPlanInput): CliInstallPlan;
  getCliInstallPlan(id: string, tenantId: string, userId: string): CliInstallPlan | null;
  listCliInstallPlans?(tenantId: string, userId: string, limit?: number): CliInstallPlan[];
  claimCliInstallPlan?(id: string, tenantId: string, userId: string, approvalId?: string): boolean;
  updateCliInstallPlan(
    id: string,
    tenantId: string,
    userId: string,
    patch: Partial<Pick<CliInstallPlan, "status" | "error" | "approvalId" | "completedAt" | "manifestJson" | "manifestHash" | "planHash" | "binaryRelpath">>,
  ): void;
  createCliApp(input: Omit<CliApp, "id" | "createdAt" | "updatedAt"> & { id?: string }): CliApp;
  getCliAppBySlug(tenantId: string, userId: string, slug: string): CliApp | null;
  getCliAppById(id: string, tenantId: string, userId: string): CliApp | null;
  listCliApps(tenantId: string, userId: string): CliApp[];
  updateCliApp(
    id: string,
    tenantId: string,
    userId: string,
    patch: Partial<Pick<CliApp, "displayName" | "description" | "activeVersionId" | "enabled" | "status" | "config">>,
  ): void;
  createCliAppVersion(input: Omit<CliAppVersion, "id" | "installedAt"> & { id?: string; installedAt?: string }): CliAppVersion;
  getCliAppVersion(id: string): CliAppVersion | null;
  listCliAppVersions(appId: string): CliAppVersion[];
  getActiveCliAppVersion(appId: string): CliAppVersion | null;
  updateCliAppVersion(
    id: string,
    patch: Partial<Omit<Pick<CliAppVersion, "manifestJson" | "manifestHash" | "binaryRelpath" | "binarySha256" | "status" | "removedAt">, "manifestJson" | "manifestHash">> & {
      manifestJson?: string | null;
      manifestHash?: string | null;
    },
  ): void;
  listEnabledCliTools(tenantId: string, userId: string): CliEnabledCliTool[];

  createHostOperation?(input: {
    tenantId: string;
    userId: string;
    kind: string;
    command: Record<string, unknown>;
    cwd?: string;
    riskLevel: CliRisk;
    approvalId?: string;
  }): { id: string };
  finishHostOperation?(id: string, result: { status: "done" | "failed"; exitCode?: number; errorMessage?: string }): void;
  appendAudit?(input: {
    tenantId: string;
    userId: string;
    action: string;
    targetType: "host" | string;
    targetId: string;
    meta?: Record<string, unknown>;
  }): void;
}

export interface CliOwner {
  tenantId: string;
  userId: string;
}

export interface CliSecretResolverInput {
  tenantId: string;
  userId: string;
  ref: string;
  targetHost?: string;
}

export class CliToolError extends Error {
  readonly code: string;
  readonly details?: Record<string, unknown>;
  constructor(code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = "CliToolError";
    this.code = code;
    if (details) this.details = details;
  }
}
