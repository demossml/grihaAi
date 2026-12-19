/**
 * Owner-facing settings control plane.
 *
 * Reads and updates `~/.grish-ai/config.json` (the same file the agent loads),
 * keeps secrets write-only, and records an audit trail without secret values.
 */
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import Database from "better-sqlite3";
import { assertCrossDbFileAllowed } from "./app/cross-db-policy.js";
import { getConfigDir, getConfigPath, loadConfig, saveConfig } from "@griha/config";
import type { AssistantStyleConfig, GrishAiConfig, GrishAiProvider } from "@griha/shared-types";

const PROVIDERS: readonly GrishAiProvider[] = [
  "openai",
  "anthropic",
  "openrouter",
  "google",
  "xai",
  "deepseek",
  "custom",
];

const PROVIDER_ENV: Record<GrishAiProvider, string> = {
  openai: "OPENAI_API_KEY",
  anthropic: "ANTHROPIC_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
  google: "GEMINI_API_KEY",
  xai: "XAI_API_KEY",
  deepseek: "DEEPSEEK_API_KEY",
  custom: "CUSTOM_API_KEY",
};

const TONES = ["friendly", "neutral", "business"] as const;
const LENGTHS = ["short", "balanced", "detailed"] as const;
const LANGUAGES = ["auto", "ru", "en"] as const;
const EMOJIS = ["none", "low", "normal"] as const;
const ADDRESSES = ["you", "formal"] as const;
const MEMORY_STATUSES = ["confirmed", "candidate", "open", "answered", "done", "cancelled", "superseded"] as const;

export interface PublicAssistantStyle {
  tone: NonNullable<AssistantStyleConfig["tone"]>;
  length: NonNullable<AssistantStyleConfig["length"]>;
  language: NonNullable<AssistantStyleConfig["language"]>;
  emoji: NonNullable<AssistantStyleConfig["emoji"]>;
  address: NonNullable<AssistantStyleConfig["address"]>;
}

export interface PublicSettings {
  revision: string;
  provider: string;
  model: string;
  models: {
    main?: { provider: string; model: string };
    vision?: { provider: string; model: string };
    learning?: { provider: string; model: string };
  };
  aclMode: "open" | "closed";
  ownerUserId: string | null;
  profile: string | null;
  style: PublicAssistantStyle;
  documents: { provider: "stub" | "vision"; defaultCurrency: string };
  secrets: {
    providerApiKeyConfigured: boolean;
    telegramBotTokenConfigured: boolean;
    adminApiKeyConfigured: boolean;
    visionApiKeyConfigured: boolean;
    learningApiKeyConfigured: boolean;
  };
}

export interface UpdateSettingsInput {
  revision?: string;
  provider?: string;
  model?: string;
  apiKey?: string;
  aclMode?: "open" | "closed";
  ownerUserId?: string | null;
  profile?: string | null;
  style?: Partial<PublicAssistantStyle>;
  documents?: { provider?: "stub" | "vision"; defaultCurrency?: string };
}

export interface SettingsUpdateResult {
  ok: true;
  settings: PublicSettings;
  changed: string[];
  restartRequired: boolean;
  restartKeys: string[];
}

export interface SettingsAuditEntry {
  at: string;
  actor: string;
  changed: string[];
  before: Record<string, unknown>;
  after: Record<string, unknown>;
}

export interface GroupSummary {
  chatId: string;
  title: string | null;
  chatType: string;
  status: string;
  visibilityMode: string;
  scenario?: string;
  presetId?: string;
  updatedAt?: string;
  lastSeenAt?: string;
}

export interface MemoryItemSummary {
  id: string;
  chatId: string;
  kind: string;
  text: string;
  status: string;
  owner?: string;
  dueAt?: string;
  confidence: number;
  createdAt: string;
  updatedAt: string;
}

export interface DiagnosticsReport {
  ok: boolean;
  configDir: string;
  node: string;
  checks: Array<{ id: string; label: string; ok: boolean; detail?: string }>;
  files: Record<string, boolean>;
}

export class SettingsError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string) {
    super(code);
    this.name = "SettingsError";
    this.status = status;
    this.code = code;
  }
}

