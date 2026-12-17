/**
 * @griha/shared-types — стабильные доменные типы, используемые ≥2 пакетами.
 * Всё, что нужно только агенту, живёт в apps/agent/src/types.
 */

// --- Конфигурация (~/.grish-ai/config.json) ---

export type GrishAiProvider =
  | "openai"
  | "anthropic"
  | "openrouter"
  | "google"
  | "xai"
  | "deepseek"
  | "custom";

export interface ModelConfig {
  provider: string;
  model: string;
  apiKey?: string;
  baseUrl?: string;
  /** Размер контекстного окна (явный override, Phase 2 B4). */
  contextWindow?: number;
}

export interface TelegramConfig {
  botToken: string;
  /** Whitelist of allowed Telegram user ids. */
  allowedUserIds?: number[];
}

/** User-facing answer style. Optional; omitted keeps the legacy prompt untouched. */
export interface AssistantStyleConfig {
  tone?: "friendly" | "neutral" | "business";
  length?: "short" | "balanced" | "detailed";
  language?: "auto" | "ru" | "en";
  emoji?: "none" | "low" | "normal";
  address?: "you" | "formal";
}

/** Embedding provider for vector memory (used when the main provider has no embeddings endpoint). */
export interface EmbeddingConfig {
  /** Provider id, e.g. "openai". */
  provider: string;
  /** Embedding model id (verified against the provider's current catalog). */
  model: string;
  apiKey?: string;
  /** OpenAI-compatible base URL. Defaults to https://api.openai.com/v1. */
  baseUrl?: string;
}

export interface GrishAiConfig {
  version: 1;
  provider: GrishAiProvider;
  model: string;
  /** Optional when the key is provided via environment. */
  apiKey?: string;
  /** Required for custom endpoints. */
  baseUrl?: string;
  /** API key for the admin/STT HTTP API (apps/api). Unset = protected endpoints deny. */
  adminApiKey?: string;
  setupCompletedAt: string;
  telegram?: TelegramConfig;
  /** Users ACL: режим для пользователей, которых нет в users.json. Default: closed, если задан ownerUserId/telegram.allowedUserIds; иначе open. */
  aclMode?: "open" | "closed";
  /** Telegram user id (string) владельца бота — bootstrapped в users.json как role="owner". */
  ownerUserId?: string;
  /** Multi-model routing (main + vision + B5 auxiliary slots). */
  models?: {
    main?: ModelConfig;
    vision?: ModelConfig;
    /** B5: отдельные aux-модели (иначе роль падает на main, потом legacy). */
    title?: ModelConfig;
    compression?: ModelConfig;
    summarization?: ModelConfig;
    approval?: ModelConfig;
    delegation?: ModelConfig;
    learning?: ModelConfig;
    /** B3 (post-wiring): пул fallback-кандидатов для FallbackChain. */
    fallbackModels?: ModelConfig[];
  };
  /** Embeddings for vector memory. Falls back to hashing embeddings when absent. */
  embedding?: EmbeddingConfig;
  /** Documents/expenses MVP (чеки/накладные). provider=vision — будущая работа. */
  documents?: {
    provider?: "stub" | "vision";
    /** Валюта по умолчанию. */
    defaultCurrency?: string;
    /** Путь documents.sqlite (default: ~/.grish-ai/documents.sqlite). */
    dbPath?: string;
  };
  /** W9 (L1): MCP-серверы. Активируются только за флагом GRIHA_AGENT_RUNTIME. */
  mcp?: {
    servers?: McpServerConfig[];
  };
  /** W12 (O1): id/имя §29-профиля бота (persona-секция за флагом). */
  profile?: string;
  /** Ответы Гриши: тон, длина, язык, эмодзи, обращение. */
  style?: AssistantStyleConfig;
}

// --- MCP (W9, L1/§22) ---

export interface McpServerConfig {
  /** Уникальное имя сервера (используется как id в registry). */
  name: string;
  transport: "stdio" | "http";
  /** stdio: команда запуска процесса. */
  command?: string;
  /** stdio: аргументы команды. */
  args?: string[];
  /** http: URL JSON-RPC endpoint. */
  url?: string;
  /**
   * K7 credential isolation: переменные окружения ТОЛЬКО этого сервера.
   * Никогда не смешиваются с env других серверов или родителя.
   */
  env?: Record<string, string>;
  /** Скоуп креда (default: name). Разные скоупы не пересекаются. */
  credentialScope?: string;
  /**
   * runsc-апгрейд MCP (L1, отдельный шаг): "none" (дефолт) или "runsc" —
   * stdio-сервер запускается в gVisor-песочнице (--network=none).
   * Действует только за флагом GRIHA_AGENT_RUNTIME.
   */
  sandbox?: "none" | "runsc";
  /** Явный allowlist инструментов (пусто = все обнаруженные). */
  allowedTools?: string[];
}

