import { isRecord } from "./guards.js";
import type {
  WidgetAccessSpec,
  WidgetAction,
  WidgetActionPermission,
  WidgetBlock,
  WidgetDocument,
  WidgetKind,
  WidgetTableCell,
  WidgetTableColumn,
  WidgetTemplateId,
  WidgetTone,
  WidgetValidationResult,
} from "./types.js";

export const WIDGET_LIMITS = {
  maxJsonBytes: 256 * 1024,
  maxBlocks: 20,
  maxRows: 500,
  maxColumns: 30,
  maxActions: 8,
  maxTabs: 5,
  maxMetrics: 20,
  maxBars: 50,
  maxTitleLength: 120,
  maxDescriptionLength: 500,
  maxTextLength: 4000,
  maxCellLength: 500,
} as const;

export const ALLOWED_WIDGET_ACTIONS = [
  "ack",
  "approve",
  "deny",
  "confirm_receipt",
  "skip",
  "timesheet.approve",
] as const;

const WIDGET_KINDS: readonly WidgetKind[] = [
  "timesheet",
  "finance",
  "approvals",
  "tasks",
  "report",
  "custom",
];

const TONES: readonly WidgetTone[] = ["default", "success", "warning", "danger"];
const COLUMN_TYPES = ["text", "number", "money", "date", "percent", "badge", "progress"] as const;
const ACTION_PERMISSIONS: readonly WidgetActionPermission[] = ["owner", "chat_admin", "chat_member"];
const ACTION_VARIANTS = ["default", "secondary", "destructive"] as const;
const ACTION_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const CHAT_ID_RE = /^-?\d{1,24}$/;
const USER_ID_RE = /^\d{1,24}$/;

function cleanString(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const s = value.trim();
  if (!s || s.length > max) return null;
  return s;
}

function parseAccess(raw: unknown, errors: string[]): WidgetAccessSpec {
  if (raw === undefined) return { mode: "owner" };
  if (!isRecord(raw)) {
    errors.push("access: must be an object");
    return { mode: "owner" };
  }
  const mode = raw.mode;
  if (mode !== "owner" && mode !== "chat" && mode !== "users") {
    errors.push("access.mode: expected owner | chat | users");
    return { mode: "owner" };
  }
  if (mode === "owner") return { mode };
  if (mode === "chat") {
    const chatId = typeof raw.chatId === "string" ? raw.chatId.trim() : "";
    if (!CHAT_ID_RE.test(chatId)) errors.push("access.chatId: required numeric Telegram chat id");
    const membershipRaw = raw.membership;
    const membership = membershipRaw === undefined ? "strict" : membershipRaw;
    if (membership !== "strict" && membership !== "token") {
      errors.push("access.membership: expected strict | token");
    }
    return { mode, ...(chatId ? { chatId } : {}), membership: membership === "token" ? "token" : "strict" };
  }
  const rawIds = Array.isArray(raw.userIds) ? raw.userIds : [];
  const userIds = rawIds.map((v) => String(v).trim()).filter((v) => USER_ID_RE.test(v));
  if (userIds.length === 0) errors.push("access.userIds: at least one numeric Telegram user id required");
  if (userIds.length !== rawIds.length) errors.push("access.userIds: invalid user id");
  return { mode, userIds };
}

function parseActions(raw: unknown, errors: string[]): WidgetAction[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) {
    errors.push("actions: must be an array");
    return undefined;
  }
  if (raw.length > WIDGET_LIMITS.maxActions) errors.push(`actions: max ${WIDGET_LIMITS.maxActions}`);
  const out: WidgetAction[] = [];
  const seen = new Set<string>();
  for (const [i, item] of raw.entries()) {
    const prefix = `actions[${i}]`;
    if (!isRecord(item)) {
      errors.push(`${prefix}: must be an object`);
      continue;
    }
    const id = typeof item.id === "string" ? item.id.trim() : "";
    if (!ACTION_ID_RE.test(id)) {
      errors.push(`${prefix}.id: invalid id`);
      continue;
    }
    if (!(ALLOWED_WIDGET_ACTIONS as readonly string[]).includes(id)) {
      errors.push(`${prefix}.id: unsupported action "${id}"`);
    }
    if (seen.has(id)) errors.push(`${prefix}.id: duplicate action ${id}`);
    seen.add(id);
    const label = cleanString(item.label, 80);
    if (!label) {
      errors.push(`${prefix}.label: required (2..80 chars)`);
      continue;
    }
    const permission = item.permission;
    if (typeof permission !== "string" || !(ACTION_PERMISSIONS as readonly string[]).includes(permission)) {
      errors.push(`${prefix}.permission: expected owner | chat_admin | chat_member`);
      continue;
    }
    const variant =
      typeof item.variant === "string" && (ACTION_VARIANTS as readonly string[]).includes(item.variant)
        ? (item.variant as WidgetAction["variant"])
        : undefined;
    if (item.variant !== undefined && variant === undefined) errors.push(`${prefix}.variant: invalid`);
    if (item.confirm !== undefined) {
      if (typeof item.confirm !== "string" || item.confirm.length > 300) {
        errors.push(`${prefix}.confirm: max 300 chars`);
      }
    }
    out.push({
      id,
      label,
      permission: permission as WidgetActionPermission,
      ...(variant ? { variant } : {}),
      ...(typeof item.confirm === "string" ? { confirm: item.confirm.trim() } : {}),
    });
  }
  return out.length ? out : undefined;
}