export interface SettingsProvider {
  getSettings(): Promise<PublicSettings>;
  updateSettings(patch: UpdateSettingsInput, actor?: string): Promise<SettingsUpdateResult>;
  listSettingsAudit(): Promise<SettingsAuditEntry[]>;
  listGroups(): Promise<GroupSummary[]>;
  listMemory(): Promise<MemoryItemSummary[]>;
  updateMemoryStatus(id: string, status: string): Promise<MemoryItemSummary | null>;
  getDiagnostics(): Promise<DiagnosticsReport>;
}

function defaultStyle(): PublicAssistantStyle {
  return {
    tone: "neutral",
    length: "balanced",
    language: "auto",
    emoji: "normal",
    address: "you",
  };
}

function styleFromConfig(input?: AssistantStyleConfig): PublicAssistantStyle {
  const base = defaultStyle();
  if (!input) return base;
  return {
    tone: input.tone && TONES.includes(input.tone) ? input.tone : base.tone,
    length: input.length && LENGTHS.includes(input.length) ? input.length : base.length,
    language: input.language && LANGUAGES.includes(input.language) ? input.language : base.language,
    emoji: input.emoji && EMOJIS.includes(input.emoji) ? input.emoji : base.emoji,
    address: input.address && ADDRESSES.includes(input.address) ? input.address : base.address,
  };
}

function revisionOf(cfg: GrishAiConfig): string {
  return createHash("sha256").update(JSON.stringify(cfg)).digest("hex").slice(0, 16);
}

function effectiveAclMode(cfg: GrishAiConfig): "open" | "closed" {
  if (cfg.aclMode === "open" || cfg.aclMode === "closed") return cfg.aclMode;
  const ownerConfigured = Boolean(cfg.ownerUserId?.trim());
  const legacyConfigured = (cfg.telegram?.allowedUserIds?.length ?? 0) > 0;
  return ownerConfigured || legacyConfigured ? "closed" : "open";
}

function modelSlot(cfg: GrishAiConfig, slot: "main" | "vision" | "learning"): { provider: string; model: string } | undefined {
  const entry = cfg.models?.[slot];
  if (entry?.provider && entry.model) return { provider: entry.provider, model: entry.model };
  if (slot === "main" && cfg.provider && cfg.model) return { provider: cfg.provider, model: cfg.model };
  return undefined;
}

export function publicSettings(cfg: GrishAiConfig): PublicSettings {
  const main = modelSlot(cfg, "main");
  const vision = modelSlot(cfg, "vision");
  const learning = modelSlot(cfg, "learning");
  return {
    revision: revisionOf(cfg),
    provider: cfg.provider,
    model: cfg.model,
    models: {
      ...(main ? { main } : {}),
      ...(vision ? { vision } : {}),
      ...(learning ? { learning } : {}),
    },
    aclMode: effectiveAclMode(cfg),
    ownerUserId: cfg.ownerUserId ?? null,
    profile: cfg.profile ?? null,
    style: styleFromConfig(cfg.style),
    documents: {
      provider: cfg.documents?.provider === "vision" ? "vision" : "stub",
      defaultCurrency: cfg.documents?.defaultCurrency ?? "RUB",
    },
    secrets: {
      providerApiKeyConfigured: Boolean(cfg.apiKey?.trim() || cfg.models?.main?.apiKey?.trim()),
      telegramBotTokenConfigured: Boolean(cfg.telegram?.botToken?.trim()),
      adminApiKeyConfigured: Boolean(cfg.adminApiKey?.trim()),
      visionApiKeyConfigured: Boolean(cfg.models?.vision?.apiKey?.trim()),
      learningApiKeyConfigured: Boolean(cfg.models?.learning?.apiKey?.trim()),
    },
  };
}

function requireConfig(): GrishAiConfig {
  const cfg = loadConfig();
  if (!cfg) throw new SettingsError(404, "config_not_found");
  return cfg;
}

function assertEnum<T extends string>(value: unknown, allowed: readonly T[], code: string): T {
  if (typeof value !== "string" || !allowed.includes(value as T)) throw new SettingsError(400, code);
  return value as T;
}

function normalizeOwner(value: string | null | undefined): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const trimmed = String(value).trim();
  if (!trimmed) return null;
  if (!/^\d{5,20}$/.test(trimmed)) throw new SettingsError(400, "owner_user_id_invalid");
  return trimmed;
}

function auditPath(): string {
  return path.join(getConfigDir(), "settings-audit.jsonl");
}

