/**
 * File-backed Mini App provider. Reads/writes the same files the agent uses:
 * config.json, telegram.sqlite (or legacy chat-setup.json), user_rules,
 * group-memory.sqlite, moderation.sqlite, handoffs.sqlite, approvals.sqlite
 * and settings-audit.jsonl. Mini App-only state (extended assistant settings,
 * moderation modes, widgets, integrations) lives in mini-settings.json.
 */
import fs from "node:fs";
import path from "node:path";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import Database from "better-sqlite3";
import { assertCrossDbFileAllowed } from "../app/cross-db-policy.js";
import { getConfigDir, loadConfig } from "@griha/config";
import type { PublicSettings, SettingsProvider } from "../settings.js";
import { SettingsError } from "../settings.js";
import type { ControlPlaneProvider } from "../types.js";
import {
  CHAT_SETTINGS,
  HARD_RULE_KEYS,
  MANAGED_RULE_KEYS,
  MEMORY_MODE_LABELS,
  MODERATION_MODE_LABELS,
  PRESETS,
  RULE_SETTING_IDS,
  behaviorSummary,
  isPresetId,
  presetRulesWithActor,
  resolveEffectiveSettings,
  simulateChat,
  validateSettingValue,
  type ChatRecord,
  type ChatStatus,
  type EffectiveSetting,
  type MemoryMode,
  type ModerationMode,
  type PresetId,
  type RuleRowInput,
  type SettingDefinition,
  type SimulationInput,
  type SimulationResult,
  type VisibilityMode,
} from "./catalog.js";