function parseCell(value: unknown): WidgetTableCell | undefined {
  if (value === null || typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "string" && value.length <= WIDGET_LIMITS.maxCellLength) return value;
  return undefined;
}

function parseColumns(raw: unknown, prefix: string, errors: string[]): WidgetTableColumn[] | null {
  if (!Array.isArray(raw)) {
    errors.push(`${prefix}.columns: must be an array`);
    return null;
  }
  if (raw.length === 0 || raw.length > WIDGET_LIMITS.maxColumns) {
    errors.push(`${prefix}.columns: expected 1..${WIDGET_LIMITS.maxColumns}`);
  }
  const columns: WidgetTableColumn[] = [];
  for (const [i, item] of raw.entries()) {
    if (!isRecord(item)) {
      errors.push(`${prefix}.columns[${i}]: must be an object`);
      continue;
    }
    const key = typeof item.key === "string" ? item.key.trim() : "";
    if (!/^[A-Za-z0-9_]{1,64}$/.test(key)) {
      errors.push(`${prefix}.columns[${i}].key: invalid key`);
      continue;
    }
    const label = cleanString(item.label, 80);
    if (!label) {
      errors.push(`${prefix}.columns[${i}].label: required`);
      continue;
    }
    const type =
      typeof item.type === "string" && (COLUMN_TYPES as readonly string[]).includes(item.type)
        ? (item.type as WidgetTableColumn["type"])
        : "text";
    if (item.type !== undefined && item.type !== type) {
      errors.push(`${prefix}.columns[${i}].type: invalid`);
    }
    columns.push({ key, label, type });
  }
  return columns;
}