function appendAudit(entry: SettingsAuditEntry): void {
  try {
    const dir = getConfigDir();
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.appendFileSync(auditPath(), `${JSON.stringify(entry)}\n`, { encoding: "utf8", mode: 0o600 });
    fs.chmodSync(auditPath(), 0o600);
  } catch {
    // Audit failure must not undo a saved setting.
  }
}

export function createDefaultSettingsProvider(): SettingsProvider {
  return {
    async getSettings() {
      return publicSettings(requireConfig());
    },

    async updateSettings(patch, actor = "admin") {
      const cfg = requireConfig();
      if (patch.revision && patch.revision !== revisionOf(cfg)) {
        throw new SettingsError(409, "settings_conflict");
      }
      const before = publicSettings(cfg);
      const next: GrishAiConfig = JSON.parse(JSON.stringify(cfg)) as GrishAiConfig;
      const changed: string[] = [];
      const restartKeys: string[] = [];

      if (patch.style !== undefined) {
        const current = styleFromConfig(cfg.style);
        const merged = { ...current };
        if (patch.style.tone !== undefined) merged.tone = assertEnum(patch.style.tone, TONES, "style_tone_invalid");
        if (patch.style.length !== undefined) merged.length = assertEnum(patch.style.length, LENGTHS, "style_length_invalid");
        if (patch.style.language !== undefined) merged.language = assertEnum(patch.style.language, LANGUAGES, "style_language_invalid");
        if (patch.style.emoji !== undefined) merged.emoji = assertEnum(patch.style.emoji, EMOJIS, "style_emoji_invalid");
        if (patch.style.address !== undefined) merged.address = assertEnum(patch.style.address, ADDRESSES, "style_address_invalid");
        if (JSON.stringify(merged) !== JSON.stringify(current) || !next.style) {
          next.style = merged;
          changed.push("style");
        }
      }

      if (patch.aclMode !== undefined) {
        const mode = assertEnum(patch.aclMode, ["open", "closed"] as const, "acl_mode_invalid");
        if (effectiveAclMode(cfg) !== mode || next.aclMode !== mode) {
          next.aclMode = mode;
          changed.push("aclMode");
        }
      }

      if (patch.ownerUserId !== undefined) {
        const owner = normalizeOwner(patch.ownerUserId);
        if (owner !== undefined && (next.ownerUserId ?? null) !== owner) {
          if (owner === null) delete next.ownerUserId;
          else next.ownerUserId = owner;
          changed.push("ownerUserId");
        }
      }

      if (patch.profile !== undefined) {
        const profile = patch.profile === null ? null : String(patch.profile).trim().slice(0, 80) || null;
        if ((next.profile ?? null) !== profile) {
          if (profile === null) delete next.profile;
          else next.profile = profile;
          changed.push("profile");
        }
      }

      if (patch.documents !== undefined) {
        const doc = { ...(next.documents ?? {}) };
        let docsChanged = false;
        if (patch.documents.provider !== undefined) {
          const prov = assertEnum(patch.documents.provider, ["stub", "vision"] as const, "documents_provider_invalid");
          if (doc.provider !== prov) {
            doc.provider = prov;
            docsChanged = true;
          }
        }
        if (patch.documents.defaultCurrency !== undefined) {
          const currency = String(patch.documents.defaultCurrency).trim().toUpperCase();
          if (!/^[A-Z]{3}$/.test(currency)) throw new SettingsError(400, "documents_currency_invalid");
          if (doc.defaultCurrency !== currency) {
            doc.defaultCurrency = currency;
            docsChanged = true;
          }
        }
        if (docsChanged) {
          next.documents = doc;
          changed.push("documents");
        }
      }

      let providerChanged = false;
      if (patch.provider !== undefined) {
        const provider = assertEnum(patch.provider, PROVIDERS, "provider_invalid");
        if (provider !== cfg.provider) {
          providerChanged = true;
          next.provider = provider;
          changed.push("provider");
        }
      }
      if (patch.model !== undefined) {
        const model = String(patch.model).trim();
        if (!model || model.length > 160) throw new SettingsError(400, "model_invalid");
        if (model !== cfg.model) {
          next.model = model;
          changed.push("model");
        }
      }

      if (patch.apiKey !== undefined) {
        const apiKey = String(patch.apiKey).trim();
        if (!apiKey) throw new SettingsError(400, "api_key_invalid");
        next.apiKey = apiKey;
        if (next.models?.main) {
          next.models.main = { ...next.models.main, apiKey, provider: next.provider, model: next.model };
        }
        changed.push("apiKey");
      }

      if (providerChanged) {
        const envKey = PROVIDER_ENV[next.provider as GrishAiProvider];
        const hasEnvKey = Boolean(envKey && process.env[envKey]?.trim());
        const hasNewKey = patch.apiKey !== undefined && patch.apiKey.trim().length > 0;
        if (!hasNewKey && !hasEnvKey) {
          throw new SettingsError(400, "api_key_required");
        }
        if (hasNewKey && next.models?.main) {
          next.models.main = { ...next.models.main, provider: next.provider, model: next.model };
        }
      }

      if (patch.model !== undefined && next.models?.main) {
        next.models.main = { ...next.models.main, provider: next.provider, model: next.model };
      }

      if (changed.some((key) => ["provider", "model", "apiKey"].includes(key))) {
        restartKeys.push("provider", "model");
      }
      if (changed.includes("ownerUserId")) restartKeys.push("ownerUserId");
      if (changed.length === 0) {
        return {
          ok: true,
          settings: before,
          changed: [],
          restartRequired: false,
          restartKeys: [],
        };
      }

      next.setupCompletedAt = next.setupCompletedAt || new Date().toISOString();
      saveConfig(next);
      const after = publicSettings(next);
      appendAudit({
        at: new Date().toISOString(),
        actor,
        changed,
        before: before as unknown as Record<string, unknown>,
        after: after as unknown as Record<string, unknown>,
      });
      return {
        ok: true,
        settings: after,
        changed,
        restartRequired: restartKeys.length > 0,
        restartKeys,
      };
    },

    async listSettingsAudit() {
      const file = auditPath();
      if (!fs.existsSync(file)) return [];
      const lines = fs.readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean).slice(-50).reverse();
      const out: SettingsAuditEntry[] = [];
      for (const line of lines) {
        try {
          out.push(JSON.parse(line) as SettingsAuditEntry);
        } catch {
          // skip corrupt line
        }
      }
      return out;
    },

    async listGroups() {
      const dbPath = path.join(getConfigDir(), "telegram.sqlite");
      if (fs.existsSync(dbPath)) {
        try {
          assertCrossDbFileAllowed(dbPath);
        const db = new Database(dbPath, { readonly: true, fileMustExist: true });
          try {
            const rows = db
              .prepare(
                `SELECT chat_id, chat_title, chat_type, status, visibility_mode, scenario, preset_id, updated_at, last_seen_at
                 FROM chats ORDER BY updated_at DESC LIMIT 200`,
              )
              .all() as Array<Record<string, unknown>>;
            return rows.map((r) => ({
              chatId: String(r.chat_id),
              title: r.chat_title ? String(r.chat_title) : null,
              chatType: String(r.chat_type ?? "group"),
              status: String(r.status ?? "pending"),
              visibilityMode: String(r.visibility_mode ?? "mentions_only"),
              ...(r.scenario ? { scenario: String(r.scenario) } : {}),
              ...(r.preset_id ? { presetId: String(r.preset_id) } : {}),
              ...(r.updated_at ? { updatedAt: String(r.updated_at) } : {}),
              ...(r.last_seen_at ? { lastSeenAt: String(r.last_seen_at) } : {}),
            }));
          } finally {
            db.close();
          }
        } catch {
          // fall through to legacy JSON
        }
      }
      const legacy = path.join(getConfigDir(), "chat-setup.json");
      if (!fs.existsSync(legacy)) return [];
      try {
        const parsed = JSON.parse(fs.readFileSync(legacy, "utf8")) as { chats?: Array<Record<string, unknown>> };
        return (parsed.chats ?? []).map((c) => ({
          chatId: String(c.chatId ?? ""),
          title: c.chatTitle ? String(c.chatTitle) : null,
          chatType: String(c.chatType ?? "group"),
          status: String(c.status ?? "pending"),
          visibilityMode: String(c.visibilityMode ?? "mentions_only"),
          ...(c.scenario ? { scenario: String(c.scenario) } : {}),
          ...(c.presetId ? { presetId: String(c.presetId) } : {}),
          ...(c.updatedAt ? { updatedAt: String(c.updatedAt) } : {}),
        }));
      } catch {
        return [];
      }
    },

    async listMemory() {
      const dbPath = path.join(getConfigDir(), "group-memory.sqlite");
      if (!fs.existsSync(dbPath)) return [];
      try {
        const db = new Database(dbPath, { readonly: true, fileMustExist: true });
        try {
          const rows = db
            .prepare(
              `SELECT id, chat_id, kind, text, status, owner, due_at, confidence, created_at, updated_at
               FROM group_memory_items WHERE status != 'superseded'
               ORDER BY updated_at DESC LIMIT 200`,
            )
            .all() as Array<Record<string, unknown>>;
          return rows.map((r) => ({
            id: String(r.id),
            chatId: String(r.chat_id),
            kind: String(r.kind),
            text: String(r.text),
            status: String(r.status),
            ...(r.owner ? { owner: String(r.owner) } : {}),
            ...(r.due_at ? { dueAt: String(r.due_at) } : {}),
            confidence: Number(r.confidence ?? 0),
            createdAt: String(r.created_at ?? ""),
            updatedAt: String(r.updated_at ?? ""),
          }));
        } finally {
          db.close();
        }
      } catch {
        return [];
      }
    },

    async updateMemoryStatus(id, status) {
      const nextStatus = assertEnum(status, MEMORY_STATUSES, "memory_status_invalid");
      const dbPath = path.join(getConfigDir(), "group-memory.sqlite");
      if (!fs.existsSync(dbPath)) return null;
      assertCrossDbFileAllowed(dbPath, "readwrite");
      const db = new Database(dbPath, { fileMustExist: true });
      try {
        const now = new Date().toISOString();
        const info = db
          .prepare(`UPDATE group_memory_items SET status = ?, updated_at = ? WHERE id = ?`)
          .run(nextStatus, now, id);
        if (info.changes === 0) return null;
        const row = db
          .prepare(
            `SELECT id, chat_id, kind, text, status, owner, due_at, confidence, created_at, updated_at
             FROM group_memory_items WHERE id = ?`,
          )
          .get(id) as Record<string, unknown> | undefined;
        if (!row) return null;
        return {
          id: String(row.id),
          chatId: String(row.chat_id),
          kind: String(row.kind),
          text: String(row.text),
          status: String(row.status),
          ...(row.owner ? { owner: String(row.owner) } : {}),
          ...(row.due_at ? { dueAt: String(row.due_at) } : {}),
          confidence: Number(row.confidence ?? 0),
          createdAt: String(row.created_at ?? ""),
          updatedAt: String(row.updated_at ?? ""),
        };
      } finally {
        db.close();
      }
    },

    async getDiagnostics() {
      const cfg = loadConfig();
      const dir = getConfigDir();
      const exists = (name: string) => fs.existsSync(path.join(dir, name));
      const checks = [
        { id: "config", label: "Конфигурация", ok: cfg !== null, detail: cfg ? getConfigPath() : "config.json не найден" },
        { id: "provider", label: "Провайдер модели", ok: Boolean(cfg?.provider && cfg?.model), detail: cfg ? `${cfg.provider}/${cfg.model}` : undefined },
        { id: "apiKey", label: "Ключ провайдера", ok: Boolean(cfg?.apiKey?.trim() || cfg?.models?.main?.apiKey?.trim()), detail: "хранится на сервере" },
        { id: "telegram", label: "Telegram-бот", ok: Boolean(cfg?.telegram?.botToken?.trim()), detail: "токен не показывается" },
        { id: "acl", label: "Доступ пользователей", ok: cfg ? effectiveAclMode(cfg) === "closed" || Boolean(cfg.ownerUserId) : false, detail: cfg ? `режим: ${effectiveAclMode(cfg)}` : undefined },
      ];
      return {
        ok: checks.every((c) => c.ok),
        configDir: dir,
        node: process.version,
        checks,
        files: {
          "config.json": exists("config.json"),
          "users.json": exists("users.json"),
          "telegram.sqlite": exists("telegram.sqlite"),
          "group-memory.sqlite": exists("group-memory.sqlite"),
          "approvals.sqlite": exists("approvals.sqlite"),
          "chat-setup.json": exists("chat-setup.json"),
        },
      };
    },
  };
}
