export type WidgetKind = "timesheet" | "finance" | "approvals" | "tasks" | "report" | "custom";
export type WidgetAccessMode = "owner" | "chat" | "users";
export type WidgetStatus = "active" | "revoked" | "expired";
export type WidgetTone = "default" | "success" | "warning" | "danger";
export type WidgetColumnType = "text" | "number" | "money" | "date" | "percent" | "badge" | "progress";
export type WidgetActionPermission = "owner" | "chat_admin" | "chat_member";

export interface WidgetMetric {
  label: string;
  value: string;
  hint?: string;
  tone?: WidgetTone;
}

export interface WidgetTableColumn {
  key: string;
  label: string;
  type?: WidgetColumnType;
}

export type WidgetTableCell = string | number | boolean | null;

export interface WidgetTabBlock {
  id?: string;
  label: string;
  blocks: Exclude<WidgetBlock, WidgetTabsBlock>[];
}

export interface WidgetHeadingBlock {
  type: "heading";
  text: string;
  level?: 2 | 3;
}

export interface WidgetTextBlock {
  type: "text";
  text: string;
}

export interface WidgetMetricsBlock {
  type: "metrics";
  items: WidgetMetric[];
}

export interface WidgetTableBlock {
  type: "table";
  id?: string;
  title?: string;
  columns: WidgetTableColumn[];
  rows: Array<Record<string, WidgetTableCell>>;
  filterBy?: string[];
  pageSize?: number;
}

export interface WidgetBarsBlock {
  type: "bars";
  title?: string;
  items: Array<{ label: string; value: number; max?: number; hint?: string }>;
}

export interface WidgetCalloutBlock {
  type: "callout";
  tone?: WidgetTone;
  title?: string;
  text: string;
}

export interface WidgetDividerBlock {
  type: "divider";
}

export interface WidgetCalendarEvent {
  date: string;
  title: string;
  subtitle?: string;
  hours?: number;
  status?: string;
  tone?: WidgetTone;
  /** Optional #RRGGBB accent for an employee/event. */
  color?: string;
}

export interface WidgetCalendarBlock {
  type: "calendar";
  id?: string;
  title?: string;
  /** YYYY-MM; defaults to month of first event. */
  month?: string;
  /** 1 = Monday first (default), 0 = Sunday first. */
  weekStartsOn?: 0 | 1;
  events: WidgetCalendarEvent[];
}

export interface WidgetTabsBlock {
  type: "tabs";
  tabs: WidgetTabBlock[];
}

export type WidgetBlock =
  | WidgetHeadingBlock
  | WidgetTextBlock
  | WidgetMetricsBlock
  | WidgetTableBlock
  | WidgetBarsBlock
  | WidgetCalloutBlock
  | WidgetDividerBlock
  | WidgetCalendarBlock
  | WidgetTabsBlock;

export interface WidgetAction {
  id: string;
  label: string;
  variant?: "default" | "secondary" | "destructive";
  permission: WidgetActionPermission;
  confirm?: string;
}

export interface WidgetAccessSpec {
  mode: WidgetAccessMode;
  chatId?: string;
  userIds?: string[];
  /** Chat widgets default to strict membership; token mode is explicit. */
  membership?: "strict" | "token";
}

export interface WidgetMeta {
  createdAt?: string;
  updatedAt?: string;
  expiresAt?: string;
  template?: string;
  sourceTool?: string;
}

export interface WidgetDocument {
  schemaVersion: 1;
  kind: WidgetKind;
  title: string;
  description?: string;
  access?: WidgetAccessSpec;
  blocks: WidgetBlock[];
  actions?: WidgetAction[];
  meta?: WidgetMeta;
}

export interface WidgetRecord {
  id: string;
  ownerUserId: string;
  workspaceId?: string;
  kind: WidgetKind;
  title: string;
  description?: string;
  document: WidgetDocument;
  access: WidgetAccessSpec;
  status: WidgetStatus;
  version: number;
  createdAt: string;
  updatedAt: string;
  expiresAt?: string;
}

export interface WidgetMessageRecord {
  id: string;
  widgetId: string;
  chatId: string;
  chatType: string;
  messageId?: number;
  buttonKind: "web_app" | "url" | "link_text";
  createdAt: string;
}

export interface WidgetEventRecord {
  id: string;
  widgetId: string;
  actorUserId?: string;
  event: string;
  payload?: Record<string, unknown>;
  createdAt: string;
}

export interface WidgetValidationResult {
  ok: boolean;
  errors: string[];
  document?: WidgetDocument;
}

export type WidgetTemplateId = "timesheet" | "finance" | "approvals" | "tasks" | "report";

export interface WidgetAccessCheckInput {
  widget: WidgetRecord;
  viewerUserId: string;
  isOwner?: boolean;
  launchTokenValid?: boolean;
  membership?: { isMember: boolean; isAdmin?: boolean } | null;
  actionPermission?: WidgetActionPermission;
  now?: Date;
}

export interface WidgetAccessResult {
  allow: boolean;
  reason: string;
  isOwner: boolean;
  isMember: boolean;
  isAdmin: boolean;
  canAct: boolean;
}