function parseBlocks(raw: unknown, errors: string[], allowTabs: boolean): WidgetBlock[] {
  if (!Array.isArray(raw)) {
    errors.push("blocks: must be an array");
    return [];
  }
  if (raw.length === 0 || raw.length > WIDGET_LIMITS.maxBlocks) {
    errors.push(`blocks: expected 1..${WIDGET_LIMITS.maxBlocks}`);
  }
  const blocks: WidgetBlock[] = [];
  for (const [i, item] of raw.entries()) {
    const prefix = `blocks[${i}]`;
    if (!isRecord(item)) {
      errors.push(`${prefix}: must be an object`);
      continue;
    }
    const type = item.type;
    switch (type) {
      case "heading": {
        const text = cleanString(item.text, 200);
        if (!text) {
          errors.push(`${prefix}.text: required (max 200)`);
          break;
        }
        const level = item.level === 3 ? 3 : 2;
        blocks.push({ type: "heading", text, level });
        break;
      }
      case "text": {
        if (typeof item.text !== "string" || item.text.length === 0 || item.text.length > WIDGET_LIMITS.maxTextLength) {
          errors.push(`${prefix}.text: required (max ${WIDGET_LIMITS.maxTextLength})`);
          break;
        }
        blocks.push({ type: "text", text: item.text });
        break;
      }
      case "metrics": {
        if (!Array.isArray(item.items) || item.items.length === 0 || item.items.length > WIDGET_LIMITS.maxMetrics) {
          errors.push(`${prefix}.items: expected 1..${WIDGET_LIMITS.maxMetrics}`);
          break;
        }
        const metrics = [];
        for (const [j, m] of item.items.entries()) {
          if (!isRecord(m)) {
            errors.push(`${prefix}.items[${j}]: must be an object`);
            continue;
          }
          const label = cleanString(m.label, 80);
          const value = cleanString(String(m.value ?? ""), 80);
          if (!label || !value) {
            errors.push(`${prefix}.items[${j}]: label and value required`);
            continue;
          }
          const tone =
            typeof m.tone === "string" && (TONES as readonly string[]).includes(m.tone)
              ? (m.tone as WidgetTone)
              : undefined;
          const hint = m.hint !== undefined ? cleanString(String(m.hint), 120) ?? undefined : undefined;
          metrics.push({ label, value, ...(hint ? { hint } : {}), ...(tone ? { tone } : {}) });
        }
        if (metrics.length) blocks.push({ type: "metrics", items: metrics });
        break;
      }
      case "table": {
        const columns = parseColumns(item.columns, prefix, errors);
        if (!columns || columns.length === 0) break;
        const keys = new Set(columns.map((c) => c.key));
        if (!Array.isArray(item.rows)) {
          errors.push(`${prefix}.rows: must be an array`);
          break;
        }
        if (item.rows.length > WIDGET_LIMITS.maxRows) {
          errors.push(`${prefix}.rows: max ${WIDGET_LIMITS.maxRows}`);
        }
        const rows: Array<Record<string, WidgetTableCell>> = [];
        for (const [ri, row] of item.rows.slice(0, WIDGET_LIMITS.maxRows).entries()) {
          if (!isRecord(row)) {
            errors.push(`${prefix}.rows[${ri}]: must be an object`);
            continue;
          }
          const out: Record<string, WidgetTableCell> = {};
          for (const key of keys) {
            const parsed = parseCell(row[key] ?? null);
            if (parsed === undefined) {
              errors.push(`${prefix}.rows[${ri}].${key}: cell too long or unsupported type`);
              continue;
            }
            out[key] = parsed;
          }
          rows.push(out);
        }
        const filterBy = Array.isArray(item.filterBy)
          ? item.filterBy.filter((k): k is string => typeof k === "string" && keys.has(k))
          : undefined;
        const title = item.title !== undefined ? cleanString(String(item.title), 120) ?? undefined : undefined;
        const id = typeof item.id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(item.id) ? item.id : undefined;
        const pageSize =
          typeof item.pageSize === "number" && Number.isFinite(item.pageSize)
            ? Math.min(500, Math.max(5, Math.round(item.pageSize)))
            : undefined;
        blocks.push({
          type: "table",
          ...(id ? { id } : {}),
          ...(title ? { title } : {}),
          columns,
          rows,
          ...(filterBy?.length ? { filterBy } : {}),
          ...(pageSize ? { pageSize } : {}),
        });
        break;
      }
      case "bars": {
        if (!Array.isArray(item.items) || item.items.length === 0 || item.items.length > WIDGET_LIMITS.maxBars) {
          errors.push(`${prefix}.items: expected 1..${WIDGET_LIMITS.maxBars}`);
          break;
        }
        const items = [];
        for (const [j, b] of item.items.entries()) {
          if (!isRecord(b)) {
            errors.push(`${prefix}.items[${j}]: must be an object`);
            continue;
          }
          const label = cleanString(b.label, 80);
          const value = typeof b.value === "number" && Number.isFinite(b.value) ? b.value : null;
          if (!label || value === null) {
            errors.push(`${prefix}.items[${j}]: label and numeric value required`);
            continue;
          }
          const max = typeof b.max === "number" && Number.isFinite(b.max) && b.max > 0 ? b.max : undefined;
          const hint = b.hint !== undefined ? cleanString(String(b.hint), 120) ?? undefined : undefined;
          items.push({ label, value, ...(max ? { max } : {}), ...(hint ? { hint } : {}) });
        }
        if (items.length) {
          const title = item.title !== undefined ? cleanString(String(item.title), 120) ?? undefined : undefined;
          blocks.push({ type: "bars", items, ...(title ? { title } : {}) });
        }
        break;
      }
      case "callout": {
        const text = cleanString(item.text, WIDGET_LIMITS.maxTextLength);
        if (!text) {
          errors.push(`${prefix}.text: required`);
          break;
        }
        const tone =
          typeof item.tone === "string" && (TONES as readonly string[]).includes(item.tone)
            ? (item.tone as WidgetTone)
            : undefined;
        const title = item.title !== undefined ? cleanString(String(item.title), 120) ?? undefined : undefined;
        blocks.push({ type: "callout", text, ...(title ? { title } : {}), ...(tone ? { tone } : {}) });
        break;
      }
      case "divider":
        blocks.push({ type: "divider" });
        break;
      case "calendar": {
        if (!Array.isArray(item.events)) {
          errors.push(`${prefix}.events: must be an array`);
          break;
        }
        if (item.events.length > 1000) errors.push(`${prefix}.events: max 1000`);
        const events = [];
        for (const [j, raw] of item.events.entries()) {
          if (!isRecord(raw)) {
            errors.push(`${prefix}.events[${j}]: must be an object`);
            continue;
          }
          const date = typeof raw.date === "string" ? raw.date.trim() : "";
          if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(`${date}T00:00:00Z`))) {
            errors.push(`${prefix}.events[${j}].date: expected YYYY-MM-DD`);
            continue;
          }
          const title = cleanString(raw.title, 120);
          if (!title) {
            errors.push(`${prefix}.events[${j}].title: required`);
            continue;
          }
          const subtitle = typeof raw.subtitle === "string" ? cleanString(raw.subtitle, 120) ?? undefined : undefined;
          const hours = typeof raw.hours === "number" && Number.isFinite(raw.hours) ? raw.hours : undefined;
          const status = typeof raw.status === "string" ? cleanString(raw.status, 60) ?? undefined : undefined;
          const tone =
            typeof raw.tone === "string" && (TONES as readonly string[]).includes(raw.tone)
              ? (raw.tone as WidgetTone)
              : undefined;
          const color = typeof raw.color === "string" && /^#[0-9a-fA-F]{6}$/.test(raw.color) ? raw.color : undefined;
          events.push({
            date,
            title,
            ...(subtitle ? { subtitle } : {}),
            ...(hours !== undefined ? { hours } : {}),
            ...(status ? { status } : {}),
            ...(tone ? { tone } : {}),
            ...(color ? { color } : {}),
          });
        }
        const month = typeof item.month === "string" && /^\d{4}-\d{2}$/.test(item.month) ? item.month : undefined;
        const id = typeof item.id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(item.id) ? item.id : undefined;
        const title = item.title !== undefined ? cleanString(String(item.title), 120) ?? undefined : undefined;
        const weekStartsOn = item.weekStartsOn === 0 ? 0 : 1;
        blocks.push({
          type: "calendar",
          ...(id ? { id } : {}),
          ...(title ? { title } : {}),
          ...(month ? { month } : {}),
          weekStartsOn,
          events,
        });
        break;
      }
      case "tabs": {
        if (!allowTabs) {
          errors.push(`${prefix}: nested tabs are not allowed`);
          break;
        }
        if (!Array.isArray(item.tabs) || item.tabs.length === 0 || item.tabs.length > WIDGET_LIMITS.maxTabs) {
          errors.push(`${prefix}.tabs: expected 1..${WIDGET_LIMITS.maxTabs}`);
          break;
        }
        const tabs = [];
        for (const [j, tab] of item.tabs.entries()) {
          if (!isRecord(tab)) {
            errors.push(`${prefix}.tabs[${j}]: must be an object`);
            continue;
          }
          const label = cleanString(tab.label, 60);
          if (!label) {
            errors.push(`${prefix}.tabs[${j}].label: required`);
            continue;
          }
          const nested = parseBlocks(tab.blocks, errors, false);
          if (nested.some((b) => b.type === "tabs")) errors.push(`${prefix}.tabs[${j}]: nested tabs forbidden`);
          tabs.push({ label, blocks: nested.filter((b) => b.type !== "tabs") as Exclude<WidgetBlock, { type: "tabs" }>[] });
        }
        if (tabs.length) blocks.push({ type: "tabs", tabs });
        break;
      }
      default:
        errors.push(`${prefix}.type: unsupported block ${String(type)}`);
    }
  }
  return blocks;
}