// --- User Rules ---

export type RuleScope = "global" | "chat";
export type RuleKind = "hard" | "soft";

/**
 * Architectural class of a rule. `kind` (hard/soft) describes enforcement
 * strength; `ruleClass` describes intent. Learning must never auto-create or
 * auto-modify `policy`, `permission` or `restriction` rules.
 */
export type RuleClass = "preference" | "policy" | "permission" | "restriction";

export interface UserRule {
  id: string;
  scope: RuleScope;
  chatId?: string | null;
  ownerUserId?: string | null;
  text: string;
  kind: RuleKind;
  /** Intent class; defaults to "preference" for soft and "restriction" for hard. */
  ruleClass?: RuleClass | null;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
  /** Structured preset key (managed rules); pre-filter читает его в первую очередь. */
  key?: string | null;
  /** Structured value (boolean | number | string). */
  value?: string | boolean | number | null;
  /** Источник: preset:<id> | custom | правила через /rules. */
  source?: string | null;
  /** Кто создал (actor user id). */
  createdBy?: string | null;
  /** Приоритет (managed rules = 100). */
  priority?: number;
}

// --- Voice transcription (STT) ---

export interface TranscribeResult {
  ok: boolean;
  text: string;
  error?: string;
  durationMs?: number;
  language?: string;
}

export interface SttOptions {
  /** Path to the local STT script (default: <cwd>/scripts/stt_local.py). */
  scriptPath?: string;
  language?: string;
  timeoutMs?: number;
  /**
   * Интерпретатор Python (venv). Приоритет: этот параметр → env
   * `GRIHA_STT_PYTHON` → `python3` из PATH. Нужен, когда зависимости
   * (`faster-whisper`) стоят в venv, а системный python их не видит.
   */
  pythonPath?: string;
}

// --- Griha 3.0 shared contracts (orchestration, auth, provider, approval, update) ---

export type GrihaTurnStatus =
  | "queued"
  | "running"
  | "provider_done"
  | "finalizing"
  | "completed"
  | "failed"
  | "timeout"
  | "cancelled";

export type GrihaOutboxStatus = "pending" | "running" | "done" | "failed" | "retired";

export interface GrihaOutboxEffectContract {
  id: string;
  kind: string;
  aggregateId: string;
  status: GrihaOutboxStatus;
  attempts: number;
  availableAt: string;
  /** Absolute lease deadline for a running effect (ISO). */
  leaseUntil?: string;
  lockedBy?: string;
  payload: Record<string, unknown>;
  lastError?: string;
  createdAt: string;
  updatedAt: string;
}

export interface GrihaStreamEventContract {
  seq: number;
  id: string;
  type: string;
  aggregateType: string;
  aggregateId: string;
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface GrihaStreamCursor {
  environmentId: string;
  seq: number;
}

export type GrihaSessionScope =
  | "read"
  | "supervised"
  | "full"
  | "chat:read"
  | "chat:send"
  | "docs:ingest"
  | "report:render"
  | "learning:approve"
  | "system:update"
  | "fleet:operate"
  | "mcp:call"
  | "tools:read"
  | "tools:write"
  | "tools:exec";

export type GrihaRuntimeMode = "untrusted" | "read" | "standard" | "supervised" | "full";

export interface GrihaEnvironmentDescriptor {
  environmentId: string;
  name?: string;
  version: string;
  capabilities: string[];
  updatedAt: string;
}

export interface GrihaPairingCode {
  code: string;
  createdAt: string;
  expiresAt: string;
  scopes: GrihaSessionScope[];
  mode: GrihaRuntimeMode;
  claimedAt?: string;
}

export interface GrihaAuthSession {
  id: string;
  tokenHash: string;
  scopes: GrihaSessionScope[];
  mode: GrihaRuntimeMode;
  createdAt: string;
  expiresAt: string;
  revokedAt?: string;
  device?: string;
}

export type GrihaProviderErrorClass =
  | "usage_limit"
  | "auth"
  | "context_overflow"
  | "transient"
  | "unknown";

export interface GrihaQuotaSnapshot {
  providerId: string;
  account?: string;
  remaining?: number;
  limit?: number;
  resetAt?: string;
  cooldownUntil?: string;
  updatedAt: string;
}

export interface GrihaModelManifestEntry {
  provider: string;
  model: string;
  contextWindow: number;
  capabilities?: Record<string, boolean | number>;
  updatedAt?: string;
}

export interface GrihaUpdateState {
  state: "idle" | "snapshotting" | "trial" | "active" | "failed" | "rolled_back";
  sha?: string;
  previousSha?: string;
  backupDir?: string;
  attempt: number;
  startedAt?: string;
  updatedAt: string;
  error?: string;
}
export * from "./telegram-v2.js";
export * from "./group-memory.js";
