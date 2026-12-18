import type { transcribeVoice } from "@griha/stt";
import type { GrihaEnvironmentDescriptor, GrihaStreamEventContract } from "@griha/shared-types";
import type { AuthStore } from "./auth-store.js";
import type { PeerLinkStore, PeerRelay } from "./peer-links.js";
import type { SettingsProvider } from "./settings.js";
import type { MiniAppProvider } from "./mini-app/provider.js";
import type { MiniAuthConfig } from "./mini-app/auth.js";
import type { WidgetRepository } from "@griha/widgets";
import type { MembershipCheck, WidgetRoutesOptions } from "./routes/widgets.js";
import type { MiniWidgetTelegramSender } from "./routes/mini.js";
import type { SecretaryRuntimeOptions } from "./app/index.js";

/**
 * Data source for the admin endpoints. The fields map 1:1 onto what the agent
 * already exposes: `TelegramBotController.isRunning()`,
 * `TelegramSessionPool.activeCount()` / `listActiveUserIds()`, and
 * `CronService.listJobs().length`. When the API runs standalone (outside the
 * agent process) these providers are absent and the endpoints report zeros.
 */
export interface AgentStatusProvider {
  getStatus(): Promise<{
    telegramBotRunning: boolean;
    activeTelegramSessions: number;
    cronJobs: number;
  }>;
  listTelegramSessions(): Promise<Array<{ userId: string; sessionKey: string }>>;
}

export interface LearningProposalSummary {
  id: string;
  title: string;
  status: string;
  createdAt: string;
  summary?: string;
  reason?: string;
  affectedSkillId?: string;
  risk?: string;
}

export interface TurnSummary {
  id: string;
  sessionKey: string;
  status: string;
  chatId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ApprovalSummary {
  id: string;
  action: string;
  status: string;
  target?: string;
  userId: string;
  actionHash?: string;
  createdAt: string;
}

export interface UsageSummary {
  providerId: string;
  model: string;
  account?: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  updatedAt: string;
}

export interface ControlPlaneProvider {
  getControlStatus(): Promise<Record<string, unknown>>;
  listTurns(): Promise<TurnSummary[]>;
  listLearningProposals(): Promise<LearningProposalSummary[]>;
  decideLearningProposal(id: string, action: "approve" | "reject"): Promise<{ ok: boolean; error?: string }>;
  listApprovals(): Promise<ApprovalSummary[]>;
  listBackups(): Promise<Array<{ name: string; createdAt?: string }>>;
  /** Durable orchestration events after a cursor (for reconnect/resync/SSE). */
  listEvents?(sinceSeq: number, limit?: number): Promise<GrihaStreamEventContract[]>;
  /** Provider usage aggregates from providers.sqlite. */
  listUsage?(): Promise<UsageSummary[]>;
}

export interface CreateAppOptions {
  /** Admin API key. Defaults to `loadConfig()?.adminApiKey` when absent. */
  apiKey?: string;
  /** Injectable STT bridge for tests; defaults to @griha/stt.transcribeVoice. */
  transcribe?: typeof transcribeVoice;
  /** Injectable status source for the admin endpoints. */
  statusProvider?: AgentStatusProvider;
  /** Injectable control-plane source (file-backed default when absent). */
  controlProvider?: ControlPlaneProvider;
  /** Pairing/session token store. Defaults to `<configDir>/auth.json`. */
  authStore?: AuthStore;
  /** Override environment descriptor (tests). */
  environment?: GrihaEnvironmentDescriptor;
  /** Linked-environment registry (tests). */
  peerStore?: PeerLinkStore;
  /** Linked-environment relay client (tests). */
  peerRelay?: PeerRelay;
  /** Owner settings / diagnostics / memory provider (tests). */
  settingsProvider?: SettingsProvider;
  /** Mini App API provider/auth overrides (tests). */
  miniApp?: {
    provider?: MiniAppProvider;
    auth?: MiniAuthConfig;
  };
  /** Widget storage / public widget API options (tests). */
  widgets?: {
    repo?: WidgetRepository;
    auth?: MiniAuthConfig;
    now?: () => Date;
    membershipChecker?: (chatId: string, userId: string) => Promise<MembershipCheck>;
    actionHandler?: WidgetRoutesOptions["actionHandler"];
    refreshHandler?: WidgetRoutesOptions["refreshHandler"];
    telegramSender?: MiniWidgetTelegramSender;
  };
  /** PWA "Гриша-Секретарь" runtime options. Pass null to disable mounting. */
  secretary?: SecretaryRuntimeOptions | null;
}