export function validateWidgetDocument(input: unknown): WidgetValidationResult {
  const errors: string[] = [];
  if (!isRecord(input)) return { ok: false, errors: ["document: must be an object"] };
  let byteLength = 0;
  try {
    byteLength = Buffer.byteLength(JSON.stringify(input), "utf8");
  } catch {
    return { ok: false, errors: ["document: not JSON-serializable"] };
  }
  if (byteLength > WIDGET_LIMITS.maxJsonBytes) errors.push(`document: exceeds ${WIDGET_LIMITS.maxJsonBytes} bytes`);
  if (input.schemaVersion !== 1) errors.push("schemaVersion: expected 1");
  const kind = input.kind;
  if (typeof kind !== "string" || !(WIDGET_KINDS as readonly string[]).includes(kind)) {
    errors.push(`kind: expected ${WIDGET_KINDS.join(" | ")}`);
  }
  const title = cleanString(input.title, WIDGET_LIMITS.maxTitleLength);
  if (!title || title.length < 2) errors.push(`title: required (2..${WIDGET_LIMITS.maxTitleLength} chars)`);
  let description: string | undefined;
  if (input.description !== undefined) {
    if (typeof input.description !== "string" || input.description.length > WIDGET_LIMITS.maxDescriptionLength) {
      errors.push(`description: max ${WIDGET_LIMITS.maxDescriptionLength} chars`);
    } else {
      description = input.description.trim() || undefined;
    }
  }
  const access = parseAccess(input.access, errors);
  const blocks = parseBlocks(input.blocks, errors, true);
  const actions = parseActions(input.actions, errors);

  let meta: WidgetDocument["meta"];
  if (input.meta !== undefined) {
    if (!isRecord(input.meta)) {
      errors.push("meta: must be an object");
    } else {
      const m = input.meta;
      const template =
        typeof m.template === "string" && ["timesheet", "finance", "approvals", "tasks", "report", "custom"].includes(m.template)
          ? m.template
          : undefined;
      const sourceTool = cleanString(m.sourceTool, 80) ?? undefined;
      const expiresAt = typeof m.expiresAt === "string" && Number.isFinite(Date.parse(m.expiresAt)) ? new Date(m.expiresAt).toISOString() : undefined;
      if (m.expiresAt !== undefined && !expiresAt) errors.push("meta.expiresAt: invalid ISO date");
      meta = { ...(template ? { template } : {}), ...(sourceTool ? { sourceTool } : {}), ...(expiresAt ? { expiresAt } : {}) };
    }
  }

  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    errors: [],
    document: {
      schemaVersion: 1,
      kind: kind as WidgetKind,
      title: title!,
      ...(description ? { description } : {}),
      access,
      blocks,
      ...(actions ? { actions } : {}),
      ...(meta ? { meta } : {}),
    },
  };
}