export class MiniAppError extends Error {
  status: number;
  code: string;
  details?: Record<string, unknown>;
  constructor(status: number, code: string, details?: Record<string, unknown>) {
    super(code);
    this.name = "MiniAppError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export interface MiniMe {
  userId: string;
  firstName?: string;
  lastName?: string;
  username?: string;
  role: "owner";
}

export interface MiniChatSummary {
  chatId: string;
  title: string;
  chatType: string;
  status: ChatStatus;
  visibilityMode: VisibilityMode;
  presetId: PresetId | null;
  presetTitle: string;
  behaviorSummary: string;
  workspaceId?: string;
  capabilities: { botIsAdmin: boolean; botCanReadAll: boolean };
  updatedAt?: string;
  lastSeenAt?: string;
}

export interface MiniCustomRule {
  id: string;
  text: string;
  kind: string;
  enabled: boolean;
  source?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface MiniRuleRow {
  id: string;
  text: string;
  kind: string;
  enabled: boolean;
  source?: string | null;
  createdAt?: string;
  updatedAt?: string;
  ruleKey?: string | null;
}

export interface MiniModerationRule {
  id: string;
  kind: string;
  pattern?: string;
  threshold?: number;
  windowSeconds?: number;
  action: string;
  enabled: boolean;
}

export interface MiniChatDetail {
  chat: MiniChatSummary & {
    status: ChatStatus;
    scenario?: string;
    migratedFrom?: string;
    migratedTo?: string;
  };
  revision: string;
  settings: EffectiveSetting[];
  presets: Array<{ id: PresetId; title: string; description: string }>;
  customRules: MiniCustomRule[];
  moderationRules: MiniModerationRule[];
  memoryItems: MiniMemoryItem[];
  memoryMode: MemoryMode;
  moderationMode: ModerationMode;
}

export interface MiniMemoryItem {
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

export interface MiniInbox {
  approvals: Array<{
    id: string;
    action: string;
    status: string;
    target?: string;
    userId: string;
    chatId?: string;
    chatTitle?: string;
    args?: Record<string, unknown>;
    expiresAt?: string;
    createdAt: string;
    risk: string;
  }>;
  moderation: Array<{
    id: string;
    chatId: string;
    chatTitle?: string;
    reason: string;
    userId: string;
    action: string;
    status: string;
    dryRun: boolean;
    createdAt: string;
  }>;
  learning: Array<{
    id: string;
    title: string;
    status: string;
    createdAt: string;
    summary?: string;
    reason?: string;
    risk?: string;
  }>;
  handoffs: Array<{
    id: string;
    chatId: string;
    chatTitle?: string;
    reason: string;
    status: string;
    assignee?: string;
    slaDueAt?: string;
    createdAt: string;
  }>;
}

export interface MiniAssistantState {
  revision: string;
  settings: PublicSettings;
  extended: MiniExtendedSettings;
  meta: {
    tools: Array<{ id: string; label: string; description: string; enabled: boolean }>;
  };
}

export interface MiniExtendedSettings {
  tools: Record<string, boolean>;
  memoryDefault: MemoryMode;
  memoryConfirm: boolean;
  approvalsThreshold: "medium" | "high" | "critical";
  approvalsTtl: number;
  learningCollect: boolean;
  learningAuto: boolean;
  messagesPerMinute: number;
  dailyCost: number;
  redactPii: boolean;
}

interface MiniSettingsFile {
  version: 1;
  extended: Partial<MiniExtendedSettings>;
  moderationModes: Record<string, ModerationMode>;
  widgets: Array<{ id: string; title: string; description?: string; updatedAt: string }>;
  integrations: Record<string, boolean>;
}

export interface MiniDiagnostics {
  ok: boolean;
  configDir: string;
  node: string;
  checks: Array<{ id: string; label: string; ok: boolean; detail?: string }>;
  files: Record<string, boolean>;
  miniApp: { url: string | null; shortName: string; defaultStartapp: string; widgetsBlocked: boolean };
}

export interface MiniAuditEntry {
  at: string;
  actor: string;
  scope: string;
  targetId?: string;
  action: string;
  before?: unknown;
  after?: unknown;
  source: string;
}

export interface MiniWidget {
  id: string;
  title: string;
  description?: string;
  updatedAt: string;
}

export interface MiniIntegration {
  id: string;
  title: string;
  description: string;
  enabled: boolean;
  state: string;
}

export interface MiniAppProvider {
  listChats(): Promise<MiniChatSummary[]>;
  getChat(chatId: string): Promise<MiniChatDetail>;
  updateChatSettings(
    chatId: string,
    input: { revision?: string; changes: Array<{ id: string; value?: unknown; reset?: boolean }>; actor?: string; ownerUserId?: string },
  ): Promise<{ ok: true; changed: string[]; undoToken: string; detail: MiniChatDetail }>;
  undo(token: string, actor?: string): Promise<{ ok: true; chatId: string; detail: MiniChatDetail }>;
  previewPreset(chatId: string, presetId: string, actor?: string, ownerUserId?: string): Promise<{
    preset: { id: PresetId; title: string; description: string };
    changes: Array<{ id: string; label: string; from: boolean | string; to: boolean | string }>;
    replacesOverrides: number;
  }>;
  applyPreset(chatId: string, input: { presetId: string; revision?: string; actor?: string; ownerUserId?: string }): Promise<{ ok: true; detail: MiniChatDetail }>;
  simulate(chatId: string, input: SimulationInput): Promise<SimulationResult>;
  addCustomRule(chatId: string, input: { text: string; kind?: string }, actor?: string): Promise<MiniCustomRule>;
  updateCustomRule(chatId: string, id: string, input: { text?: string; enabled?: boolean; kind?: string }, actor?: string): Promise<MiniCustomRule>;
  deleteCustomRule(chatId: string, id: string, actor?: string): Promise<{ ok: true }>;
  getInbox(): Promise<MiniInbox>;
  decideApproval(id: string, decision: "approve" | "deny", actor: string): Promise<{ ok: true; status: string }>;
  decideModeration(id: string, decision: "approve" | "reject", actor: string): Promise<{ ok: true; status: string; dryRun: boolean; executed: false }>;
  decideLearning(id: string, decision: "approve" | "reject"): Promise<{ ok: true }>;
  actHandoff(id: string, action: "assign" | "close", actor: string): Promise<{ ok: true; status: string }>;
  listMemory(filter?: { chatId?: string; kind?: string; status?: string; query?: string }): Promise<MiniMemoryItem[]>;
  updateMemoryStatus(id: string, status: string): Promise<MiniMemoryItem>;
  deleteMemory(id: string): Promise<{ ok: true }>;
  getInsights(chatId?: string, period?: string): Promise<{
    period: string;
    chatId?: string;
    metrics: { chats: number; memoryItems: number; moderation: number; handoffs: number; approvals: number };
    byChat: Array<{ chatId: string; title: string; memory: number; moderation: number; handoffs: number }>;
  }>;
  getAssistant(): Promise<MiniAssistantState>;
  updateAssistant(input: Record<string, unknown>, actor: string): Promise<MiniAssistantState & { changed: string[]; requiresRestart: boolean }>;
  listWidgets(): Promise<MiniWidget[]>;
  createWidget(input: { title: string; description?: string }, actor: string): Promise<MiniWidget>;
  deleteWidget(id: string, actor: string): Promise<{ ok: true }>;
  listIntegrations(): Promise<MiniIntegration[]>;
  toggleIntegration(id: string, enabled: boolean, actor: string): Promise<MiniIntegration>;
  getDiagnostics(): Promise<MiniDiagnostics>;
  getAudit(limit?: number): Promise<MiniAuditEntry[]>;
  getMeta(): Promise<{
    presets: Array<{ id: PresetId; title: string; description: string; rules: Array<{ key: string; value: string | boolean }> }>;
    settings: SettingDefinition[];
    labels: { memoryModes: Record<string, string>; moderationModes: Record<string, string> };
  }>;
  getChatSummariesForOverview(): Promise<{ total: number; active: number; recent: MiniChatSummary[] }>;
}

const DEFAULT_EXTENDED: MiniExtendedSettings = {
  tools: {
    documents: true,
    reports: true,
    expenses: true,
    reminders: true,
    memory: true,
    web: false,
    code: true,
    integrations: false,
  },
  memoryDefault: "decisions_only",
  memoryConfirm: false,
  approvalsThreshold: "medium",
  approvalsTtl: 30,
  learningCollect: true,
  learningAuto: false,
  messagesPerMinute: 20,
  dailyCost: 500,
  redactPii: true,
};

export const TOOL_DEFINITIONS = [
  { id: "documents", label: "Документы и OCR", description: "Распознавать фото, PDF и документы" },
  { id: "reports", label: "Таблицы и отчёты", description: "Строить таблицы, XLSX и PDF-отчёты" },
  { id: "expenses", label: "Расходы и чеки", description: "Учитывать расходы по фото и документам" },
  { id: "reminders", label: "Календарь и напоминания", description: "Создавать напоминания и события" },
  { id: "memory", label: "Память", description: "Запоминать факты, решения и предпочтения" },
  { id: "web", label: "Веб-поиск", description: "Искать актуальную информацию в интернете" },
  { id: "code", label: "Код и расчёты", description: "Выполнять расчёты и работать с кодом" },
  { id: "integrations", label: "Внешние коннекторы", description: "MCP-серверы и подключённые сервисы" },
] as const;

export interface DefaultMiniProviderDeps {
  settingsProvider: SettingsProvider;
  controlProvider: ControlPlaneProvider;
  now?: () => Date;
}

function configDir(): string {
  return getConfigDir();
}

function filePath(...parts: string[]): string {
  return path.join(configDir(), ...parts);
}

function exists(name: string): boolean {
  return fs.existsSync(filePath(name));
}

function openDb(file: string, readonly: boolean): Database.Database | null {
  // R-37 / ADR-001: cross-DB files must be allowlisted.
  assertCrossDbFileAllowed(file, readonly ? "readonly" : "readwrite");
  if (!fs.existsSync(file)) return null;
  try {
    return new Database(file, { readonly, fileMustExist: true });
  } catch {
    return null;
  }
}

function tableExists(db: Database.Database, table: string): boolean {
  const row = db
    .prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name = ?`)
    .get(table) as { name?: string } | undefined;
  return Boolean(row?.name);
}


function hashShort(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 16);
}

function nowIso(now: () => Date): string {
  return now().toISOString();
}

function validatedSetting(id: string, value: unknown): boolean | string {
  try {
    return validateSettingValue(id, value);
  } catch (error) {
    throw new MiniAppError(400, error instanceof Error ? error.message : "invalid_value");
  }
}

function readJson<T>(file: string, fallback: T): T {
  try {
    if (!fs.existsSync(file)) return fallback;
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(file: string, data: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: "utf8", mode: 0o600 });
  fs.renameSync(tmp, file);
}

function appendJsonl(file: string, entry: unknown): void {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.appendFileSync(file, `${JSON.stringify(entry)}\n`, { encoding: "utf8", mode: 0o600 });
  } catch {
    // audit failure must not break the mutation
  }
}

function readMiniSettings(): MiniSettingsFile {
  const raw = readJson<Partial<MiniSettingsFile>>(filePath("mini-settings.json"), {});
  return {
    version: 1,
    extended: raw.extended && typeof raw.extended === "object" ? raw.extended : {},
    moderationModes: raw.moderationModes && typeof raw.moderationModes === "object" ? raw.moderationModes : {},
    widgets: Array.isArray(raw.widgets) ? raw.widgets : [],
    integrations: raw.integrations && typeof raw.integrations === "object" ? raw.integrations : {},
  };
}

function writeMiniSettings(next: MiniSettingsFile): void {
  writeJsonAtomic(filePath("mini-settings.json"), next);
}

function effectiveExtended(raw: Partial<MiniExtendedSettings>): MiniExtendedSettings {
  const tools = { ...DEFAULT_EXTENDED.tools };
  if (raw.tools && typeof raw.tools === "object") {
    for (const [key, value] of Object.entries(raw.tools)) {
      if (key in DEFAULT_EXTENDED.tools && typeof value === "boolean") tools[key] = value;
    }
  }
  return {
    tools,
    memoryDefault: raw.memoryDefault === "off" || raw.memoryDefault === "full" || raw.memoryDefault === "decisions_only"
      ? raw.memoryDefault : DEFAULT_EXTENDED.memoryDefault,
    memoryConfirm: typeof raw.memoryConfirm === "boolean" ? raw.memoryConfirm : DEFAULT_EXTENDED.memoryConfirm,
    approvalsThreshold: raw.approvalsThreshold === "high" || raw.approvalsThreshold === "critical"
      ? raw.approvalsThreshold : DEFAULT_EXTENDED.approvalsThreshold,
    approvalsTtl: typeof raw.approvalsTtl === "number" && Number.isFinite(raw.approvalsTtl)
      ? Math.min(120, Math.max(5, Math.round(raw.approvalsTtl))) : DEFAULT_EXTENDED.approvalsTtl,
    learningCollect: typeof raw.learningCollect === "boolean" ? raw.learningCollect : DEFAULT_EXTENDED.learningCollect,
    learningAuto: typeof raw.learningAuto === "boolean" ? raw.learningAuto : DEFAULT_EXTENDED.learningAuto,
    messagesPerMinute: typeof raw.messagesPerMinute === "number" && Number.isFinite(raw.messagesPerMinute)
      ? Math.min(120, Math.max(1, Math.round(raw.messagesPerMinute))) : DEFAULT_EXTENDED.messagesPerMinute,
    dailyCost: typeof raw.dailyCost === "number" && Number.isFinite(raw.dailyCost)
      ? Math.max(0, raw.dailyCost) : DEFAULT_EXTENDED.dailyCost,
    redactPii: typeof raw.redactPii === "boolean" ? raw.redactPii : DEFAULT_EXTENDED.redactPii,
  };
}

const RULES_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS user_rules (
  id            TEXT PRIMARY KEY,
  scope         TEXT NOT NULL,
  chat_id       TEXT,
  owner_user_id TEXT,
  text          TEXT NOT NULL,
  kind          TEXT NOT NULL DEFAULT 'soft',
  rule_class    TEXT,
  rule_key      TEXT,
  rule_value    TEXT,
  source        TEXT,
  created_by    TEXT,
  priority      INTEGER NOT NULL DEFAULT 100,
  enabled       INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_user_rules_scope_chat ON user_rules(scope, chat_id);
CREATE INDEX IF NOT EXISTS idx_user_rules_enabled ON user_rules(enabled);
`;

const MEMORY_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS group_memory_settings (
  chat_id TEXT PRIMARY KEY,
  mode TEXT NOT NULL DEFAULT 'decisions_only' CHECK(mode IN ('off','decisions_only','full')),
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS group_memory_items (
  id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL,
  thread_id TEXT,
  kind TEXT NOT NULL,
  text TEXT NOT NULL,
  status TEXT NOT NULL,
  owner TEXT,
  due_at TEXT,
  confidence REAL NOT NULL DEFAULT 0.7,
  source_message_ids_json TEXT NOT NULL DEFAULT '[]',
  dedupe_key TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`;

function rulesDbPath(): string {
  const tg = filePath("telegram.sqlite");
  const legacy = filePath("rules.sqlite");
  if (fs.existsSync(tg)) {
    const db = openDb(tg, true);
    try {
      if (db && tableExists(db, "user_rules")) return tg;
    } finally {
      db?.close();
    }
  }
  // V2 telegram.sqlite without user_rules must not shadow a legacy rules.sqlite.
  if (fs.existsSync(legacy)) return legacy;
  if (fs.existsSync(tg)) return tg;
  // Fresh install without V2: match the agent's legacy path.
  return legacy;
}

function ensureRulesDb(): Database.Database {
  const p = rulesDbPath();
  assertCrossDbFileAllowed(p, "readwrite");
  fs.mkdirSync(path.dirname(p), { recursive: true, mode: 0o700 });
  const db = new Database(p);
  db.exec(RULES_SCHEMA_SQL);
  return db;
}

function ensureMemoryDb(): Database.Database {
  const p = filePath("group-memory.sqlite");
  assertCrossDbFileAllowed(p, "readwrite");
  fs.mkdirSync(path.dirname(p), { recursive: true, mode: 0o700 });
  const db = new Database(p);
  db.exec(MEMORY_SCHEMA_SQL);
  return db;
}

interface RawRuleRow {
  id: string;
  scope: string;
  chat_id: string | null;
  owner_user_id: string | null;
  text: string;
  kind: string;
  rule_class: string | null;
  rule_key: string | null;
  rule_value: string | null;
  source: string | null;
  created_by: string | null;
  priority: number;
  enabled: number;
  created_at: string;
  updated_at: string;
}

function parseRuleValue(raw: unknown): boolean | string | undefined {
  if (typeof raw === "boolean") return raw;
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (typeof parsed === "boolean" || typeof parsed === "string" || typeof parsed === "number") {
        return typeof parsed === "number" ? String(parsed) : parsed;
      }
    } catch {
      return raw;
    }
    return raw;
  }
  return undefined;
}

function readRawRuleRows(chatId: string, key?: string): RawRuleRow[] {
  const p = rulesDbPath();
  const db = openDb(p, true);
  if (!db) return [];
  try {
    if (!tableExists(db, "user_rules")) return [];
    const rows = key
      ? (db.prepare(`SELECT * FROM user_rules WHERE scope = 'chat' AND chat_id = ? AND rule_key = ? ORDER BY created_at ASC`).all(chatId, key) as RawRuleRow[])
      : (db.prepare(`SELECT * FROM user_rules WHERE scope = 'chat' AND chat_id = ? ORDER BY created_at ASC`).all(chatId) as RawRuleRow[]);
    return rows;
  } catch {
    return [];
  } finally {
    db.close();
  }
}

function readStructuredRuleRows(chatId: string): RawRuleRow[] {
  return readRawRuleRows(chatId).filter((row) => row.rule_key !== null && row.rule_key !== undefined);
}


function normalizeChatRow(row: Record<string, unknown>): ChatRecord {
  const statusRaw = String(row.status ?? "pending");
  const status: ChatStatus = statusRaw === "active" || statusRaw === "archived" || statusRaw === "disabled" ? statusRaw : "pending";
  const visibilityRaw = String(row.visibility_mode ?? "mentions_only");
  const visibilityMode: VisibilityMode = visibilityRaw === "shared_group" || visibilityRaw === "archive_only" ? visibilityRaw : "mentions_only";
  let capabilities = { botIsAdmin: false, botCanReadAll: false };
  const capsRaw = row.capabilities_json;
  if (typeof capsRaw === "string" && capsRaw) {
    try {
      const parsed = JSON.parse(capsRaw) as { botIsAdmin?: unknown; botCanReadAll?: unknown };
      capabilities = { botIsAdmin: parsed.botIsAdmin === true, botCanReadAll: parsed.botCanReadAll === true };
    } catch {
      // keep defaults
    }
  }
  const presetRaw = row.preset_id;
  const presetId = isPresetId(presetRaw) ? presetRaw : undefined;
  return {
    chatId: String(row.chat_id ?? ""),
    title: String(row.chat_title ?? "Без названия"),
    chatType: String(row.chat_type ?? "group"),
    status,
    visibilityMode,
    ...(presetId ? { presetId } : {}),
    ...(row.scenario ? { scenario: String(row.scenario) } : {}),
    ...(row.workspace_id ? { workspaceId: String(row.workspace_id) } : {}),
    capabilities,
    ...(row.updated_at ? { updatedAt: String(row.updated_at) } : {}),
    ...(row.last_seen_at ? { lastSeenAt: String(row.last_seen_at) } : {}),
    ...(row.migrated_from ? { migratedFrom: String(row.migrated_from) } : {}),
    ...(row.migrated_to ? { migratedTo: String(row.migrated_to) } : {}),
    storage: "telegram",
  };
}

function readTelegramChats(): ChatRecord[] {
  const db = openDb(filePath("telegram.sqlite"), true);
  if (!db) return [];
  try {
    if (!tableExists(db, "chats")) return [];
    const rows = db.prepare(`SELECT * FROM chats ORDER BY updated_at DESC LIMIT 500`).all() as Array<Record<string, unknown>>;
    return rows.filter((r) => String(r.chat_id ?? "").length > 0).map(normalizeChatRow);
  } catch {
    return [];
  } finally {
    db.close();
  }
}

function readLegacyChats(): ChatRecord[] {
  const raw = readJson<{ chats?: Array<Record<string, unknown>> }>(filePath("chat-setup.json"), {});
  const chats = Array.isArray(raw.chats) ? raw.chats : [];
  return chats.map((c) => {
    const rawStatus = String(c.status ?? "pending");
    const status: ChatStatus = rawStatus === "completed" || rawStatus === "skipped" || rawStatus === "active"
      ? "active" : rawStatus === "archived" ? "archived" : rawStatus === "disabled" ? "disabled" : "pending";
    const visRaw = String(c.visibilityMode ?? "mentions_only");
    const visibilityMode: VisibilityMode = visRaw === "shared_group" || visRaw === "archive_only" ? visRaw : "mentions_only";
    const presetRaw = c.presetId;
    const presetId = isPresetId(presetRaw) ? presetRaw : undefined;
    return {
      chatId: String(c.chatId ?? ""),
      title: String(c.chatTitle ?? "Без названия"),
      chatType: String(c.chatType ?? "group"),
      status,
      visibilityMode,
      ...(presetId ? { presetId } : {}),
      ...(c.scenario ? { scenario: String(c.scenario) } : {}),
      capabilities: { botIsAdmin: false, botCanReadAll: false },
      ...(c.updatedAt ? { updatedAt: String(c.updatedAt) } : {}),
      ...(c.lastSeenAt ? { lastSeenAt: String(c.lastSeenAt) } : {}),
      storage: "legacy" as const,
    };
  }).filter((c) => c.chatId.length > 0);
}

function readChats(): ChatRecord[] {
  const telegram = readTelegramChats();
  if (telegram.length > 0) return telegram;
  return readLegacyChats();
}

function readChat(chatId: string): ChatRecord | null {
  return readChats().find((c) => c.chatId === chatId) ?? null;
}

function updateChatRecord(chat: ChatRecord, patch: Partial<Record<string, unknown>>): void {
  const now = nowIso(() => new Date());
  if (chat.storage === "legacy") {
    const p = filePath("chat-setup.json");
    const raw = readJson<{ version?: number; chats?: Array<Record<string, unknown>> }>(p, { version: 1, chats: [] });
    const chats = Array.isArray(raw.chats) ? raw.chats : [];
    const idx = chats.findIndex((c) => String(c.chatId) === chat.chatId);
    if (idx < 0) return;
    const rec = chats[idx]!;
    if (patch.visibility_mode !== undefined) rec.visibilityMode = patch.visibility_mode;
    if (patch.preset_id !== undefined) rec.presetId = patch.preset_id;
    if (patch.status !== undefined) rec.status = patch.status;
    rec.updatedAt = now;
    writeJsonAtomic(p, { version: 1, chats });
    return;
  }
  const db = openDb(filePath("telegram.sqlite"), false);
  if (!db) return;
  try {
    if (!tableExists(db, "chats")) return;
    const columns = new Set((db.pragma(`table_info(chats)`) as Array<{ name?: string }>).map((c) => c.name));
    const sets: string[] = [];
    const vals: unknown[] = [];
    for (const [key, value] of Object.entries(patch)) {
      if (columns.has(key)) {
        sets.push(`${key} = ?`);
        vals.push(value);
      }
    }
    if (columns.has("updated_at")) {
      sets.push("updated_at = ?");
      vals.push(now);
    }
    if (sets.length === 0) return;
    vals.push(chat.chatId);
    db.prepare(`UPDATE chats SET ${sets.join(", ")} WHERE chat_id = ?`).run(...vals);
  } finally {
    db.close();
  }
}

function readMemoryMode(chatId: string): { mode: MemoryMode; explicit: boolean; updatedAt?: string } {
  const db = openDb(filePath("group-memory.sqlite"), true);
  if (!db) return { mode: "decisions_only", explicit: false };
  try {
    if (!tableExists(db, "group_memory_settings")) return { mode: "decisions_only", explicit: false };
    const row = db.prepare(`SELECT mode, updated_at FROM group_memory_settings WHERE chat_id = ?`).get(chatId) as
      | { mode?: string; updated_at?: string }
      | undefined;
    if (!row) return { mode: "decisions_only", explicit: false };
    const mode: MemoryMode = row.mode === "off" || row.mode === "full" ? row.mode : "decisions_only";
    return { mode, explicit: true, ...(row.updated_at ? { updatedAt: String(row.updated_at) } : {}) };
  } catch {
    return { mode: "decisions_only", explicit: false };
  } finally {
    db.close();
  }
}

function writeMemoryMode(chatId: string, mode: MemoryMode): void {
  const db = ensureMemoryDb();
  try {
    const ts = nowIso(() => new Date());
    db.prepare(
      `INSERT INTO group_memory_settings (chat_id, mode, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(chat_id) DO UPDATE SET mode = excluded.mode, updated_at = excluded.updated_at`,
    ).run(chatId, mode, ts);
  } finally {
    db.close();
  }
}

function deleteMemoryModeRow(chatId: string): void {
  const db = openDb(filePath("group-memory.sqlite"), false);
  if (!db) return;
  try {
    if (tableExists(db, "group_memory_settings")) {
      db.prepare(`DELETE FROM group_memory_settings WHERE chat_id = ?`).run(chatId);
    }
  } finally {
    db.close();
  }
}

function readModerationMode(chatId: string): { mode: ModerationMode; explicit: boolean } {
  const mini = readMiniSettings();
  const raw = mini.moderationModes[chatId];
  if (raw === "off" || raw === "observe" || raw === "ask" || raw === "auto") return { mode: raw, explicit: true };
  return { mode: "off", explicit: false };
}

function writeModerationMode(chatId: string, mode: ModerationMode | undefined): void {
  const mini = readMiniSettings();
  if (mode === undefined) delete mini.moderationModes[chatId];
  else mini.moderationModes[chatId] = mode;
  writeMiniSettings(mini);
}

function readMemoryItems(chatId?: string): MiniMemoryItem[] {
  const db = openDb(filePath("group-memory.sqlite"), true);
  if (!db) return [];
  try {
    if (!tableExists(db, "group_memory_items")) return [];
    const rows = chatId
      ? (db.prepare(`SELECT * FROM group_memory_items WHERE chat_id = ? AND status != 'superseded' ORDER BY updated_at DESC LIMIT 200`).all(chatId) as Array<Record<string, unknown>>)
      : (db.prepare(`SELECT * FROM group_memory_items WHERE status != 'superseded' ORDER BY updated_at DESC LIMIT 200`).all() as Array<Record<string, unknown>>);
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
  } catch {
    return [];
  } finally {
    db.close();
  }
}

function readModerationRules(chatId: string): MiniModerationRule[] {
  const db = openDb(filePath("moderation.sqlite"), true);
  if (!db) return [];
  try {
    if (!tableExists(db, "moderation_rules")) return [];
    const rows = db.prepare(`SELECT * FROM moderation_rules WHERE chat_id = ? ORDER BY created_at ASC`).all(chatId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      kind: String(r.kind),
      ...(r.pattern ? { pattern: String(r.pattern) } : {}),
      ...(r.threshold != null ? { threshold: Number(r.threshold) } : {}),
      ...(r.window_seconds != null ? { windowSeconds: Number(r.window_seconds) } : {}),
      action: String(r.action ?? "delete"),
      enabled: Number(r.enabled ?? 1) !== 0,
    }));
  } catch {
    return [];
  } finally {
    db.close();
  }
}

function readModerationDecisions(): MiniInbox["moderation"] {
  const db = openDb(filePath("moderation.sqlite"), true);
  if (!db) return [];
  try {
    if (!tableExists(db, "moderation_decisions")) return [];
    const rows = db.prepare(`SELECT * FROM moderation_decisions ORDER BY created_at DESC LIMIT 100`).all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      chatId: String(r.chat_id),
      reason: String(r.reason),
      userId: String(r.user_id),
      action: String(r.action),
      status: String(r.status),
      dryRun: Number(r.dry_run ?? 1) !== 0,
      createdAt: String(r.created_at),
    }));
  } catch {
    return [];
  } finally {
    db.close();
  }
}

function readHandoffs(): MiniInbox["handoffs"] {
  const db = openDb(filePath("handoffs.sqlite"), true);
  if (!db) return [];
  try {
    if (!tableExists(db, "handoffs")) return [];
    const rows = db.prepare(`SELECT * FROM handoffs ORDER BY created_at DESC LIMIT 100`).all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      chatId: String(r.chat_id),
      reason: String(r.reason),
      status: String(r.status),
      ...(r.assignee ? { assignee: String(r.assignee) } : {}),
      ...(r.sla_due_at ? { slaDueAt: String(r.sla_due_at) } : {}),
      createdAt: String(r.created_at),
    }));
  } catch {
    return [];
  } finally {
    db.close();
  }
}

function readApprovals(): MiniInbox["approvals"] {
  const db = openDb(filePath("approvals.sqlite"), true);
  if (!db) return [];
  try {
    if (!tableExists(db, "approval_requests")) return [];
    const rows = db.prepare(`SELECT * FROM approval_requests ORDER BY created_at DESC LIMIT 100`).all() as Array<Record<string, unknown>>;
    return rows.map((r) => {
      let args: Record<string, unknown> | undefined;
      if (typeof r.args_json === "string" && r.args_json) {
        try {
          args = JSON.parse(r.args_json) as Record<string, unknown>;
        } catch {
          args = undefined;
        }
      }
      let risk = "medium";
      if (typeof r.payload_json === "string" && r.payload_json) {
        try {
          const payload = JSON.parse(r.payload_json) as { risk?: unknown };
          if (typeof payload.risk === "string") risk = payload.risk;
        } catch {
          // keep default
        }
      }
      return {
        id: String(r.id),
        action: String(r.action),
        status: String(r.status),
        ...(r.target ? { target: String(r.target) } : {}),
        userId: String(r.user_id),
        ...(r.chat_id ? { chatId: String(r.chat_id) } : {}),
        ...(args ? { args } : {}),
        ...(r.expires_at ? { expiresAt: String(r.expires_at) } : {}),
        createdAt: String(r.created_at),
        risk,
      };
    });
  } catch {
    return [];
  } finally {
    db.close();
  }
}

function readChatMap(): Map<string, string> {
  return new Map(readChats().map((c) => [c.chatId, c.title]));
}

function moderationLabels(): Record<string, string> {
  return { ...MODERATION_MODE_LABELS };
}

function memoryLabels(): Record<string, string> {
  return { ...MEMORY_MODE_LABELS };
}

const INTEGRATION_DEFS = [
  { id: "business", title: "Telegram Business", description: "Ответы в личных чатах клиентов", envFlag: "GRIHA_TELEGRAM_BUSINESS_MODE" },
  { id: "guest", title: "Guest Mode", description: "Ответы гостям в группах", envFlag: "GRIHA_TELEGRAM_GUEST_MODE" },
  { id: "mcp", title: "MCP-коннекторы", description: "Внешние инструменты и данные", envFlag: "GRIHA_MCP_ENABLED" },
  { id: "calendar", title: "Календарь", description: "Напоминания и встречи", envFlag: "GRIHA_CALENDAR_ENABLED" },
] as const;

export function createDefaultMiniProvider(deps: DefaultMiniProviderDeps): MiniAppProvider {
  const now = deps.now ?? (() => new Date());
  const undoActions = new Map<string, { chatId: string; expiresAt: number; run: () => Promise<void> }>();

  function appendAudit(entry: Omit<MiniAuditEntry, "at"> & { at?: string }): void {
    appendJsonl(filePath("mini-audit.jsonl"), {
      at: entry.at ?? now().toISOString(),
      actor: entry.actor,
      scope: entry.scope,
      targetId: entry.targetId,
      action: entry.action,
      before: entry.before,
      after: entry.after,
      source: entry.source,
    });
  }

  function chatDetail(chatId: string): MiniChatDetail {
    const chat = readChat(chatId);
    if (!chat) throw new MiniAppError(404, "chat_not_found");
    const rawRows = readRawRuleRows(chatId);
    const structured = rawRows.filter((r) => r.rule_key !== null && r.rule_key !== undefined);
    const ruleInputs: RuleRowInput[] = structured.map((row) => ({
      ruleKey: String(row.rule_key),
      value: parseRuleValue(row.rule_value) ?? false,
      source: row.source,
      enabled: row.enabled !== 0,
      updatedAt: row.updated_at,
    }));
    const memory = readMemoryMode(chatId);
    const moderation = readModerationMode(chatId);
    const settings = resolveEffectiveSettings({
      chat,
      rules: ruleInputs,
      memoryMode: memory.mode,
      memoryModeExplicit: memory.explicit,
      moderationMode: moderation.mode,
      moderationModeExplicit: moderation.explicit,
    });
    const revision = hashShort({
      chat: {
        chatId: chat.chatId,
        title: chat.title,
        status: chat.status,
        visibilityMode: chat.visibilityMode,
        presetId: chat.presetId ?? null,
        capabilities: chat.capabilities,
        updatedAt: chat.updatedAt ?? null,
      },
      rules: rawRows.map((r) => ({
        id: r.id,
        key: r.rule_key,
        value: r.rule_value,
        source: r.source,
        enabled: r.enabled,
        updatedAt: r.updated_at,
      })),
      memory: { mode: memory.mode, explicit: memory.explicit },
      moderation: { mode: moderation.mode, explicit: moderation.explicit },
    });
    const summary = chatSummary(chat, settings);
    return {
      chat: {
        ...summary,
        status: chat.status,
        ...(chat.scenario ? { scenario: chat.scenario } : {}),
        ...(chat.migratedFrom ? { migratedFrom: chat.migratedFrom } : {}),
        ...(chat.migratedTo ? { migratedTo: chat.migratedTo } : {}),
      },
      revision,
      settings,
      presets: Object.values(PRESETS).map((p) => ({ id: p.id, title: p.title, description: p.description })),
      customRules: rawRows
        .filter((r) => r.rule_key === null || r.rule_key === undefined)
        .map((r) => ({
          id: r.id,
          text: r.text,
          kind: r.kind,
          enabled: r.enabled !== 0,
          source: r.source,
          createdAt: r.created_at,
          updatedAt: r.updated_at,
        })),
      moderationRules: readModerationRules(chatId),
      memoryItems: readMemoryItems(chatId),
      memoryMode: memory.mode,
      moderationMode: moderation.mode,
    };
  }

  function chatSummary(chat: ChatRecord, settings: EffectiveSetting[]): MiniChatSummary {
    return {
      chatId: chat.chatId,
      title: chat.title,
      chatType: chat.chatType,
      status: chat.status,
      visibilityMode: chat.visibilityMode,
      presetId: chat.presetId ?? null,
      presetTitle: chat.presetId ? PRESETS[chat.presetId].title : "Настроено вручную",
      behaviorSummary: behaviorSummary(chat, settings),
      ...(chat.workspaceId ? { workspaceId: chat.workspaceId } : {}),
      capabilities: chat.capabilities,
      ...(chat.updatedAt ? { updatedAt: chat.updatedAt } : {}),
      ...(chat.lastSeenAt ? { lastSeenAt: chat.lastSeenAt } : {}),
    };
  }

  function listChatSummaries(): MiniChatSummary[] {
    return readChats().map((chat) => {
      const rows = readStructuredRuleRows(chat.chatId);
      const ruleInputs: RuleRowInput[] = rows.map((row) => ({
        ruleKey: String(row.rule_key),
        value: parseRuleValue(row.rule_value) ?? false,
        source: row.source,
        enabled: row.enabled !== 0,
        updatedAt: row.updated_at,
      }));
      const memory = readMemoryMode(chat.chatId);
      const moderation = readModerationMode(chat.chatId);
      const settings = resolveEffectiveSettings({
        chat,
        rules: ruleInputs,
        memoryMode: memory.mode,
        memoryModeExplicit: memory.explicit,
        moderationMode: moderation.mode,
        moderationModeExplicit: moderation.explicit,
      });
      return chatSummary(chat, settings);
    });
  }

  function restoreStructuredRows(chatId: string, key: string, rows: RawRuleRow[]): void {
    const db = ensureRulesDb();
    try {
      db.prepare(`DELETE FROM user_rules WHERE scope = 'chat' AND chat_id = ? AND rule_key = ?`).run(chatId, key);
      const insert = db.prepare(
        `INSERT INTO user_rules (id, scope, chat_id, owner_user_id, text, kind, rule_class, rule_key, rule_value, source, created_by, priority, enabled, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const row of rows) {
        insert.run(
          row.id,
          row.scope,
          row.chat_id,
          row.owner_user_id,
          row.text,
          row.kind,
          row.rule_class,
          row.rule_key,
          row.rule_value,
          row.source,
          row.created_by,
          row.priority,
          row.enabled,
          row.created_at,
          row.updated_at,
        );
      }
    } finally {
      db.close();
    }
  }

  function insertStructuredRules(
    chatId: string,
    rules: Array<{ key: string; value: string | boolean; kind: "hard" | "soft" }>,
    source: string,
    actor: string,
  ): void {
    if (rules.length === 0) return;
    const db = ensureRulesDb();
    try {
      const ts = nowIso(now);
      const insert = db.prepare(
        `INSERT INTO user_rules (id, scope, chat_id, owner_user_id, text, kind, rule_class, rule_key, rule_value, source, created_by, priority, enabled, created_at, updated_at)
         VALUES (?, 'chat', ?, NULL, ?, ?, ?, ?, ?, ?, ?, 100, 1, ?, ?)`,
      );
      for (const rule of rules) {
        insert.run(
          randomUUID(),
          chatId,
          `${rule.key} = ${String(rule.value)}`,
          rule.kind,
          rule.kind === "hard" ? "restriction" : "preference",
          rule.key,
          JSON.stringify(rule.value),
          source,
          actor,
          ts,
          ts,
        );
      }
    } finally {
      db.close();
    }
  }

  function upsertStructuredRule(chatId: string, key: string, value: string | boolean, actor: string): void {
    const db = ensureRulesDb();
    try {
      const ts = nowIso(now);
      const hard = HARD_RULE_KEYS[key] === true;
      db.prepare(`DELETE FROM user_rules WHERE scope = 'chat' AND chat_id = ? AND rule_key = ?`).run(chatId, key);
      db.prepare(
        `INSERT INTO user_rules (id, scope, chat_id, owner_user_id, text, kind, rule_class, rule_key, rule_value, source, created_by, priority, enabled, created_at, updated_at)
         VALUES (?, 'chat', ?, NULL, ?, ?, ?, ?, ?, 'mini:chat', ?, 100, 1, ?, ?)`,
      ).run(
        randomUUID(),
        chatId,
        `${key} = ${String(value)}`,
        hard ? "hard" : "soft",
        hard ? "restriction" : "preference",
        key,
        JSON.stringify(value),
        actor,
        ts,
        ts,
      );
    } finally {
      db.close();
    }
  }

  function stableValue(setting: EffectiveSetting): boolean | string {
    return setting.value;
  }

  function diffPreset(chat: ChatRecord, current: EffectiveSetting[], presetId: PresetId, actorId: string): Array<{ id: string; label: string; from: boolean | string; to: boolean | string }> {
    const presetRules = new Map(presetRulesWithActor(presetId, actorId).map((r) => [r.key, r.value]));
    const changes: Array<{ id: string; label: string; from: boolean | string; to: boolean | string }> = [];
    for (const def of CHAT_SETTINGS) {
      if (!RULE_SETTING_IDS.has(def.id)) continue;
      const currentSetting = current.find((s) => s.id === def.id);
      if (!currentSetting) continue;
      const to = presetRules.has(def.id) ? (presetRules.get(def.id) as boolean | string) : def.defaultValue;
      if (stableValue(currentSetting) !== to) {
        changes.push({ id: def.id, label: def.label, from: currentSetting.value, to });
      }
    }
    return changes;
  }

  return {
    async listChats() {
      return listChatSummaries();
    },

    async getChat(chatId) {
      return chatDetail(chatId);
    },

    async updateChatSettings(chatId, input) {
      const actor = input.actor ?? "owner";
      const before = chatDetail(chatId);
      if (input.revision && input.revision !== before.revision) {
        throw new MiniAppError(409, "revision_conflict", { currentRevision: before.revision });
      }
      if (!Array.isArray(input.changes) || input.changes.length === 0) {
        throw new MiniAppError(400, "no_changes");
      }
      const chat = readChat(chatId);
      if (!chat) throw new MiniAppError(404, "chat_not_found");
      const changed: string[] = [];
      const undoFns: Array<() => Promise<void> | void> = [];

      for (const change of input.changes) {
        const id = String(change.id ?? "");
        if (!id) throw new MiniAppError(400, "invalid_setting_id");
        if (change.reset === true) {
          if (id === "visibility") throw new MiniAppError(400, "cannot_reset_setting");
          if (id === "memoryMode") {
            const beforeMode = readMemoryMode(chatId);
            deleteMemoryModeRow(chatId);
            undoFns.push(() => {
              if (beforeMode.explicit) writeMemoryMode(chatId, beforeMode.mode);
              else deleteMemoryModeRow(chatId);
            });
          } else if (id === "moderationMode") {
            const beforeMode = readModerationMode(chatId);
            writeModerationMode(chatId, undefined);
            undoFns.push(() => writeModerationMode(chatId, beforeMode.explicit ? beforeMode.mode : undefined));
          } else if (RULE_SETTING_IDS.has(id)) {
            const ownerId = input.ownerUserId ?? actor;
            const keys = id === "only_my_messages" ? [id, "only_my_messages_user_id"] : [id];
            const previousRows = keys.map((key) => ({ key, rows: readRawRuleRows(chatId, key) }));
            for (const key of keys) restoreStructuredRows(chatId, key, []);
            if (chat.presetId) {
              const presetRows = presetRulesWithActor(chat.presetId, ownerId).filter((rule) => keys.includes(rule.key));
              insertStructuredRules(chatId, presetRows, `preset:${chat.presetId}`, actor);
            }
            undoFns.push(() => {
              for (const entry of previousRows) restoreStructuredRows(chatId, entry.key, entry.rows);
            });
          } else {
            throw new MiniAppError(400, "unknown_setting");
          }
          changed.push(id);
          continue;
        }
        if (id === "visibility") {
          const value = validatedSetting(id, change.value);
          if (typeof value !== "string") throw new MiniAppError(400, "invalid_value");
          const beforeVisibility = chat.visibilityMode;
          updateChatRecord(chat, { visibility_mode: value });
          chat.visibilityMode = value as VisibilityMode;
          undoFns.push(() => updateChatRecord(chat, { visibility_mode: beforeVisibility }));
        } else if (id === "memoryMode") {
          const value = validatedSetting(id, change.value);
          if (value !== "off" && value !== "decisions_only" && value !== "full") throw new MiniAppError(400, "invalid_value");
          const beforeMode = readMemoryMode(chatId);
          writeMemoryMode(chatId, value);
          undoFns.push(() => {
            if (beforeMode.explicit) writeMemoryMode(chatId, beforeMode.mode);
            else deleteMemoryModeRow(chatId);
          });
        } else if (id === "moderationMode") {
          const value = validatedSetting(id, change.value);
          if (value === "auto") throw new MiniAppError(409, "live_executor_unavailable");
          if (value !== "off" && value !== "observe" && value !== "ask") throw new MiniAppError(400, "invalid_value");
          const beforeMode = readModerationMode(chatId);
          writeModerationMode(chatId, value);
          undoFns.push(() => writeModerationMode(chatId, beforeMode.explicit ? beforeMode.mode : undefined));
        } else if (RULE_SETTING_IDS.has(id)) {
          const value = validatedSetting(id, change.value);
          if (id === "only_my_messages" && value === true) {
            const ownerId = input.ownerUserId ?? actor;
            const oldRows = readRawRuleRows(chatId, id);
            const oldUserIdRows = readRawRuleRows(chatId, "only_my_messages_user_id");
            upsertStructuredRule(chatId, id, true, actor);
            upsertStructuredRule(chatId, "only_my_messages_user_id", ownerId, actor);
            undoFns.push(() => {
              restoreStructuredRows(chatId, "only_my_messages_user_id", oldUserIdRows);
              restoreStructuredRows(chatId, id, oldRows);
            });
          } else {
            const oldRows = readRawRuleRows(chatId, id);
            upsertStructuredRule(chatId, id, value, actor);
            undoFns.push(() => restoreStructuredRows(chatId, id, oldRows));
          }
        } else {
          throw new MiniAppError(400, "unknown_setting");
        }
        changed.push(id);
      }

      const afterSettings = chatDetail(chatId);
      for (const id of changed) {
        const beforeSetting = before.settings.find((s) => s.id === id);
        const afterSetting = afterSettings.settings.find((s) => s.id === id);
        appendAudit({
          actor,
          scope: "chat",
          targetId: chatId,
          action: "setting.updated",
          before: beforeSetting ? { value: beforeSetting.value, source: beforeSetting.source } : undefined,
          after: afterSetting ? { value: afterSetting.value, source: afterSetting.source } : undefined,
          source: "mini-app",
        });
      }
      const undoToken = randomBytes(18).toString("base64url");
      undoActions.set(undoToken, {
        chatId,
        expiresAt: Date.now() + 10 * 60 * 1000,
        run: async () => {
          for (const fn of undoFns.reverse()) await fn();
        },
      });
      return { ok: true, changed, undoToken, detail: afterSettings };
    },

    async undo(token, actor = "owner") {
      const entry = undoActions.get(token);
      if (!entry || entry.expiresAt <= Date.now()) {
        undoActions.delete(token);
        throw new MiniAppError(404, "undo_expired");
      }
      undoActions.delete(token);
      await entry.run();
      appendAudit({
        actor,
        scope: "chat",
        targetId: entry.chatId,
        action: "setting.undo",
        source: "mini-app",
      });
      return { ok: true, chatId: entry.chatId, detail: chatDetail(entry.chatId) };
    },

    async previewPreset(chatId, presetId, actor = "owner", ownerUserId) {
      if (!isPresetId(presetId)) throw new MiniAppError(400, "preset_invalid");
      const detail = chatDetail(chatId);
      const chat = readChat(chatId)!;
      const changes = diffPreset(chat, detail.settings, presetId, ownerUserId ?? actor);
      const replacesOverrides = detail.settings.filter((s) => RULE_SETTING_IDS.has(s.id) && s.overridden).length;
      return {
        preset: { id: presetId, title: PRESETS[presetId].title, description: PRESETS[presetId].description },
        changes,
        replacesOverrides,
      };
    },

    async applyPreset(chatId, input) {
      const actor = input.actor ?? "owner";
      const ownerId = input.ownerUserId ?? actor;
      if (!isPresetId(input.presetId)) throw new MiniAppError(400, "preset_invalid");
      const before = chatDetail(chatId);
      if (input.revision && input.revision !== before.revision) {
        throw new MiniAppError(409, "revision_conflict", { currentRevision: before.revision });
      }
      const chat = readChat(chatId);
      if (!chat) throw new MiniAppError(404, "chat_not_found");
      const preset = PRESETS[input.presetId];
      const rules = presetRulesWithActor(input.presetId, ownerId);
      const db = ensureRulesDb();
      try {
        const placeholders = MANAGED_RULE_KEYS.map(() => "?").join(",");
        db.prepare(
          `DELETE FROM user_rules WHERE scope = 'chat' AND chat_id = ?
           AND rule_key IN (${placeholders})`,
        ).run(chatId, ...MANAGED_RULE_KEYS);
      } finally {
        db.close();
      }
      insertStructuredRules(chatId, rules, `preset:${input.presetId}`, actor);
      const nextStatus = chat.status === "pending" ? "active" : chat.status;
      updateChatRecord(chat, {
        preset_id: input.presetId,
        ...(nextStatus !== chat.status ? { status: nextStatus } : {}),
      });
      appendAudit({
        actor,
        scope: "chat",
        targetId: chatId,
        action: "preset.applied",
        before: { presetId: chat.presetId ?? null },
        after: { presetId: input.presetId, title: preset.title },
        source: "mini-app",
      });
      return { ok: true, detail: chatDetail(chatId) };
    },

    async simulate(chatId, input) {
      const detail = await this.getChat(chatId);
      const chat = readChat(chatId);
      if (!chat) throw new MiniAppError(404, "chat_not_found");
      return simulateChat({ chat, settings: detail.settings, sim: input });
    },

    async addCustomRule(chatId, input, actor = "owner") {
      const text = String(input.text ?? "").trim();
      if (text.length < 2 || text.length > 500) throw new MiniAppError(400, "rule_text_invalid");
      const chat = readChat(chatId);
      if (!chat) throw new MiniAppError(404, "chat_not_found");
      const db = ensureRulesDb();
      const id = randomUUID();
      const ts = nowIso(now);
      const kind = input.kind === "hard" ? "hard" : "soft";
      try {
        db.prepare(
          `INSERT INTO user_rules (id, scope, chat_id, owner_user_id, text, kind, rule_class, rule_key, rule_value, source, created_by, priority, enabled, created_at, updated_at)
           VALUES (?, 'chat', ?, NULL, ?, ?, ?, NULL, NULL, 'mini:custom', ?, 100, 1, ?, ?)`,
        ).run(id, chatId, text, kind, kind === "hard" ? "restriction" : "preference", actor, ts, ts);
      } finally {
        db.close();
      }
      appendAudit({ actor, scope: "chat", targetId: chatId, action: "rule.added", after: { text }, source: "mini-app" });
      return { id, text, kind, enabled: true, source: "mini:custom", createdAt: ts, updatedAt: ts };
    },

    async updateCustomRule(chatId, id, input, actor = "owner") {
      const db = ensureRulesDb();
      try {
        const row = db.prepare(`SELECT * FROM user_rules WHERE id = ? AND scope = 'chat' AND chat_id = ?`).get(id, chatId) as
          | RawRuleRow
          | undefined;
        if (!row) throw new MiniAppError(404, "rule_not_found");
        if (row.rule_key !== null && row.rule_key !== undefined) throw new MiniAppError(400, "rule_is_structured");
        const text = input.text !== undefined ? String(input.text).trim() : row.text;
        if (text.length < 2 || text.length > 500) throw new MiniAppError(400, "rule_text_invalid");
        const enabled = input.enabled !== undefined ? (input.enabled ? 1 : 0) : row.enabled;
        const kind = input.kind === "hard" || input.kind === "soft" ? input.kind : row.kind;
        const ts = nowIso(now);
        db.prepare(`UPDATE user_rules SET text = ?, enabled = ?, kind = ?, updated_at = ? WHERE id = ?`).run(text, enabled, kind, ts, id);
        appendAudit({ actor, scope: "chat", targetId: chatId, action: "rule.updated", before: { text: row.text, enabled: row.enabled !== 0 }, after: { text, enabled: enabled !== 0 }, source: "mini-app" });
        return { id, text, kind, enabled: enabled !== 0, source: row.source ?? "mini:custom", createdAt: row.created_at, updatedAt: ts };
      } finally {
        db.close();
      }
    },

    async deleteCustomRule(chatId, id, actor = "owner") {
      const db = ensureRulesDb();
      try {
        const row = db.prepare(`SELECT * FROM user_rules WHERE id = ? AND scope = 'chat' AND chat_id = ?`).get(id, chatId) as
          | RawRuleRow
          | undefined;
        if (!row) throw new MiniAppError(404, "rule_not_found");
        if (row.rule_key !== null && row.rule_key !== undefined) throw new MiniAppError(400, "rule_is_structured");
        db.prepare(`DELETE FROM user_rules WHERE id = ?`).run(id);
      } finally {
        db.close();
      }
      appendAudit({ actor, scope: "chat", targetId: chatId, action: "rule.deleted", before: { id }, source: "mini-app" });
      return { ok: true };
    },

    async getInbox() {
      const chats = readChatMap();
      const approvals = readApprovals().map((a) => ({
        ...a,
        ...(a.chatId && chats.has(a.chatId) ? { chatTitle: chats.get(a.chatId) } : {}),
      }));
      const moderation = readModerationDecisions().map((m) => ({
        ...m,
        ...(chats.has(m.chatId) ? { chatTitle: chats.get(m.chatId) } : {}),
      }));
      const learning = (await deps.controlProvider.listLearningProposals()).map((p) => ({
        id: p.id,
        title: p.title,
        status: p.status,
        createdAt: p.createdAt,
        ...(p.summary ? { summary: p.summary } : {}),
        ...(p.reason ? { reason: p.reason } : {}),
        ...(p.risk ? { risk: p.risk } : {}),
      }));
      const handoffs = readHandoffs().map((h) => ({
        ...h,
        ...(chats.has(h.chatId) ? { chatTitle: chats.get(h.chatId) } : {}),
      }));
      return { approvals, moderation, learning, handoffs };
    },

    async decideApproval(id, decision, actor) {
      const db = openDb(filePath("approvals.sqlite"), false);
      if (!db) throw new MiniAppError(404, "approval_not_found");
      try {
        if (!tableExists(db, "approval_requests")) throw new MiniAppError(404, "approval_not_found");
        const row = db.prepare(`SELECT * FROM approval_requests WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
        if (!row) throw new MiniAppError(404, "approval_not_found");
        if (String(row.status) !== "pending") throw new MiniAppError(409, "already_decided");
        if (row.expires_at && new Date(String(row.expires_at)).getTime() <= now().getTime()) {
          db.prepare(`UPDATE approval_requests SET status = 'expired', resolved_at = ? WHERE id = ?`).run(nowIso(now), id);
          throw new MiniAppError(409, "approval_expired");
        }
        const ownerOfRequest = String(row.user_id ?? "");
        let authorized: string[] = [];
        if (typeof row.authorized_approver_ids === "string" && row.authorized_approver_ids) {
          try {
            const parsed = JSON.parse(row.authorized_approver_ids) as unknown;
            if (Array.isArray(parsed)) authorized = parsed.filter((v): v is string => typeof v === "string");
          } catch {
            authorized = [];
          }
        }
        const selfAllowed = ownerOfRequest === actor && Number(row.allow_self_approve ?? 1) !== 0;
        if (!selfAllowed && !authorized.includes(actor)) {
          throw new MiniAppError(403, "not_authorized_approver");
        }
        const status = decision === "approve" ? "approved" : "rejected";
        const result = db.prepare(`UPDATE approval_requests SET status = ?, resolved_at = ? WHERE id = ? AND status = 'pending'`).run(status, nowIso(now), id);
        if (result.changes === 0) throw new MiniAppError(409, "already_decided");
        appendAudit({ actor, scope: "approval", targetId: id, action: `approval.${decision}`, after: { status }, source: "mini-app" });
        return { ok: true, status };
      } finally {
        db.close();
      }
    },

    async decideModeration(id, decision, actor) {
      const db = openDb(filePath("moderation.sqlite"), false);
      if (!db) throw new MiniAppError(404, "moderation_not_found");
      try {
        if (!tableExists(db, "moderation_decisions")) throw new MiniAppError(404, "moderation_not_found");
        const row = db.prepare(`SELECT * FROM moderation_decisions WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
        if (!row) throw new MiniAppError(404, "moderation_not_found");
        if (String(row.status) !== "queued") throw new MiniAppError(409, "already_decided");
        const status = decision === "approve" ? "approved" : "rejected";
        db.prepare(`UPDATE moderation_decisions SET status = ?, decided_by = ?, decided_at = ? WHERE id = ?`).run(status, actor, nowIso(now), id);
        appendAudit({ actor, scope: "moderation", targetId: id, action: `moderation.${decision}`, after: { status }, source: "mini-app" });
        return { ok: true, status, dryRun: Number(row.dry_run ?? 1) !== 0, executed: false as const };
      } finally {
        db.close();
      }
    },

    async decideLearning(id, decision) {
      const result = await deps.controlProvider.decideLearningProposal(id, decision);
      if (!result.ok) {
        const status = result.error === "not found" ? 404 : 409;
        throw new MiniAppError(status, result.error ?? "learning_decision_failed");
      }
      appendAudit({ actor: "owner", scope: "learning", targetId: id, action: `learning.${decision}`, source: "mini-app" });
      return { ok: true };
    },

    async actHandoff(id, action, actor) {
      const db = openDb(filePath("handoffs.sqlite"), false);
      if (!db) throw new MiniAppError(404, "handoff_not_found");
      try {
        if (!tableExists(db, "handoffs")) throw new MiniAppError(404, "handoff_not_found");
        const row = db.prepare(`SELECT * FROM handoffs WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
        if (!row) throw new MiniAppError(404, "handoff_not_found");
        const status = action === "assign" ? "assigned" : "closed";
        db.prepare(`UPDATE handoffs SET status = ?, assignee = ?, updated_at = ? WHERE id = ?`).run(
          status,
          action === "assign" ? actor : row.assignee ?? null,
          nowIso(now),
          id,
        );
        appendAudit({ actor, scope: "handoff", targetId: id, action: `handoff.${action}`, after: { status }, source: "mini-app" });
        return { ok: true, status };
      } finally {
        db.close();
      }
    },

    async listMemory(filter = {}) {
      let items = readMemoryItems(filter.chatId);
      if (filter.kind) items = items.filter((i) => i.kind === filter.kind);
      if (filter.status) items = items.filter((i) => i.status === filter.status);
      if (filter.query) {
        const q = filter.query.toLowerCase();
        items = items.filter((i) => i.text.toLowerCase().includes(q));
      }
      return items;
    },

    async updateMemoryStatus(id, status) {
      const allowed = ["confirmed", "candidate", "open", "answered", "done", "cancelled", "superseded"];
      if (!allowed.includes(status)) throw new MiniAppError(400, "memory_status_invalid");
      const db = openDb(filePath("group-memory.sqlite"), false);
      if (!db) throw new MiniAppError(404, "memory_not_found");
      try {
        if (!tableExists(db, "group_memory_items")) throw new MiniAppError(404, "memory_not_found");
        const info = db.prepare(`UPDATE group_memory_items SET status = ?, updated_at = ? WHERE id = ?`).run(status, nowIso(now), id);
        if (info.changes === 0) throw new MiniAppError(404, "memory_not_found");
        const row = db.prepare(`SELECT * FROM group_memory_items WHERE id = ?`).get(id) as Record<string, unknown>;
        appendAudit({ actor: "owner", scope: "memory", targetId: id, action: "memory.status", after: { status }, source: "mini-app" });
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

    async deleteMemory(id) {
      const db = openDb(filePath("group-memory.sqlite"), false);
      if (!db) throw new MiniAppError(404, "memory_not_found");
      try {
        if (!tableExists(db, "group_memory_items")) throw new MiniAppError(404, "memory_not_found");
        const info = db.prepare(`DELETE FROM group_memory_items WHERE id = ?`).run(id);
        if (info.changes === 0) throw new MiniAppError(404, "memory_not_found");
      } finally {
        db.close();
      }
      appendAudit({ actor: "owner", scope: "memory", targetId: id, action: "memory.deleted", source: "mini-app" });
      return { ok: true };
    },

    async getInsights(chatId, period = "24h") {
      const periodMs = period === "30d" ? 30 * 86_400_000 : period === "7d" ? 7 * 86_400_000 : 86_400_000;
      const cutoff = now().getTime() - periodMs;
      const within = (iso?: string): boolean => {
        if (!iso) return false;
        const t = Date.parse(iso);
        return Number.isFinite(t) && t >= cutoff;
      };
      const chats = readChats();
      const selected = chatId ? chats.filter((c) => c.chatId === chatId) : chats;
      const allMemory = readMemoryItems().filter((item) => within(item.updatedAt));
      const allModeration = readModerationDecisions().filter((item) => within(item.createdAt));
      const allHandoffs = readHandoffs().filter((item) => within(item.createdAt));
      const allApprovals = readApprovals().filter((item) => within(item.createdAt));
      const memory = chatId ? allMemory.filter((item) => item.chatId === chatId) : allMemory;
      const moderation = chatId ? allModeration.filter((item) => item.chatId === chatId) : allModeration;
      const handoffs = chatId ? allHandoffs.filter((item) => item.chatId === chatId) : allHandoffs;
      const approvals = chatId ? allApprovals.filter((item) => item.chatId === chatId) : allApprovals;
      const byChat = selected.map((chat) => ({
        chatId: chat.chatId,
        title: chat.title,
        memory: allMemory.filter((item) => item.chatId === chat.chatId).length,
        moderation: allModeration.filter((item) => item.chatId === chat.chatId).length,
        handoffs: allHandoffs.filter((item) => item.chatId === chat.chatId).length,
      }));
      return {
        period,
        ...(chatId ? { chatId } : {}),
        metrics: {
          chats: selected.length,
          memoryItems: memory.length,
          moderation: moderation.length,
          handoffs: handoffs.length,
          approvals: approvals.length,
        },
        byChat,
      };
    },

    async getAssistant() {
      const settings = await deps.settingsProvider.getSettings();
      const raw = readMiniSettings();
      const extended = effectiveExtended(raw.extended);
      const revision = hashShort({ settingsRevision: settings.revision, extended });
      return {
        revision,
        settings,
        extended,
        meta: {
          tools: TOOL_DEFINITIONS.map((t) => ({ ...t, enabled: extended.tools[t.id] === true })),
        },
      };
    },

    async updateAssistant(input, actor) {
      const before = await this.getAssistant();
      const revision = typeof input.revision === "string" ? input.revision : undefined;
      if (revision && revision !== before.revision) {
        throw new MiniAppError(409, "revision_conflict", { currentRevision: before.revision });
      }
      const patch = (input.patch && typeof input.patch === "object" ? input.patch : input) as Record<string, unknown>;
      // Validate extended enums before writing config.json, otherwise a mixed
      // request could persist style/provider changes and then fail validation.
      if (patch.memoryDefault !== undefined && !["off", "decisions_only", "full"].includes(String(patch.memoryDefault))) {
        throw new MiniAppError(400, "memoryDefault_invalid");
      }
      if (patch.approvalsThreshold !== undefined && !["medium", "high", "critical"].includes(String(patch.approvalsThreshold))) {
        throw new MiniAppError(400, "approvalsThreshold_invalid");
      }
      const existingPatch: Record<string, unknown> = {};
      const stylePatch: Record<string, string> = {};
      if (patch.style && typeof patch.style === "object") {
        Object.assign(stylePatch, patch.style as Record<string, string>);
      }
      for (const key of ["tone", "length", "language", "emoji", "address"]) {
        if (typeof patch[key] === "string") stylePatch[key] = String(patch[key]);
      }
      if (Object.keys(stylePatch).length) {
        existingPatch.style = stylePatch;
      }
      if (patch.profile !== undefined) existingPatch.profile = patch.profile;
      if (patch.documents !== undefined) existingPatch.documents = patch.documents;
      if (patch.provider !== undefined) existingPatch.provider = patch.provider;
      if (patch.model !== undefined) existingPatch.model = patch.model;

      const changed: string[] = [];
      let requiresRestart = false;
      if (Object.keys(existingPatch).length) {
        try {
          const result = await deps.settingsProvider.updateSettings(existingPatch, actor);
          changed.push(...result.changed);
          requiresRestart = result.restartRequired;
        } catch (err) {
          if (err instanceof SettingsError) throw new MiniAppError(err.status, err.code);
          throw err;
        }
      }

      const raw = readMiniSettings();
      const next = effectiveExtended(raw.extended);
      let extendedChanged = false;
      if (patch.tools && typeof patch.tools === "object") {
        for (const [key, value] of Object.entries(patch.tools as Record<string, unknown>)) {
          if (key in next.tools && typeof value === "boolean" && next.tools[key] !== value) {
            next.tools[key] = value;
            changed.push(`tools.${key}`);
            extendedChanged = true;
          }
        }
      }
      for (const key of ["memoryDefault", "approvalsThreshold"] as const) {
        const value = patch[key];
        if (typeof value === "string" && (next as unknown as Record<string, unknown>)[key] !== value) {
          const validated = key === "memoryDefault"
            ? (value === "off" || value === "decisions_only" || value === "full" ? value : null)
            : (value === "medium" || value === "high" || value === "critical" ? value : null);
          if (validated === null) throw new MiniAppError(400, `${key}_invalid`);
          (next as unknown as Record<string, unknown>)[key] = validated;
          changed.push(key);
          extendedChanged = true;
        }
      }
      for (const key of ["memoryConfirm", "learningCollect", "learningAuto", "redactPii"] as const) {
        if (typeof patch[key] === "boolean" && next[key] !== patch[key]) {
          next[key] = patch[key] as boolean;
          changed.push(key);
          extendedChanged = true;
        }
      }
      for (const key of ["approvalsTtl", "messagesPerMinute", "dailyCost"] as const) {
        if (typeof patch[key] === "number" && Number.isFinite(patch[key])) {
          const validated = key === "approvalsTtl"
            ? Math.min(120, Math.max(5, Math.round(patch[key] as number)))
            : key === "messagesPerMinute"
              ? Math.min(120, Math.max(1, Math.round(patch[key] as number)))
              : Math.max(0, patch[key] as number);
          if (next[key] !== validated) {
            next[key] = validated;
            changed.push(key);
            extendedChanged = true;
          }
        }
      }
      if (extendedChanged) {
        raw.extended = next;
        writeMiniSettings(raw);
      }
      for (const key of changed) {
        appendAudit({ actor, scope: "assistant", action: "assistant.updated", after: { key }, source: "mini-app" });
      }
      const after = await this.getAssistant();
      return { ...after, changed, requiresRestart };
    },

    async listWidgets() {
      return readMiniSettings().widgets.map((w) => ({
        id: w.id,
        title: w.title,
        ...(w.description ? { description: w.description } : {}),
        updatedAt: w.updatedAt,
      }));
    },

    async createWidget(input, actor) {
      const title = String(input.title ?? "").trim();
      if (title.length < 2 || title.length > 120) throw new MiniAppError(400, "widget_title_invalid");
      const raw = readMiniSettings();
      const widget = {
        id: randomUUID(),
        title,
        ...(input.description ? { description: String(input.description).slice(0, 300) } : {}),
        updatedAt: nowIso(now),
      };
      raw.widgets.unshift(widget);
      writeMiniSettings(raw);
      appendAudit({ actor, scope: "widgets", targetId: widget.id, action: "widget.created", after: { title }, source: "mini-app" });
      return widget;
    },

    async deleteWidget(id, actor) {
      const raw = readMiniSettings();
      const idx = raw.widgets.findIndex((w) => w.id === id);
      if (idx < 0) throw new MiniAppError(404, "widget_not_found");
      raw.widgets.splice(idx, 1);
      writeMiniSettings(raw);
      appendAudit({ actor, scope: "widgets", targetId: id, action: "widget.deleted", source: "mini-app" });
      return { ok: true };
    },

    async listIntegrations() {
      const raw = readMiniSettings();
      return INTEGRATION_DEFS.map((def) => {
        const persisted = raw.integrations[def.id];
        const envOn = process.env[def.envFlag] === "1";
        const enabled = typeof persisted === "boolean" ? persisted : envOn;
        return {
          id: def.id,
          title: def.title,
          description: def.description,
          enabled,
          state: enabled ? "включено" : "не подключено",
        };
      });
    },

    async toggleIntegration(id, enabled, actor) {
      const def = INTEGRATION_DEFS.find((d) => d.id === id);
      if (!def) throw new MiniAppError(404, "integration_not_found");
      const raw = readMiniSettings();
      raw.integrations[id] = enabled;
      writeMiniSettings(raw);
      appendAudit({ actor, scope: "integrations", targetId: id, action: `integration.${enabled ? "enabled" : "disabled"}`, source: "mini-app" });
      const envOn = process.env[def.envFlag] === "1";
      return {
        id: def.id,
        title: def.title,
        description: def.description,
        enabled,
        state: enabled ? "включено" : envOn ? "не подключено" : "не подключено",
      };
    },

    async getDiagnostics() {
      const cfg = loadConfig();
      const dir = configDir();
      const checks = [
        { id: "config", label: "Конфигурация", ok: cfg !== null, detail: cfg ? filePath("config.json") : "config.json не найден" },
        { id: "provider", label: "Провайдер модели", ok: Boolean(cfg?.provider && cfg?.model), detail: cfg ? `${cfg.provider}/${cfg.model}` : undefined },
        { id: "apiKey", label: "Ключ провайдера", ok: Boolean(cfg?.apiKey?.trim() || cfg?.models?.main?.apiKey?.trim()), detail: "хранится на сервере" },
        { id: "telegram", label: "Telegram-бот", ok: Boolean(cfg?.telegram?.botToken?.trim()), detail: "токен не показывается" },
        { id: "owner", label: "Доступ владельца", ok: Boolean(cfg?.ownerUserId?.trim() || (process.env.GRIHA_MINI_OWNER_IDS ?? "").trim()), detail: "закрытый доступ" },
        {
          id: "widgets",
          label: "HTML-виджеты",
          ok: false,
          detail: "недоступны в production (ограничение Telegram)",
        },
      ];
      const miniCfg = {
        url: process.env.GRIHA_MINI_APP_URL?.trim() || null,
        shortName: process.env.GRIHA_MINI_APP_SHORT_NAME?.trim() || "app",
        defaultStartapp: process.env.GRIHA_MINI_APP_STARTAPP?.trim() || "griha",
        widgetsBlocked: true,
      };
      return {
        ok: checks.every((c) => c.ok || c.id === "widgets"),
        configDir: dir,
        node: process.version,
        checks,
        files: {
          "config.json": exists("config.json"),
          "telegram.sqlite": exists("telegram.sqlite"),
          "rules.sqlite": exists("rules.sqlite"),
          "chat-setup.json": exists("chat-setup.json"),
          "group-memory.sqlite": exists("group-memory.sqlite"),
          "moderation.sqlite": exists("moderation.sqlite"),
          "handoffs.sqlite": exists("handoffs.sqlite"),
          "approvals.sqlite": exists("approvals.sqlite"),
          "mini-settings.json": exists("mini-settings.json"),
        },
        miniApp: miniCfg,
      };
    },

    async getAudit(limit = 100) {
      const file = filePath("mini-audit.jsonl");
      const entries: MiniAuditEntry[] = [];
      if (fs.existsSync(file)) {
        try {
          const lines = fs.readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean).slice(-limit).reverse();
          for (const line of lines) {
            try {
              entries.push(JSON.parse(line) as MiniAuditEntry);
            } catch {
              // skip corrupt
            }
          }
        } catch {
          // ignore
        }
      }
      const settingsAudit = await deps.settingsProvider.listSettingsAudit();
      for (const entry of settingsAudit.slice(0, limit)) {
        entries.push({
          at: entry.at,
          actor: entry.actor,
          scope: "assistant",
          action: "settings.updated",
          before: entry.before,
          after: entry.after,
          source: "settings-api",
        });
      }
      return entries.sort((a, b) => b.at.localeCompare(a.at)).slice(0, limit);
    },

    async getMeta() {
      return {
        presets: Object.values(PRESETS).map((p) => ({
          id: p.id,
          title: p.title,
          description: p.description,
          rules: p.rules.map((r) => ({ key: r.key, value: r.value })),
        })),
        settings: CHAT_SETTINGS,
        labels: { memoryModes: memoryLabels(), moderationModes: moderationLabels() },
      };
    },

    async getChatSummariesForOverview() {
      const chats = listChatSummaries();
      return {
        total: chats.length,
        active: chats.filter((c) => c.status === "active").length,
        recent: chats.slice(0, 3),
      };
    },
  };
}