export function isValidTemplateId(value: unknown): value is WidgetTemplateId {
  return value === "timesheet" || value === "finance" || value === "approvals" || value === "tasks" || value === "report";
}

export function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Short Telegram-safe announcement text (HTML escaped, <= maxLength). */
export function formatWidgetAnnouncement(document: WidgetDocument, opts?: { maxLength?: number; updatedAt?: string }): string {
  const max = opts?.maxLength ?? 1024;
  const parts: string[] = [`<b>${escapeHtml(document.title)}</b>`];
  if (document.description) parts.push(escapeHtml(document.description));
  const metrics = document.blocks.find((b) => b.type === "metrics");
  if (metrics && metrics.type === "metrics") {
    const line = metrics.items
      .slice(0, 4)
      .map((m) => `${escapeHtml(m.label)}: <b>${escapeHtml(m.value)}</b>`)
      .join(" · ");
    if (line) parts.push(line);
  }
  if (opts?.updatedAt) parts.push(`<i>Обновлено: ${escapeHtml(opts.updatedAt)}</i>`);
  let text = parts.join("\n");
  if (text.length > max) text = text.slice(0, max - 1).trimEnd() + "…";
  return text;
}

export function buildWidgetRoute(widgetId: string, token?: string): string {
  if (!/^w_[a-z0-9]+$/.test(widgetId)) throw new Error("invalid widget id");
  const cleanToken = token?.replace(/[^A-Za-z0-9_-]/g, "") ?? "";
  const route = cleanToken ? `${widgetId}_${cleanToken}` : widgetId;
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(route)) throw new Error("widget route exceeds Telegram startapp limits");
  return route;
}

export function parseWidgetRoute(route: string): { widgetId: string; token?: string } | null {
  const m = /^(w_[a-z0-9]+)(?:_([A-Za-z0-9_-]+))?$/.exec(route.trim());
  if (!m) return null;
  return { widgetId: m[1]!, ...(m[2] ? { token: m[2] } : {}) };
}
