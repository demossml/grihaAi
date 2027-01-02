import fs from "node:fs";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import Database from "better-sqlite3";
import { hasCapability, resolveEffectiveRoomRole, ROLE_CAPABILITIES, startOfDayInTimeZone, startOfMonthInTimeZone, type SecretUsageMode } from "@griha/secretary-core";
import { getConfigDir } from "@griha/config";
import type { CliApp, CliAppVersion, CliEnabledCliTool, CliInstallPlan, CliInstallPlanInput, CliManifest } from "@griha/cli-tools";
import type {
  AppApproval,
  AppSecretMetadata,
  AppSecretRecord,
  AssignmentEventRecord,
  AssignmentRecord,
  AttachmentRecord,
  AuditEvent,
  BackgroundJob,
  AuthSession,
  Channel,
  Conversation,
  ConnectorRecord,
  ConversationChannel,
  ConversationPermissionMode,
 ConversationMember,
 ConversationMemberRole,
  DialogueMode,
  FinanceExpenseRecord,
  FinanceInvoiceRecord,
  KnowledgeDocument,
  MemoryItem,
  MemoryKind,
  MediaProcessingStatus,
  Message,
  MessageAuthorType,
  NoteType,
  NotificationPreferences,
  NotificationRecord,
  OAuthStateRecord,
  ProviderConfig,
  ProviderConfigPublic,
  PushSubscriptionRecord,
  ResourceGrantRecord,
  ReminderRecord,
  EventRecord,
  SchedulePrefs,
  ReminderBefore,
  Room,
  RoomAccessContext,
  RoomInvite,
  RoomInviteCreated,
  RoomMember,
  RoomMemberRole,
  RoomMessage,
  RoomNotificationMode,
  RoomSummary,
  RoomTelegramBinding,
  RoomTelegramDelivery,
  RoomTelegramOutboundDelivery,
  RoomTelegramSyncMode,
  RoomUserState,
  Space,
  SpaceKind,
  SpaceMember,
  SpaceRole,
  ReminderSchedule,
  TaskRecord,
  TranscriptStatus,
  Turn,
  TurnEvent,
  TurnEventType,
  TurnStatus,
  TurnSteeringRecord,
  User,
  UserCapabilityOverride,
  VoiceAsset,
} from "@griha/secretary-core";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS tenants (
  id TEXT PRIMARY KEY,
  name TEXT,
  plan TEXT NOT NULL DEFAULT 'free',
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  telegram_id TEXT UNIQUE,
  display_name TEXT,
  role TEXT NOT NULL DEFAULT 'member',
  timezone TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS pair_codes (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  code_hash TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  device_id TEXT,
  scopes_json TEXT,
  device_name TEXT,
  platform TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS device_pair_codes (
  id TEXT PRIMARY KEY,
  tenant_id TEXT,
  user_id TEXT,
  device_id TEXT,
  code_hash TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  approved_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_device_pair_codes_user ON device_pair_codes(tenant_id, user_id, status, expires_at);
CREATE TABLE IF NOT EXISTS progress_cards (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  turn_id TEXT NOT NULL,
  plan_json TEXT NOT NULL DEFAULT '[]',
  markdown TEXT,
  updated_at TEXT NOT NULL,
  updated_by TEXT
);
CREATE INDEX IF NOT EXISTS idx_progress_cards_conv ON progress_cards(tenant_id, conversation_id, updated_at);
CREATE INDEX IF NOT EXISTS idx_progress_cards_turn ON progress_cards(tenant_id, turn_id);
CREATE TABLE IF NOT EXISTS chat_snapshots (
  id TEXT PRIMARY KEY,
  token TEXT NOT NULL UNIQUE,
  tenant_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  created_by TEXT NOT NULL,
  upto_message_id TEXT,
  message_ids_json TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_chat_snapshots_conv ON chat_snapshots(tenant_id, conversation_id, created_at DESC);
CREATE TABLE IF NOT EXISTS event_intents (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  conversation_id TEXT,
  trigger_keyword TEXT NOT NULL,
  action_text TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  ttl_hours INTEGER,
  expires_at TEXT,
  fired_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_event_intents_user ON event_intents(tenant_id, user_id, status);
CREATE TABLE IF NOT EXISTS standing_orders (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  scope TEXT NOT NULL,
  triggers_json TEXT NOT NULL DEFAULT '[]',
  approval_gates_json TEXT NOT NULL DEFAULT '[]',
  escalation_rules TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_standing_orders_user ON standing_orders(tenant_id, user_id, enabled);
CREATE TABLE IF NOT EXISTS invites (
 id TEXT PRIMARY KEY,
 tenant_id TEXT NOT NULL,
 created_by TEXT NOT NULL,
 code_hash TEXT NOT NULL UNIQUE,
 role TEXT NOT NULL DEFAULT 'member',
 space_id TEXT,
 room_ids_json TEXT,
 expires_at TEXT NOT NULL,
 used_at TEXT,
 used_by TEXT,
 revoked_at TEXT,
 created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_invites_tenant ON invites(tenant_id, created_at DESC);
CREATE TABLE IF NOT EXISTS user_capabilities (
  user_id TEXT NOT NULL,
  capability TEXT NOT NULL,
  effect TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, capability)
);
CREATE TABLE IF NOT EXISTS assignments (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  created_by TEXT NOT NULL,
  assignee_user_id TEXT NOT NULL,
  title TEXT NOT NULL,
  instructions TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  allowed_tools_json TEXT NOT NULL DEFAULT '[]',
  scope_json TEXT NOT NULL DEFAULT '{}',
  due_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_assignments_tenant ON assignments(tenant_id, assignee_user_id, status, created_at DESC);
CREATE TABLE IF NOT EXISTS assignment_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  assignment_id TEXT NOT NULL,
  actor_user_id TEXT NOT NULL,
  type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_assignment_events ON assignment_events(assignment_id, id);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL REFERENCES users(id),
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  expires_at TEXT NOT NULL,
  device_id TEXT,
  scopes_json TEXT,
  created_at TEXT NOT NULL,
  last_seen_at TEXT
);
CREATE TABLE IF NOT EXISTS client_devices (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  platform TEXT,
  public_key TEXT,
  scopes_json TEXT NOT NULL DEFAULT '["read"]',
  push_token TEXT,
  created_at TEXT NOT NULL,
  last_seen_at TEXT,
  revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_client_devices_user ON client_devices(tenant_id, user_id, created_at DESC);
CREATE TABLE IF NOT EXISTS host_workspaces (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  path TEXT NOT NULL,
  repo_url TEXT,
  base_sha TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_host_workspaces_user ON host_workspaces(tenant_id, user_id, created_at DESC);
CREATE TABLE IF NOT EXISTS host_operations (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  workspace_id TEXT,
  kind TEXT NOT NULL,
  command_json TEXT NOT NULL,
  cwd TEXT,
  risk_level TEXT NOT NULL,
  approval_id TEXT,
  status TEXT NOT NULL,
  exit_code INTEGER,
  output_path TEXT,
  error_message TEXT,
  created_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_host_operations_user ON host_operations(tenant_id, user_id, created_at DESC);
CREATE TABLE IF NOT EXISTS cli_install_plans (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  source_url TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'prepared',
  plan_hash TEXT NOT NULL,
  manifest_hash TEXT,
  plan_json TEXT NOT NULL,
  error TEXT,
  approval_id TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT,
  completed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_cli_install_plans_user ON cli_install_plans(tenant_id, user_id, created_at DESC);
CREATE TABLE IF NOT EXISTS cli_apps (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  host_id TEXT NOT NULL,
  slug TEXT NOT NULL,
  display_name TEXT NOT NULL,
  description TEXT,
  source_kind TEXT NOT NULL,
  source_url TEXT NOT NULL,
  repo_owner TEXT,
  repo_name TEXT,
  active_version_id TEXT,
  enabled INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'awaiting_manifest',
  config_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(tenant_id, user_id, slug)
);
CREATE INDEX IF NOT EXISTS idx_cli_apps_user ON cli_apps(tenant_id, user_id, updated_at DESC);
CREATE TABLE IF NOT EXISTS cli_app_versions (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL,
  version TEXT NOT NULL,
  resolved_ref TEXT,
  resolved_commit TEXT,
  install_dir TEXT NOT NULL,
  binary_relpath TEXT,
  binary_sha256 TEXT,
  manifest_json TEXT,
  manifest_hash TEXT,
  status TEXT NOT NULL DEFAULT 'staged',
  installed_at TEXT NOT NULL,
  removed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_cli_app_versions_app ON cli_app_versions(app_id, installed_at DESC);
CREATE TABLE IF NOT EXISTS self_change_proposals (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  title TEXT NOT NULL,
  goal TEXT NOT NULL,
  evolution_investigation_id TEXT,
  base_sha TEXT NOT NULL,
  branch TEXT NOT NULL,
  worktree_path TEXT,
  diff_hash TEXT NOT NULL,
  diff_path TEXT NOT NULL,
  commands_json TEXT NOT NULL DEFAULT '[]',
  tests_json TEXT NOT NULL DEFAULT '[]',
  package_changes_json TEXT,
  risk_level TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'proposed',
  approval_id TEXT,
  applied_commit_sha TEXT,
  rollback_sha TEXT,
  created_at TEXT NOT NULL,
  applied_at TEXT,
  completed_at TEXT
);
CREATE TABLE IF NOT EXISTS workflow_runs (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  conversation_id TEXT,
  turn_id TEXT,
  name TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'queued',
  input_json TEXT NOT NULL DEFAULT '{}',
  state_json TEXT NOT NULL DEFAULT '{}',
  output_json TEXT,
  current_step TEXT,
  error_message TEXT,
  wait_until TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  completed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_workflow_runs_user ON workflow_runs(tenant_id, user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_workflow_runs_status ON workflow_runs(status, updated_at);
CREATE TABLE IF NOT EXISTS workflow_steps (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  name TEXT NOT NULL,
  tool TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'running',
  input_json TEXT NOT NULL DEFAULT '{}',
  output_json TEXT,
  error_message TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_workflow_steps_run ON workflow_steps(run_id, started_at);
CREATE TABLE IF NOT EXISTS workflow_signals (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  name TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}',
  consumed_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_workflow_signals_run ON workflow_signals(run_id, created_at);
CREATE TABLE IF NOT EXISTS workflow_schedules (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  conversation_id TEXT,
  name TEXT NOT NULL,
  input_json TEXT NOT NULL DEFAULT '{}',
  interval_ms INTEGER NOT NULL,
  next_run_at TEXT NOT NULL,
  last_run_at TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_workflow_schedules_due ON workflow_schedules(enabled, next_run_at);
CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  channel TEXT NOT NULL,
  chat_id TEXT,
  title TEXT,
  visibility TEXT NOT NULL DEFAULT 'private',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS conversation_members (
  conversation_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'editor',
  created_at TEXT NOT NULL,
  PRIMARY KEY (conversation_id, user_id)
);
CREATE TABLE IF NOT EXISTS spaces (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'other',
  icon TEXT,
  created_by TEXT NOT NULL,
  settings_json TEXT NOT NULL DEFAULT '{}',
  admin_sees_all INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  archived_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_spaces_tenant ON spaces(tenant_id, archived_at, updated_at DESC);
CREATE TABLE IF NOT EXISTS space_members (
  space_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'member',
  added_by TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (space_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_space_members_user ON space_members(tenant_id, user_id);
CREATE INDEX IF NOT EXISTS idx_space_members_space ON space_members(space_id, role);
CREATE TABLE IF NOT EXISTS room_user_state (
  room_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  notification_mode TEXT NOT NULL DEFAULT 'all',
  last_read_seq INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (room_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_room_user_state_user ON room_user_state(tenant_id, user_id);
CREATE TABLE IF NOT EXISTS room_agent_profiles (
  room_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  instructions TEXT NOT NULL DEFAULT '',
  examples_json TEXT NOT NULL DEFAULT '[]',
  updated_by TEXT,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_room_agent_profiles_tenant ON room_agent_profiles(tenant_id);
CREATE TABLE IF NOT EXISTS room_invites (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  room_id TEXT NOT NULL,
  role TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_by TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  max_uses INTEGER NOT NULL DEFAULT 1,
  used_count INTEGER NOT NULL DEFAULT 0,
  revoked_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_room_invites_room ON room_invites(room_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_room_invites_tenant ON room_invites(tenant_id, created_at DESC);
CREATE TABLE IF NOT EXISTS room_telegram_bindings (
  room_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'inbound',
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_room_telegram_bindings_chat ON room_telegram_bindings(tenant_id, chat_id);
CREATE TABLE IF NOT EXISTS room_telegram_deliveries (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  room_id TEXT NOT NULL,
  direction TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  message_id TEXT,
  telegram_message_id TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  next_attempt_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  delivered_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_room_tg_outbound_message
  ON room_telegram_deliveries(room_id, direction, message_id) WHERE message_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_room_tg_inbound_telegram
  ON room_telegram_deliveries(room_id, direction, chat_id, telegram_message_id) WHERE telegram_message_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS message_mentions (
  message_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (message_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_message_mentions_user ON message_mentions(conversation_id, user_id);
CREATE INDEX IF NOT EXISTS idx_conv_members_user ON conversation_members(tenant_id, user_id);
CREATE INDEX IF NOT EXISTS idx_conv_user ON conversations(tenant_id, user_id, updated_at DESC);
CREATE TABLE IF NOT EXISTS messages (
id TEXT PRIMARY KEY,
conversation_id TEXT NOT NULL,
turn_id TEXT,
role TEXT NOT NULL,
author_id TEXT,
content TEXT NOT NULL,
attachments_json TEXT,
ui_json TEXT,
created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_msg_conv ON messages(conversation_id, created_at);
CREATE TABLE IF NOT EXISTS conversation_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  type TEXT NOT NULL,
  message_id TEXT,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(conversation_id, seq)
);
CREATE INDEX IF NOT EXISTS idx_conv_events ON conversation_events(conversation_id, seq);
CREATE TABLE IF NOT EXISTS turns (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  channel TEXT NOT NULL,
  session_id TEXT,
  status TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  model_config_id TEXT,
  error TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  lease_until TEXT,
  worker_id TEXT,
  next_attempt_at TEXT,
  created_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT,
  UNIQUE(conversation_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS idx_turn_status ON turns(status, next_attempt_at, created_at);
CREATE TABLE IF NOT EXISTS turn_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  turn_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(turn_id, seq)
);
CREATE INDEX IF NOT EXISTS idx_turn_events ON turn_events(turn_id, seq);
CREATE TABLE IF NOT EXISTS turn_steering (
  id TEXT PRIMARY KEY,
  turn_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  text TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL,
  consumed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_turn_steering_turn ON turn_steering(turn_id, status, created_at);
CREATE TABLE IF NOT EXISTS dialogue_state (
  conversation_id TEXT PRIMARY KEY,
  summary TEXT NOT NULL DEFAULT '',
  summary_tokens INTEGER NOT NULL DEFAULT 0,
  last_summarized_message_id TEXT,
  decision_plan_json TEXT,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS conversation_tool_packs (
  conversation_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  packs_json TEXT NOT NULL DEFAULT '[]',
  tools_json TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS turn_prompt_contexts (
  turn_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  content TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_turn_prompt_contexts_conversation ON turn_prompt_contexts(conversation_id, created_at);
CREATE TABLE IF NOT EXISTS turn_pending_tools (
  turn_id TEXT PRIMARY KEY,
  messages_json TEXT NOT NULL,
  remaining_json TEXT NOT NULL,
  approval_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS provider_configs (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  label TEXT,
  base_url TEXT,
  models_json TEXT NOT NULL,
  api_key_encrypted TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  limits_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS provider_usage (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  provider_config_id TEXT,
  model TEXT,
  turn_id TEXT,
  input_tokens INTEGER,
  output_tokens INTEGER,
  cost_usd REAL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS pending_proposals (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  room_id TEXT,
  kind TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  resolved_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_pending_proposals_lookup
  ON pending_proposals(tenant_id, user_id, conversation_id, status, expires_at);
CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  title TEXT NOT NULL,
  details TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  priority TEXT,
  due_at TEXT,
  timezone TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'chat',
  conversation_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  completed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_tasks_user ON tasks(tenant_id, user_id, status, updated_at DESC);
CREATE TABLE IF NOT EXISTS reminders (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  task_id TEXT,
  text TEXT NOT NULL,
  schedule_json TEXT NOT NULL,
  timezone TEXT NOT NULL,
  channel TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  next_run_at TEXT,
  last_run_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_reminders_due ON reminders(status, next_run_at);
CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  room_id TEXT,
  conversation_id TEXT,
  title TEXT NOT NULL,
  details TEXT,
  starts_at TEXT NOT NULL,
  ends_at TEXT NOT NULL,
  all_day INTEGER NOT NULL DEFAULT 0,
  timezone TEXT NOT NULL,
  location TEXT,
  status TEXT NOT NULL DEFAULT 'scheduled',
  source TEXT NOT NULL DEFAULT 'chat',
  idempotency_key TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_range ON events(tenant_id, starts_at, ends_at);
CREATE INDEX IF NOT EXISTS idx_events_room ON events(tenant_id, room_id, starts_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_events_idem ON events(tenant_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  channels_json TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT,
  delivered_at TEXT,
  error TEXT,
  idempotency_key TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(tenant_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS idx_notifications_due ON notifications(status, next_attempt_at);
CREATE TABLE IF NOT EXISTS push_subscriptions (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  endpoint TEXT NOT NULL,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  user_agent TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(user_id, endpoint)
);
CREATE TABLE IF NOT EXISTS connectors (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'connected',
  scopes_json TEXT NOT NULL,
  access_token_encrypted TEXT,
  refresh_token_encrypted TEXT,
  token_expires_at TEXT,
  account_label TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(user_id, provider)
);
CREATE TABLE IF NOT EXISTS oauth_states (
  state TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  scopes_json TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS finance_expenses (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  conversation_id TEXT,
  scope TEXT NOT NULL DEFAULT 'personal',
  date TEXT NOT NULL,
  vendor TEXT NOT NULL,
  amount_minor INTEGER NOT NULL,
  currency TEXT NOT NULL,
  category TEXT,
  payment_method TEXT,
  source TEXT NOT NULL DEFAULT 'chat',
  source_key TEXT,
  confidence REAL NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_finance_expenses_user ON finance_expenses(tenant_id, user_id, date);
CREATE TABLE IF NOT EXISTS finance_invoices (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  conversation_id TEXT,
  scope TEXT NOT NULL DEFAULT 'personal',
  number TEXT NOT NULL,
  vendor TEXT,
  amount_minor INTEGER NOT NULL,
  currency TEXT NOT NULL,
  due_date TEXT,
  status TEXT NOT NULL DEFAULT 'draft',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_finance_invoices_user ON finance_invoices(tenant_id, user_id, status);
CREATE TABLE IF NOT EXISTS memory_items (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  text TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  confidence REAL NOT NULL DEFAULT 1,
  importance REAL NOT NULL DEFAULT 0.5,
  source_channel TEXT,
  source_conversation_id TEXT,
  source_message_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_memory_user ON memory_items(tenant_id, user_id, status, updated_at DESC);
CREATE TABLE IF NOT EXISTS memory_item_revisions (
  id TEXT PRIMARY KEY,
  memory_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  kind TEXT NOT NULL,
  text TEXT NOT NULL,
  status TEXT NOT NULL,
  confidence REAL NOT NULL,
  importance REAL NOT NULL,
  memory_key TEXT,
  trust TEXT,
  source_channel TEXT,
  source_conversation_id TEXT,
  source_message_id TEXT,
  created_at TEXT NOT NULL,
  created_by TEXT
);
CREATE INDEX IF NOT EXISTS idx_memory_revisions_memory ON memory_item_revisions(memory_id, version);
CREATE TABLE IF NOT EXISTS memory_dream_runs (
  id TEXT PRIMARY KEY,
  tenant_id TEXT,
  user_id TEXT,
  status TEXT,
  plan_json TEXT,
  applied_json TEXT,
  error TEXT,
  created_at TEXT,
  finished_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_memory_dream_runs_user ON memory_dream_runs(tenant_id, user_id, created_at DESC);
CREATE TABLE IF NOT EXISTS knowledge_documents (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT,
  tags_json TEXT NOT NULL DEFAULT '[]',
  content TEXT NOT NULL,
  source TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(tenant_id, user_id, name)
);
CREATE INDEX IF NOT EXISTS idx_knowledge_user ON knowledge_documents(tenant_id, user_id, updated_at DESC);
CREATE TABLE IF NOT EXISTS attachments (
 id TEXT PRIMARY KEY,
 tenant_id TEXT NOT NULL,
 user_id TEXT NOT NULL,
 name TEXT NOT NULL,
 mime TEXT NOT NULL,
 kind TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  width INTEGER,
  height INTEGER,
  page_count INTEGER,
  path TEXT NOT NULL,
 text_content TEXT,
 created_at TEXT NOT NULL,
 expires_at TEXT,
 note_type TEXT,
 duration_ms INTEGER,
 waveform_json TEXT,
 processing_status TEXT NOT NULL DEFAULT 'ready',
 processing_error TEXT,
 transcript_status TEXT NOT NULL DEFAULT 'none',
 transcript TEXT,
 original_mime TEXT
);
CREATE INDEX IF NOT EXISTS idx_attachments_user ON attachments(tenant_id, user_id, created_at DESC);
CREATE TABLE IF NOT EXISTS voice_assets (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  conversation_id TEXT,
  turn_id TEXT,
  kind TEXT NOT NULL,
  mime TEXT NOT NULL,
  path TEXT NOT NULL,
  duration_ms INTEGER,
  size_bytes INTEGER,
  expires_at TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS audit_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id TEXT,
  user_id TEXT,
  action TEXT NOT NULL,
  target_type TEXT,
  target_id TEXT,
  meta_json TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_tenant_id ON audit_events(tenant_id, id DESC);
CREATE TABLE IF NOT EXISTS turn_feedback (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  turn_id TEXT NOT NULL,
  rating INTEGER NOT NULL CHECK (rating IN (-1, 0, 1)),
  note TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (tenant_id, user_id, turn_id)
);
CREATE INDEX IF NOT EXISTS idx_turn_feedback_turn ON turn_feedback(turn_id);
CREATE TABLE IF NOT EXISTS skill_import_plans (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  source TEXT NOT NULL,
  repo TEXT NOT NULL,
  ref TEXT,
  commit_sha TEXT NOT NULL,
  path TEXT NOT NULL,
  name TEXT NOT NULL,
  manifest_hash TEXT NOT NULL,
  plan_hash TEXT NOT NULL,
  plan_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'prepared',
  created_at TEXT NOT NULL,
  expires_at TEXT,
  completed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_skill_import_plans_user ON skill_import_plans(tenant_id, user_id, status);
CREATE TABLE IF NOT EXISTS skill_registry (
  name TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  repo TEXT,
  commit_sha TEXT,
  path TEXT,
  trust_tier TEXT NOT NULL,
  manifest_hash TEXT NOT NULL,
  license TEXT,
  required_capabilities_json TEXT,
  allowed_tools_json TEXT,
  scripts_json TEXT,
  installed_by TEXT,
  installed_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS user_settings (
  user_id TEXT PRIMARY KEY,
  permission_mode TEXT NOT NULL DEFAULT 'default',
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS space_skill_settings (
  space_id TEXT NOT NULL,
  skill_name TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  updated_by TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (space_id, skill_name)
);
CREATE INDEX IF NOT EXISTS idx_space_skill_settings_space ON space_skill_settings(space_id);
CREATE TABLE IF NOT EXISTS room_skill_settings (
  room_id TEXT NOT NULL,
  skill_name TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  updated_by TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (room_id, skill_name)
);
CREATE INDEX IF NOT EXISTS idx_room_skill_settings_room ON room_skill_settings(room_id);
CREATE TABLE IF NOT EXISTS user_skill_settings (
  user_id TEXT NOT NULL,
  skill_name TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, skill_name)
);
CREATE TABLE IF NOT EXISTS app_secrets (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  ciphertext TEXT NOT NULL,
  host TEXT,
  hint TEXT,
  usage_mode TEXT NOT NULL DEFAULT 'reusable',
  used_at TEXT,
  revoked_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(tenant_id, user_id, name)
);
CREATE INDEX IF NOT EXISTS idx_app_secrets_user ON app_secrets(tenant_id, user_id, updated_at DESC);
CREATE TABLE IF NOT EXISTS app_approvals (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  conversation_id TEXT,
  turn_id TEXT,
  tool_call_id TEXT,
  tool_name TEXT NOT NULL,
  action_hash TEXT NOT NULL,
  args_redacted_json TEXT,
  risk TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  reason TEXT,
  expires_at TEXT,
  created_at TEXT NOT NULL,
  decided_at TEXT,
  decided_by TEXT,
  session_id TEXT,
  action_class TEXT,
  target TEXT,
  args_json TEXT,
  scope TEXT NOT NULL DEFAULT 'ONCE',
  authorized_approver_ids TEXT,
  allow_self_approve INTEGER NOT NULL DEFAULT 1,
  chat_id TEXT,
  message_id TEXT,
  payload_json TEXT,
  resume_state_json TEXT,
  consumed_at TEXT
);

CREATE TABLE IF NOT EXISTS approval_policies (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT 'global',
  chat_id TEXT,
  financial_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_approval_policies_tenant_user ON approval_policies(tenant_id, user_id);
CREATE INDEX IF NOT EXISTS idx_app_approvals_user ON app_approvals(tenant_id, user_id, status, created_at DESC);
CREATE TABLE IF NOT EXISTS resource_grants (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  resource_type TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  permission TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT,
  UNIQUE(tenant_id, resource_type, resource_id, subject_id)
);
CREATE INDEX IF NOT EXISTS idx_resource_grants_subject ON resource_grants(tenant_id, subject_id, resource_type);
CREATE INDEX IF NOT EXISTS idx_resource_grants_resource ON resource_grants(tenant_id, resource_type, resource_id);

CREATE TABLE IF NOT EXISTS provider_cooldowns (
  provider_config_id TEXT PRIMARY KEY,
  until TEXT NOT NULL,
  reason TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS provider_rpm_hits (
  provider_config_id TEXT NOT NULL,
  hit_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_provider_rpm_hits_config_time ON provider_rpm_hits(provider_config_id, hit_at);
CREATE TABLE IF NOT EXISTS tts_usage (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  chars INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tts_usage_user ON tts_usage(tenant_id, user_id, created_at);

CREATE TABLE IF NOT EXISTS budget_reservations (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  conversation_id TEXT,
  scope TEXT NOT NULL,
  tokens INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_budget_reservations_scope ON budget_reservations(scope, tenant_id, user_id, conversation_id, expires_at);
CREATE TABLE IF NOT EXISTS tool_effects (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id TEXT NOT NULL,
  turn_id TEXT NOT NULL,
  tool_call_id TEXT NOT NULL,
  tool_name TEXT NOT NULL,
  result_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(turn_id, tool_call_id)
);
CREATE INDEX IF NOT EXISTS idx_tool_effects_turn ON tool_effects(turn_id);
CREATE TABLE IF NOT EXISTS background_jobs (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  input_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  result_json TEXT,
  error TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  available_at TEXT NOT NULL,
  lease_until TEXT,
  worker_id TEXT,
  parent_job_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  finished_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_background_jobs_claim ON background_jobs(status, available_at);
CREATE INDEX IF NOT EXISTS idx_background_jobs_user ON background_jobs(tenant_id, user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_turn_events_created ON turn_events(created_at);
CREATE INDEX IF NOT EXISTS idx_audit_events_created ON audit_events(created_at);
CREATE INDEX IF NOT EXISTS idx_provider_usage_created ON provider_usage(created_at);
`;

const DEFAULT_TENANT_ID = "default";
const DEFAULT_TIMEZONE = "Europe/Moscow";

export interface SkillImportPlanRecord {
  id: string;
  tenantId: string;
  userId: string;
  source: string;
  repo: string;
  ref?: string;
  commitSha: string;
  path: string;
  name: string;
  manifestHash: string;
  planHash: string;
  planJson: Record<string, unknown>;
  status: "prepared" | "applied" | "failed" | "expired";
  createdAt: string;
  expiresAt?: string;
  completedAt?: string;
}

export interface SkillRegistryRecord {
  name: string;
  source: string;
  repo?: string;
  commitSha?: string;
  path?: string;
  trustTier: string;
  manifestHash: string;
  license?: string;
  requiredCapabilitiesJson?: string;
  allowedToolsJson?: string;
  scriptsJson?: string;
  installedBy?: string;
  installedAt: string;
  updatedAt: string;
}

export interface TurnFeedbackRecord {
  id: number;
  tenantId: string;
  userId: string;
  turnId: string;
  rating: -1 | 0 | 1;
  note?: string;
  createdAt: string;
}

export interface TurnFeedbackCandidateRecord extends TurnFeedbackRecord {
  conversationId?: string;
  traceId?: string;
  turnStatus?: string;
  turnMode?: string;
  userMessage?: string;
  assistantMessage?: string;
}

export interface RoomAgentExample {
  when: string;
  answer: string;
}

export interface RoomAgentProfile {
  roomId: string;
  tenantId: string;
  instructions: string;
  examples: RoomAgentExample[];
  updatedBy?: string;
  updatedAt: string;
  personaName?: string;
  personaAvatar?: string;
  personaColor?: string;
  personaIcon?: string;
  personaPublic?: boolean;
}

function parseRoomAgentExamples(raw: unknown): RoomAgentExample[] {
  const parsed = typeof raw === "string" ? parseJson<unknown>(raw, []) : raw;
  if (!Array.isArray(parsed)) return [];
  const examples: RoomAgentExample[] = [];
  for (const item of parsed) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    const when = typeof record.when === "string" ? record.when.trim().slice(0, 500) : "";
    const answer = typeof record.answer === "string" ? record.answer.trim().slice(0, 1000) : "";
    if (when && answer) examples.push({ when, answer });
    if (examples.length >= 5) break;
  }
  return examples;
}

export interface VoiceSettingsRecord {
  voice?: string;
  speed?: number;
}

export interface ObservabilitySummary {
  turns: { total: number; completed: number; failed: number; cancelled: number };
  usage: { calls: number; inputTokens: number; outputTokens: number; totalTokens: number; cacheHitTokens: number; uncachedInputTokens: number; cacheHitRate: number; costUsd: number; avgLatencyMs: number | null; p95LatencyMs: number | null; avgTtftMs: number | null };
  tools: { events: number; errors: number };
  feedback: { count: number; positive: number; negative: number; mean: number | null };
}

function hash(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function shortId(prefix: string): string {
  return `${prefix}_${randomBytes(8).toString("hex")}`;
}

function nowIso(now: () => Date): string {
  return now().toISOString();
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
    .join(",")}}`;
}

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function buildFtsQuery(input: string): string | null {
  const tokens = input
    .trim()
    .split(/[^\p{L}\p{N}_]+/u)
    .map((token) => token.trim())
    .filter((token) => token.length >= 2)
    .slice(0, 8);
  if (tokens.length === 0) return null;
  return tokens.map((token) => `"${token.replace(/"/g, '""')}"`).join(" OR ");
}

function rowToJob(row: Record<string, unknown>): BackgroundJob {
  const kind = row.kind === "reminder_dispatch" || row.kind === "digest" || row.kind === "subagent" ? row.kind : "noop";
  const status = row.status === "running" || row.status === "completed" || row.status === "failed" || row.status === "cancelled" ? row.status : "queued";
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    userId: String(row.user_id),
    kind,
    input: parseJson<Record<string, unknown>>(row.input_json as string, {}),
    status,
    ...(row.result_json ? { result: parseJson<unknown>(row.result_json as string, null) } : {}),
    ...(row.error ? { error: String(row.error) } : {}),
    attempts: Number(row.attempts ?? 0),
    availableAt: String(row.available_at),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    ...(row.finished_at ? { finishedAt: String(row.finished_at) } : {}),
    ...(row.parent_job_id ? { parentJobId: String(row.parent_job_id) } : {}),
    ...(row.lease_until ? { leaseUntil: String(row.lease_until) } : {}),
  };
}

function rowToApproval(row: Record<string, unknown>): AppApproval {
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    userId: String(row.user_id),
    ...(row.conversation_id ? { conversationId: String(row.conversation_id) } : {}),
    ...(row.turn_id ? { turnId: String(row.turn_id) } : {}),
    ...(row.tool_call_id ? { toolCallId: String(row.tool_call_id) } : {}),
    toolName: String(row.tool_name),
    actionHash: String(row.action_hash),
    ...(row.args_redacted_json ? { argsRedacted: parseJson<Record<string, unknown>>(row.args_redacted_json as string, {}) } : {}),
    risk: row.risk === "medium" || row.risk === "high" ? row.risk : "low",
    status: row.status === "approved" || row.status === "rejected" || row.status === "expired" || row.status === "cancelled" || row.status === "consumed" ? row.status : "pending",
    ...(row.reason ? { reason: String(row.reason) } : {}),
    ...(row.expires_at ? { expiresAt: String(row.expires_at) } : {}),
    createdAt: String(row.created_at),
    ...(row.decided_at ? { decidedAt: String(row.decided_at) } : {}),
    ...(row.decided_by ? { decidedBy: String(row.decided_by) } : {}),
    ...(row.scope === "once" || row.scope === "conversation" || row.scope === "automation" ? { scope: row.scope } : {}),
    ...(row.scope_id ? { scopeId: String(row.scope_id) } : {}),
  };
}

function rowToUser(row: Record<string, unknown>): User {
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    ...(row.telegram_id ? { telegramId: String(row.telegram_id) } : {}),
    ...(row.display_name ? { displayName: String(row.display_name) } : {}),
    role: row.role as User["role"],
    ...(row.timezone ? { timezone: String(row.timezone) } : {}),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function rowToSpace(row: Record<string, unknown>): Space {
  const settings = parseJson<Record<string, unknown>>(row.settings_json as string, {});
  const kind = row.kind === "business" || row.kind === "family" || row.kind === "personal" ? row.kind : "other";
  const adminSeesAll = row.admin_sees_all !== undefined && row.admin_sees_all !== null
    ? Number(row.admin_sees_all) !== 0
    : settings.adminSeesAll === true;
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    name: String(row.name),
    kind: kind as Space["kind"],
    ...(row.icon ? { icon: String(row.icon) } : {}),
    createdBy: String(row.created_by),
    settings: { adminSeesAll },
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    ...(row.archived_at ? { archivedAt: String(row.archived_at) } : {}),
  };
}

function rowToRoom(row: Record<string, unknown>): Room {
  const aiMode = row.ai_mode === "always" || row.ai_mode === "mention_only" || row.ai_mode === "silent" ? row.ai_mode : "mention_only";
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    spaceId: String(row.space_id ?? ""),
    type: row.room_type === "direct" ? "direct" : "group",
    visibility: row.room_visibility === "space" ? "space" : "members",
    title: String(row.title ?? "Комната"),
    ...(row.room_icon ? { icon: String(row.room_icon) } : {}),
    ...(row.room_description ? { description: String(row.room_description) } : {}),
    postingMode: row.posting_mode === "owners_only" ? "owners_only" : "all_members",
    aiMode: aiMode === "silent" ? "off" : aiMode,
    createdBy: String(row.created_by ?? row.user_id ?? ""),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    ...(row.archived_at ? { archivedAt: String(row.archived_at) } : {}),
  };
}

function rowToSpaceMember(row: Record<string, unknown>): SpaceMember {
  return {
    spaceId: String(row.space_id),
    tenantId: String(row.tenant_id),
    userId: String(row.user_id),
    role: (row.role === "space_owner" || row.role === "space_admin" || row.role === "viewer" || row.role === "guest" ? row.role : "member") as SpaceRole,
    ...(row.added_by ? { addedBy: String(row.added_by) } : {}),
    ...(row.display_name ? { displayName: String(row.display_name) } : {}),
    ...(row.telegram_id ? { telegramId: String(row.telegram_id) } : {}),
    createdAt: String(row.created_at),
  };
}

function rowToRoomMember(row: Record<string, unknown>): RoomMember {
  return {
    roomId: String(row.conversation_id),
    tenantId: String(row.tenant_id),
    userId: String(row.user_id),
    role: (row.role === "owner" || row.role === "viewer" ? row.role : "editor") as RoomMemberRole,
    ...(row.added_by ? { addedBy: String(row.added_by) } : {}),
    ...(row.display_name ? { displayName: String(row.display_name) } : {}),
    ...(row.telegram_id ? { telegramId: String(row.telegram_id) } : {}),
    createdAt: String(row.created_at),
  };
}

function rowToRoomUserState(row: Record<string, unknown>): RoomUserState {
  return {
    roomId: String(row.room_id),
    tenantId: String(row.tenant_id),
    userId: String(row.user_id),
    notificationMode: (row.notification_mode === "mentions" || row.notification_mode === "muted" ? row.notification_mode : "all") as RoomNotificationMode,
    notificationModeExplicit: Number(row.notification_mode_explicit ?? 0) === 1,
    lastReadSeq: Number(row.last_read_seq ?? 0),
    ...(row.last_read_at ? { lastReadAt: String(row.last_read_at) } : {}),
    updatedAt: String(row.updated_at),
  };
}

function rowToRoomTelegramBinding(row: Record<string, unknown>): RoomTelegramBinding {
  const mode = row.mode === "outbound" || row.mode === "both" ? row.mode : "inbound";
  return {
    roomId: String(row.room_id),
    tenantId: String(row.tenant_id),
    chatId: String(row.chat_id),
    mode: mode as RoomTelegramSyncMode,
    createdBy: String(row.created_by),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function rowToRoomTelegramDelivery(row: Record<string, unknown>): RoomTelegramDelivery {
  const direction = row.direction === "inbound" ? "inbound" : "outbound";
  const status = row.status === "sending" || row.status === "delivered" || row.status === "failed" ? row.status : "pending";
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    roomId: String(row.room_id),
    direction,
    chatId: String(row.chat_id),
    ...(row.message_id ? { messageId: String(row.message_id) } : {}),
    ...(row.telegram_message_id ? { telegramMessageId: String(row.telegram_message_id) } : {}),
    status,
    attempts: Number(row.attempts ?? 0),
    ...(row.error ? { error: String(row.error) } : {}),
    ...(row.next_attempt_at ? { nextAttemptAt: String(row.next_attempt_at) } : {}),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    ...(row.delivered_at ? { deliveredAt: String(row.delivered_at) } : {}),
  };
}

function rowToRoomInvite(row: Record<string, unknown>): RoomInvite {
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    spaceId: String(row.space_id),
    roomId: String(row.room_id),
    role: row.role === "viewer" ? "viewer" : "editor",
    createdBy: String(row.created_by),
    expiresAt: String(row.expires_at),
    maxUses: Number(row.max_uses ?? 1),
    usedCount: Number(row.used_count ?? 0),
    ...(row.revoked_at ? { revokedAt: String(row.revoked_at) } : {}),
    createdAt: String(row.created_at),
  };
}

function rowToConversation(row: Record<string, unknown>): Conversation {
  const kind = row.kind === "group" ? "group" : "personal";
  const aiMode = row.ai_mode === "always" || row.ai_mode === "mention_only" || row.ai_mode === "silent"
    ? row.ai_mode
    : kind === "group" ? "mention_only" : "always";
  let permissionMode: ConversationPermissionMode | undefined;
  try {
    const settings = parseJson<Record<string, unknown>>(String(row.settings_json ?? "{}"), {});
    const rawMode = settings.permissionMode;
    if (rawMode === "read-only" || rawMode === "ask" || rawMode === "auto-review" || rawMode === "full") permissionMode = rawMode;
  } catch {
    permissionMode = undefined;
  }
  let queueMode: "normal" | "collect" | "followup" | undefined;
  try {
    const settings = parseJson<Record<string, unknown>>(String(row.settings_json ?? "{}"), {});
    const raw = settings.queueMode;
    if (raw === "normal" || raw === "collect" || raw === "followup") queueMode = raw;
  } catch {
    queueMode = undefined;
  }
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    userId: String(row.user_id),
    channel: row.channel as ConversationChannel,
    ...(row.chat_id ? { chatId: String(row.chat_id) } : {}),
    ...(row.title ? { title: String(row.title) } : {}),
    ...(row.visibility === "shared" ? { visibility: "shared" as const } : {}),
    kind,
    ...(row.room_key ? { roomKey: String(row.room_key) } : {}),
    ...(row.room_icon ? { roomIcon: String(row.room_icon) } : {}),
    ...(row.room_description ? { roomDescription: String(row.room_description) } : {}),
    ...(Number(row.announcements_only ?? 0) !== 0 ? { announcementsOnly: true } : {}),
    aiMode,
    passiveContext: Number(row.passive_context ?? 1) !== 0,
    proactiveReminders: Number(row.proactive_reminders ?? 1) !== 0,
    tokenBudgetDaily: Number(row.token_budget_daily ?? 0),
    ...(row.created_by ? { createdBy: String(row.created_by) } : {}),
    ...(Number(row.pinned ?? 0) !== 0 ? { pinned: true } : {}),
    ...(Number(row.archived ?? 0) !== 0 ? { archived: true } : {}),
    ...(row.space_id ? { spaceId: String(row.space_id) } : {}),
    roomType: row.room_type === "direct" ? "direct" : "group",
    roomVisibility: row.room_visibility === "space" ? "space" : "members",
    postingMode: row.posting_mode === "owners_only" ? "owners_only" : "all_members",
    ...(row.archived_at ? { archivedAt: String(row.archived_at) } : {}),
    ...(row.direct_key ? { directKey: String(row.direct_key) } : {}),
    ...(row.updated_by ? { updatedBy: String(row.updated_by) } : {}),
    ...(permissionMode ? { permissionMode } : {}),
    ...(queueMode ? { queueMode } : {}),
    ...(row.forked_from ? { forkedFrom: String(row.forked_from) } : {}),
    ...(row.forked_from_message ? { forkedFromMessage: String(row.forked_from_message) } : {}),
    ...(Number(row.ephemeral ?? 0) !== 0 ? { ephemeral: true } : {}),
    ...(row.expires_at ? { expiresAt: String(row.expires_at) } : {}),
    ...(row.deleted_at ? { deletedAt: String(row.deleted_at) } : {}),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function rowToMessage(row: Record<string, unknown>): Message {
  const deletedAt = row.deleted_at ? String(row.deleted_at) : undefined;
  const authorType = row.author_type === "assistant" || row.author_type === "system" || row.author_type === "tool" || row.author_type === "telegram"
    ? row.author_type
    : row.role === "assistant" ? "assistant" : row.role === "system" ? "system" : row.role === "tool" ? "tool" : "user";
  return {
    id: String(row.id),
    conversationId: String(row.conversation_id),
    ...(row.turn_id ? { turnId: String(row.turn_id) } : {}),
    role: row.role as Message["role"],
    kind: row.kind === "reminder" || row.kind === "system" ? row.kind : "text",
    ...(row.author_id ? { authorId: String(row.author_id) } : {}),
    ...(row.author_name ? { authorName: String(row.author_name) } : {}),
    authorType,
    content: deletedAt ? "" : String(row.content),
    ...(Number(row.addressed_to_ai ?? 0) !== 0 ? { addressedToAi: true } : {}),
    ...(row.reply_to_message_id ? { replyToMessageId: String(row.reply_to_message_id) } : {}),
    ...(row.thread_root_id ? { threadRootId: String(row.thread_root_id) } : {}),
    ...(deletedAt ? { deletedAt } : {}),
    ...(!deletedAt && row.attachments_json ? { attachments: parseJson(row.attachments_json as string, []) } : {}),
    ...(row.ui_json ? { ui: parseJson(row.ui_json as string, undefined) } : {}),
    ...(row.metadata_json ? { metadata: parseJson(row.metadata_json as string, {}) } : {}),
    createdAt: String(row.created_at),
  };
}

function rowToSteering(row: Record<string, unknown>): TurnSteeringRecord {
  return {
    id: String(row.id),
    turnId: String(row.turn_id),
    userId: String(row.user_id),
    text: String(row.text),
    status: row.status === "consumed" ? "consumed" : "pending",
    createdAt: String(row.created_at),
    ...(row.consumed_at ? { consumedAt: String(row.consumed_at) } : {}),
  };
}

function rowToTurn(row: Record<string, unknown>): Turn {
  return {
    id: String(row.id),
    conversationId: String(row.conversation_id),
    userId: String(row.user_id),
    tenantId: String(row.tenant_id),
    channel: row.channel as Channel,
    ...(row.session_id ? { sessionId: String(row.session_id) } : {}),
    ...(row.mode === "chat" || row.mode === "agent" || row.mode === "auto" ? { mode: row.mode } : {}),
    ...(row.context_mode === "notes" || row.context_mode === "general" || row.context_mode === "online" || row.context_mode === "code" ? { contextMode: row.context_mode } : {}),
    ...(row.operation_mode === "plan" || row.operation_mode === "act" ? { operationMode: row.operation_mode } : {}),
    ...(row.plan_id ? { planId: String(row.plan_id) } : {}),
    ...(row.agent_profile_id ? { agentProfileId: String(row.agent_profile_id) } : {}),
    ...(row.thread_root_id ? { threadRootId: String(row.thread_root_id) } : {}),
    status: row.status as TurnStatus,
    idempotencyKey: String(row.idempotency_key),
    ...(row.model_config_id ? { modelConfigId: String(row.model_config_id) } : {}),
    ...(row.error ? { error: String(row.error) } : {}),
    attempts: Number(row.attempts ?? 0),
    createdAt: String(row.created_at),
    ...(row.started_at ? { startedAt: String(row.started_at) } : {}),
    ...(row.finished_at ? { finishedAt: String(row.finished_at) } : {}),
  };
}

function rowToEvent(row: Record<string, unknown>): TurnEvent {
  return {
    id: Number(row.id),
    turnId: String(row.turn_id),
    seq: Number(row.seq),
    type: row.type as TurnEventType,
    payload: parseJson(row.payload_json as string, {}),
    createdAt: String(row.created_at),
  };
}

function rowToProvider(row: Record<string, unknown>): ProviderConfig {
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    userId: String(row.user_id),
    kind: row.kind as ProviderConfig["kind"],
    ...(row.label ? { label: String(row.label) } : {}),
    ...(row.base_url ? { baseUrl: String(row.base_url) } : {}),
    models: parseJson(row.models_json as string, { main: "" }),
    ...(row.api_key_encrypted ? { apiKeyEncrypted: String(row.api_key_encrypted) } : {}),
    ...(row.api_key_hint ? { keyHint: String(row.api_key_hint) } : {}),
    enabled: Number(row.enabled) !== 0,
    ...(row.limits_json ? { limits: parseJson(row.limits_json as string, {}) } : {}),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function rowToTask(row: Record<string, unknown>): TaskRecord {
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    userId: String(row.user_id),
    title: String(row.title),
    ...(row.details ? { details: String(row.details) } : {}),
    status: row.status as TaskRecord["status"],
    ...(row.priority ? { priority: row.priority as TaskRecord["priority"] } : {}),
    ...(row.due_at ? { dueAt: String(row.due_at) } : {}),
    timezone: String(row.timezone),
    source: String(row.source),
    ...(row.conversation_id ? { conversationId: String(row.conversation_id) } : {}),
    ...(row.room_id ? { roomId: String(row.room_id) } : {}),
    ...(row.assignee_user_id ? { assigneeUserId: String(row.assignee_user_id) } : {}),
    ...(row.assigned_by_user_id ? { assignedByUserId: String(row.assigned_by_user_id) } : {}),
    ...(row.accepted_at ? { acceptedAt: String(row.accepted_at) } : {}),
    ...(row.decline_reason ? { declineReason: String(row.decline_reason) } : {}),
    ...(row.idempotency_key ? { idempotencyKey: String(row.idempotency_key) } : {}),
    version: Number(row.version ?? 1),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    ...(row.completed_at ? { completedAt: String(row.completed_at) } : {}),
  };
}

function rowToCalendarEvent(row: Record<string, unknown>): EventRecord {
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    userId: String(row.user_id),
    ...(row.room_id ? { roomId: String(row.room_id) } : {}),
    ...(row.conversation_id ? { conversationId: String(row.conversation_id) } : {}),
    title: String(row.title),
    ...(row.details ? { details: String(row.details) } : {}),
    startsAt: String(row.starts_at),
    endsAt: String(row.ends_at),
    allDay: Number(row.all_day ?? 0) === 1,
    timezone: String(row.timezone ?? DEFAULT_TIMEZONE),
    ...(row.location ? { location: String(row.location) } : {}),
    status: row.status === "cancelled" ? "cancelled" : "scheduled",
    source: String(row.source ?? "chat"),
    ...(row.idempotency_key ? { idempotencyKey: String(row.idempotency_key) } : {}),
    version: Number(row.version ?? 1),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function rowToReminder(row: Record<string, unknown>): ReminderRecord {
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    userId: String(row.user_id),
    ...(row.task_id ? { taskId: String(row.task_id) } : {}),
    ...(row.conversation_id ? { conversationId: String(row.conversation_id) } : {}),
    ...(row.scope === "chat" ? { scope: "chat" as const } : {}),
    ...(row.created_by ? { createdBy: String(row.created_by) } : {}),
    text: String(row.text),
    schedule: parseJson(row.schedule_json as string, { kind: "once", at: String(row.next_run_at ?? "") }),
    timezone: String(row.timezone),
    channel: row.channel as ReminderRecord["channel"],
    status: row.status as ReminderRecord["status"],
    ...(row.kind === "relative" ? { kind: "relative" as const } : { kind: "absolute" as const }),
    ...(row.before_json ? { before: parseJson(row.before_json as string, undefined) as unknown as ReminderBefore } : {}),
    ...(row.next_run_at ? { nextRunAt: String(row.next_run_at) } : {}),
    ...(row.last_run_at ? { lastRunAt: String(row.last_run_at) } : {}),
    ...(row.claimed_at ? { claimedAt: String(row.claimed_at) } : {}),
    ...(row.claim_token ? { claimToken: String(row.claim_token) } : {}),
    ...(row.attempts !== undefined && row.attempts !== null ? { attempts: Number(row.attempts) } : {}),
    ...(row.last_error ? { lastError: String(row.last_error) } : {}),
    ...(row.followup_at ? { followupAt: String(row.followup_at) } : {}),
    ...(row.followup_sent_at ? { followupSentAt: String(row.followup_sent_at) } : {}),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function rowToConnector(row: Record<string, unknown>): ConnectorRecord {
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    userId: String(row.user_id),
    provider: String(row.provider),
    status: row.status as ConnectorRecord["status"],
    scopes: parseJson(row.scopes_json as string, []),
    ...(row.access_token_encrypted ? { accessTokenEncrypted: String(row.access_token_encrypted) } : {}),
    ...(row.refresh_token_encrypted ? { refreshTokenEncrypted: String(row.refresh_token_encrypted) } : {}),
    ...(row.token_expires_at ? { tokenExpiresAt: String(row.token_expires_at) } : {}),
    ...(row.account_label ? { accountLabel: String(row.account_label) } : {}),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function rowToNotification(row: Record<string, unknown>): NotificationRecord {
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    userId: String(row.user_id),
    kind: row.kind as NotificationRecord["kind"],
    channels: parseJson(row.channels_json as string, []),
    payload: parseJson(row.payload_json as string, { title: "", body: "" }),
    status: row.status as NotificationRecord["status"],
    attempts: Number(row.attempts ?? 0),
    ...(row.next_attempt_at ? { nextAttemptAt: String(row.next_attempt_at) } : {}),
    ...(row.delivered_at ? { deliveredAt: String(row.delivered_at) } : {}),
    ...(row.error ? { error: String(row.error) } : {}),
    ...(row.read_at ? { readAt: String(row.read_at) } : {}),
    ...(row.next_reminder_at ? { nextReminderAt: String(row.next_reminder_at) } : {}),
    reminderCount: Number(row.reminder_count ?? 0),
    ...(row.room_id ? { roomId: String(row.room_id) } : {}),
    ...(row.message_id ? { messageId: String(row.message_id) } : {}),
    idempotencyKey: String(row.idempotency_key),
    createdAt: String(row.created_at),
  };
}

function rowToAttachment(row: Record<string, unknown>): AttachmentRecord {
 const noteType = row.note_type === "voice_note" || row.note_type === "video_note" ? (row.note_type as NoteType) : undefined;
 const processingStatus = row.processing_status === "pending" || row.processing_status === "processing" || row.processing_status === "failed" || row.processing_status === "ready"
   ? (row.processing_status as MediaProcessingStatus)
   : undefined;
 const transcriptStatus = row.transcript_status === "pending" || row.transcript_status === "ready" || row.transcript_status === "failed" || row.transcript_status === "disabled" || row.transcript_status === "none"
   ? (row.transcript_status as TranscriptStatus)
   : undefined;
 const waveform = typeof row.waveform_json === "string" && row.waveform_json
   ? parseJson<number[]>(row.waveform_json, [])
   : undefined;
 return {
 id: String(row.id),
 tenantId: String(row.tenant_id),
 userId: String(row.user_id),
 name: String(row.name),
 mime: String(row.mime),
 kind: String(row.kind),
    sizeBytes: Number(row.size_bytes ?? 0),
    ...(typeof row.width === "number" && row.width > 0 ? { width: row.width } : {}),
    ...(typeof row.height === "number" && row.height > 0 ? { height: row.height } : {}),
    ...(typeof row.page_count === "number" && row.page_count > 0 ? { pageCount: row.page_count } : {}),
    path: String(row.path),
 ...(row.text_content ? { textContent: String(row.text_content) } : {}),
 ...(row.conversation_id ? { conversationId: String(row.conversation_id) } : {}),
 ...(row.message_id ? { messageId: String(row.message_id) } : {}),
 status: row.status === "attached" ? "attached" : row.status === "deleted" ? "deleted" : "pending",
 ...(noteType ? { noteType } : {}),
 ...(typeof row.duration_ms === "number" && row.duration_ms > 0 ? { durationMs: Math.round(row.duration_ms) } : {}),
 ...(Array.isArray(waveform) && waveform.length > 0 ? { waveform: waveform.map((value) => Number(value) || 0) } : {}),
 ...(processingStatus ? { processingStatus } : {}),
 ...(row.processing_error ? { processingError: String(row.processing_error) } : {}),
 ...(transcriptStatus ? { transcriptStatus } : {}),
 ...(row.transcript ? { transcript: String(row.transcript) } : {}),
 ...(row.original_mime ? { originalMime: String(row.original_mime) } : {}),
 createdAt: String(row.created_at),
 ...(row.expires_at ? { expiresAt: String(row.expires_at) } : {}),
 };
}

function rowToAssignment(row: Record<string, unknown>): AssignmentRecord {
 return {
  id: String(row.id),
  tenantId: String(row.tenant_id),
  createdBy: String(row.created_by),
  assigneeUserId: String(row.assignee_user_id),
  title: String(row.title),
  instructions: String(row.instructions),
  status: row.status === "paused" || row.status === "done" ? row.status : "active",
  allowedTools: parseJson(row.allowed_tools_json as string, []),
  scope: parseJson(row.scope_json as string, {}),
  ...(row.due_at ? { dueAt: String(row.due_at) } : {}),
  createdAt: String(row.created_at),
  updatedAt: String(row.updated_at),
 };
}

function rowToAssignmentEvent(row: Record<string, unknown>): AssignmentEventRecord {
 return {
  id: Number(row.id),
  assignmentId: String(row.assignment_id),
  actorUserId: String(row.actor_user_id),
  type: String(row.type),
  payload: parseJson(row.payload_json as string, {}),
  createdAt: String(row.created_at),
 };
}

function rowToGrant(row: Record<string, unknown>): ResourceGrantRecord {
  const type = String(row.resource_type);
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    resourceType: (type === "memory" || type === "file" || type === "chat" || type === "task" ? type : "file") as ResourceGrantRecord["resourceType"],
    resourceId: String(row.resource_id),
    subjectId: String(row.subject_id),
    permission: row.permission === "read_write" ? "read_write" : "read",
    createdBy: String(row.created_by),
    createdAt: String(row.created_at),
    ...(row.expires_at ? { expiresAt: String(row.expires_at) } : {}),
  };
}


function normalizeFinanceCurrency(raw: string): string {
  const token = raw.trim().toUpperCase();
  if (token === "₽") return "RUB";
  if (token === "$") return "USD";
  if (token === "€") return "EUR";
  if (!/^[A-Z]{3}$/.test(token)) throw new Error("Finance currency must be a 3-letter ISO code.");
  return token;
}

function financeDate(raw: string, field: string, required: boolean): string | undefined {
  const value = raw.trim();
  if (!value) {
    if (required) throw new Error(`Finance ${field} is required.`);
    return undefined;
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:T.*)?$/.exec(value);
  if (!match) {
    throw new Error(`Finance ${field} must be ISO date (YYYY-MM-DD or ISO timestamp).`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const calendar = new Date(Date.UTC(year, month - 1, day));
  if (
    calendar.getUTCFullYear() !== year ||
    calendar.getUTCMonth() !== month - 1 ||
    calendar.getUTCDate() !== day
  ) {
    throw new Error(`Finance ${field} is not a valid calendar date.`);
  }
  return `${match[1]}-${match[2]}-${match[3]}`;
}

function rowToFinanceExpense(row: Record<string, unknown>): FinanceExpenseRecord {
  const amountMinor = Number(row.amount_minor);
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    userId: String(row.user_id),
    ...(row.conversation_id ? { conversationId: String(row.conversation_id) } : {}),
    scope: row.scope as FinanceExpenseRecord["scope"],
    date: String(row.date),
    vendor: String(row.vendor),
    amount: amountMinor / 100,
    amountMinor,
    currency: String(row.currency),
    ...(row.category ? { category: String(row.category) } : {}),
    ...(row.payment_method ? { paymentMethod: String(row.payment_method) } : {}),
    source: String(row.source),
    ...(row.source_key ? { sourceKey: String(row.source_key) } : {}),
    confidence: Number(row.confidence ?? 1),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function rowToFinanceInvoice(row: Record<string, unknown>): FinanceInvoiceRecord {
  const amountMinor = Number(row.amount_minor);
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    userId: String(row.user_id),
    ...(row.conversation_id ? { conversationId: String(row.conversation_id) } : {}),
    scope: row.scope as FinanceInvoiceRecord["scope"],
    number: String(row.number),
    ...(row.vendor ? { vendor: String(row.vendor) } : {}),
    amount: amountMinor / 100,
    amountMinor,
    currency: String(row.currency),
    ...(row.due_date ? { dueDate: String(row.due_date) } : {}),
    status: row.status as FinanceInvoiceRecord["status"],
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function nextFinanceInvoiceStatus(current: FinanceInvoiceRecord["status"], dueDate: string | undefined, now: Date): FinanceInvoiceRecord["status"] {
  if (current === "paid" || current === "cancelled" || current === "draft") return current;
  if (!dueDate) return current;
  const due = new Date(dueDate).getTime();
  if (!Number.isFinite(due)) return current;
  return due <= now.getTime() ? "overdue" : "sent";
}
function rowToKnowledge(row: Record<string, unknown>): KnowledgeDocument {
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    userId: String(row.user_id),
    name: String(row.name),
    ...(row.description ? { description: String(row.description) } : {}),
    tags: parseJson<string[]>(row.tags_json as string, []),
    content: String(row.content),
    ...(row.source ? { source: String(row.source) } : {}),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function rowToMemory(row: Record<string, unknown>): MemoryItem {
  const trustRaw = row.trust === "verified" || row.trust === "unverified" ? row.trust : "trusted";
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    userId: String(row.user_id),
    kind: row.kind as MemoryKind,
    text: String(row.text),
    status: row.status as MemoryItem["status"],
    confidence: Number(row.confidence ?? 1),
    importance: Number(row.importance ?? 0.5),
    ...(row.source_channel ? { sourceChannel: row.source_channel as Channel } : {}),
    ...(row.source_conversation_id ? { sourceConversationId: String(row.source_conversation_id) } : {}),
    ...(row.source_message_id ? { sourceMessageId: String(row.source_message_id) } : {}),
    ...(row.memory_key ? { key: String(row.memory_key) } : {}),
    ...(row.superseded_by ? { supersededBy: String(row.superseded_by) } : {}),
    trust: trustRaw,
    ...(row.trust_reason ? { trustReason: String(row.trust_reason) } : {}),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function rowToCliApp(row: Record<string, unknown>): CliApp {
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    userId: String(row.user_id),
    hostId: String(row.host_id),
    slug: String(row.slug),
    displayName: String(row.display_name),
    ...(row.description ? { description: String(row.description) } : {}),
    sourceKind: String(row.source_kind),
    sourceUrl: String(row.source_url),
    ...(row.repo_owner ? { repoOwner: String(row.repo_owner) } : {}),
    ...(row.repo_name ? { repoName: String(row.repo_name) } : {}),
    ...(row.active_version_id ? { activeVersionId: String(row.active_version_id) } : {}),
    enabled: Number(row.enabled) !== 0,
    status: String(row.status),
    config: parseJson<Record<string, string>>(row.config_json as string, {}),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function rowToCliAppVersion(row: Record<string, unknown>): CliAppVersion {
  return {
    id: String(row.id),
    appId: String(row.app_id),
    version: String(row.version),
    ...(row.resolved_ref ? { resolvedRef: String(row.resolved_ref) } : {}),
    ...(row.resolved_commit ? { resolvedCommit: String(row.resolved_commit) } : {}),
    installDir: String(row.install_dir),
    ...(row.binary_relpath ? { binaryRelpath: String(row.binary_relpath) } : {}),
    ...(row.binary_sha256 ? { binarySha256: String(row.binary_sha256) } : {}),
    ...(row.manifest_json ? { manifestJson: String(row.manifest_json) } : {}),
    ...(row.manifest_hash ? { manifestHash: String(row.manifest_hash) } : {}),
    status: String(row.status) as CliAppVersion["status"],
    installedAt: String(row.installed_at),
    ...(row.removed_at ? { removedAt: String(row.removed_at) } : {}),
  };
}

function rowToCliInstallPlan(row: Record<string, unknown>): CliInstallPlan {
  const stored = parseJson<Record<string, unknown>>(row.plan_json as string, {});
  return {
    ...(stored as unknown as CliInstallPlan),
    id: String(row.id),
    tenantId: String(row.tenant_id),
    userId: String(row.user_id),
    kind: String(row.kind) as CliInstallPlan["kind"],
    sourceUrl: String(row.source_url),
    status: String(row.status) as CliInstallPlan["status"],
    planHash: String(row.plan_hash),
    ...(row.manifest_hash ? { manifestHash: String(row.manifest_hash) } : {}),
    ...(row.error ? { error: String(row.error) } : {}),
    ...(row.approval_id ? { approvalId: String(row.approval_id) } : {}),
    createdAt: String(row.created_at),
    ...(row.expires_at ? { expiresAt: String(row.expires_at) } : {}),
    ...(row.completed_at ? { completedAt: String(row.completed_at) } : {}),
  };
}

export class SecretaryStore {
  readonly db: Database.Database;
  private ftsEnabled = false;
  private readonly now: () => Date;
  // R-26: in-process event listeners for SSE push (one process; SSE falls back to polling).
  private readonly turnEventListeners = new Map<string, Set<() => void>>();
  private readonly conversationEventListeners = new Map<string, Set<() => void>>();
  private transactionDepth = 0;
  private readonly pendingConversationEventIds = new Set<string>();
  private readonly pendingTurnEventIds = new Set<string>();

  constructor(dbPath?: string, now?: () => Date) {
    this.now = now ?? (() => new Date());
    const resolved = dbPath ?? process.env.GRISH_AI_SECRETARY_DB ?? path.join(getConfigDir(), "secretary.sqlite");
    if (resolved !== ":memory:") {
      fs.mkdirSync(path.dirname(resolved), { recursive: true, mode: 0o700 });
    }
    this.db = new Database(resolved);
    this.db.pragma("busy_timeout = 10000");
    // R-24: WAL + NORMAL is durable enough for a single host and much faster;
    // larger page cache and mmap keep hot reads off the syscall path.
    try {
      this.db.pragma("synchronous = NORMAL");
      this.db.pragma("cache_size = -16000");
      if (resolved !== ":memory:") this.db.pragma("mmap_size = 134217728");
    } catch {
      // tuning is best-effort
    }
    if (resolved !== ":memory:") {
      try {
        this.db.pragma("journal_mode = WAL");
      } catch {
        // Another connection may be switching journal mode; busy_timeout still protects writes.
      }
    }
    // FU-COF-02: serialize schema creation/migrations across processes that share
    // the same DB file (agent + API start simultaneously). BEGIN IMMEDIATE makes
    // the second process wait on busy_timeout instead of racing DDL/schema_meta.
    this.db.exec("BEGIN IMMEDIATE");
    try {
    this.db.exec(SCHEMA);
    try {
      this.db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(memory_id UNINDEXED, text)`);
      this.db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS knowledge_fts USING fts5(knowledge_id UNINDEXED, name, description, tags, content)`);
      this.ftsEnabled = true;
      this.db.exec(`INSERT INTO memory_fts(memory_id, text) SELECT id, text FROM memory_items WHERE id NOT IN (SELECT memory_id FROM memory_fts)`);
      this.db.exec(`INSERT INTO knowledge_fts(knowledge_id, name, description, tags, content) SELECT id, name, COALESCE(description, ''), tags_json, content FROM knowledge_documents WHERE id NOT IN (SELECT knowledge_id FROM knowledge_fts)`);
    } catch {
      this.ftsEnabled = false;
    }
    this.ensureColumn("turns", "mode", "TEXT");
    this.ensureColumn("turns", "session_id", "TEXT");
    this.ensureColumn("turns", "context_mode", "TEXT NOT NULL DEFAULT 'default'");
    this.ensureColumn("workflow_runs", "wait_until", "TEXT");
    this.ensureColumn("sessions", "device_id", "TEXT");
    this.ensureColumn("sessions", "scopes_json", "TEXT");
    this.ensureColumn("pair_codes", "device_id", "TEXT");
    this.ensureColumn("pair_codes", "scopes_json", "TEXT");
    this.ensureColumn("pair_codes", "device_name", "TEXT");
    this.ensureColumn("pair_codes", "platform", "TEXT");
    this.ensureColumn("app_secrets", "usage_mode", "TEXT NOT NULL DEFAULT 'reusable'");
    this.ensureColumn("app_secrets", "used_at", "TEXT");
    this.ensureColumn("app_secrets", "revoked_at", "TEXT");
    this.ensureColumn("memory_items", "source_message_id", "TEXT");
    this.ensureColumn("memory_items", "memory_key", "TEXT");
    this.ensureColumn("memory_items", "superseded_by", "TEXT");
    this.ensureColumn("memory_items", "trust", "TEXT NOT NULL DEFAULT 'trusted'");
    this.ensureColumn("memory_items", "trust_reason", "TEXT");
    this.db.exec("CREATE INDEX IF NOT EXISTS idx_memory_directive ON memory_items(tenant_id, user_id, memory_key)");
this.ensureColumn("messages", "ui_json", "TEXT");
    this.ensureColumn("messages", "metadata_json", "TEXT");
    this.ensureColumn("provider_usage", "mode", "TEXT");
    this.ensureColumn("provider_usage", "cache_hit_tokens", "INTEGER");
    this.ensureColumn("provider_usage", "context_tokens", "INTEGER");
    this.ensureColumn("provider_usage", "summary_tokens", "INTEGER");
    this.ensureColumn("provider_usage", "memory_tokens", "INTEGER");
    this.ensureColumn("provider_usage", "tool_schema_tokens", "INTEGER");
    this.ensureColumn("provider_usage", "latency_ms", "INTEGER");
    this.ensureColumn("provider_usage", "ttft_ms", "INTEGER");
    this.ensureColumn("provider_usage", "cache_miss_tokens", "INTEGER");
    this.ensureColumn("provider_usage", "system_hash", "TEXT");
    this.ensureColumn("provider_usage", "tools_hash", "TEXT");
    this.ensureColumn("provider_usage", "history_hash", "TEXT");
    this.ensureColumn("provider_usage", "volatile_hash", "TEXT");
    this.ensureColumn("provider_usage", "tool_calls", "INTEGER");
    this.ensureColumn("provider_usage", "tool_result_bytes", "INTEGER");
    this.ensureColumn("provider_usage", "retry_count", "INTEGER");
    this.ensureColumn("audit_events", "prev_hash", "TEXT");
    this.ensureColumn("audit_events", "row_hash", "TEXT");
    this.ensureColumn("user_settings", "daily_token_budget", "INTEGER");
    this.ensureColumn("user_settings", "http_skill_enabled", "INTEGER NOT NULL DEFAULT 1");
    this.ensureColumn("user_settings", "tts_voice", "TEXT");
    this.ensureColumn("user_settings", "tts_speed", "REAL");
    this.ensureColumn("user_settings", "notify_room_mode", "TEXT NOT NULL DEFAULT 'all'");
    this.ensureColumn("user_settings", "notify_personal_messages", "INTEGER NOT NULL DEFAULT 0");
    this.ensureColumn("user_settings", "notify_reminders", "INTEGER NOT NULL DEFAULT 1");
    this.ensureColumn("user_settings", "notify_approvals", "INTEGER NOT NULL DEFAULT 1");
    this.ensureColumn("user_settings", "notify_tasks", "INTEGER NOT NULL DEFAULT 1");
    this.ensureColumn("user_settings", "notify_digests", "INTEGER NOT NULL DEFAULT 1");
    this.ensureColumn("user_settings", "notify_invites", "INTEGER NOT NULL DEFAULT 1");
    this.ensureColumn("user_settings", "notify_system", "INTEGER NOT NULL DEFAULT 1");
    // ---- calendar & tasks v2 (план §4) ----
    this.ensureColumn("tasks", "room_id", "TEXT");
    this.ensureColumn("tasks", "assignee_user_id", "TEXT");
    this.ensureColumn("tasks", "assigned_by_user_id", "TEXT");
    this.ensureColumn("tasks", "accepted_at", "TEXT");
    this.ensureColumn("tasks", "decline_reason", "TEXT");
    this.ensureColumn("tasks", "idempotency_key", "TEXT");
    this.ensureColumn("tasks", "version", "INTEGER NOT NULL DEFAULT 1");
    this.db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_tasks_idem ON tasks(tenant_id, idempotency_key) WHERE idempotency_key IS NOT NULL");
    this.db.exec("CREATE INDEX IF NOT EXISTS idx_tasks_due ON tasks(tenant_id, due_at)");
    this.db.exec("CREATE INDEX IF NOT EXISTS idx_tasks_room ON tasks(tenant_id, room_id, status)");
    this.db.exec("CREATE INDEX IF NOT EXISTS idx_tasks_assignee ON tasks(tenant_id, assignee_user_id, status)");
    this.ensureColumn("reminders", "kind", "TEXT NOT NULL DEFAULT 'absolute'");
    this.ensureColumn("reminders", "before_json", "TEXT");
    this.ensureColumn("reminders", "claimed_at", "TEXT");
    this.ensureColumn("reminders", "claim_token", "TEXT");
    this.ensureColumn("reminders", "attempts", "INTEGER NOT NULL DEFAULT 0");
    this.ensureColumn("reminders", "last_error", "TEXT");
    this.ensureColumn("reminders", "followup_at", "TEXT");
    this.ensureColumn("reminders", "followup_sent_at", "TEXT");
    this.db.exec("CREATE INDEX IF NOT EXISTS idx_reminders_followup ON reminders(followup_at) WHERE followup_at IS NOT NULL");
    this.ensureColumn("user_settings", "quiet_start", "TEXT NOT NULL DEFAULT '23:00'");
    this.ensureColumn("user_settings", "quiet_end", "TEXT NOT NULL DEFAULT '08:00'");
    this.ensureColumn("user_settings", "digest_at", "TEXT NOT NULL DEFAULT '08:00'");
    this.ensureColumn("user_settings", "digest_sent_on", "TEXT");
    this.ensureColumn("user_settings", "default_channel", "TEXT NOT NULL DEFAULT 'both'");
    this.ensureColumn("user_settings", "followup_after_min", "INTEGER NOT NULL DEFAULT 180");
    this.ensureColumn("room_user_state", "notification_mode_explicit", "INTEGER NOT NULL DEFAULT 0");
    this.ensureColumn("conversations", "visibility", "TEXT NOT NULL DEFAULT 'private'");
    this.ensureColumn("conversations", "kind", "TEXT NOT NULL DEFAULT 'personal'");
    this.backfillTaskRoomIds();
    this.ensureColumn("conversations", "ai_mode", "TEXT NOT NULL DEFAULT 'always'");
    this.ensureColumn("conversations", "passive_context", "INTEGER NOT NULL DEFAULT 1");
    this.ensureColumn("conversations", "proactive_reminders", "INTEGER NOT NULL DEFAULT 1");
    this.ensureColumn("conversations", "token_budget_daily", "INTEGER NOT NULL DEFAULT 0");
    this.ensureColumn("conversations", "created_by", "TEXT");
    this.ensureColumn("conversations", "pinned", "INTEGER NOT NULL DEFAULT 0");
    this.ensureColumn("conversations", "archived", "INTEGER NOT NULL DEFAULT 0");
    this.ensureColumn("conversations", "room_key", "TEXT");
    this.ensureColumn("conversations", "room_icon", "TEXT");
    this.ensureColumn("conversations", "room_description", "TEXT");
    this.ensureColumn("conversations", "announcements_only", "INTEGER NOT NULL DEFAULT 0");
    this.ensureColumn("conversations", "space_id", "TEXT");
    this.ensureColumn("conversations", "room_type", "TEXT NOT NULL DEFAULT 'group'");
    this.ensureColumn("conversations", "room_visibility", "TEXT NOT NULL DEFAULT 'members'");
    this.ensureColumn("conversations", "posting_mode", "TEXT NOT NULL DEFAULT 'all_members'");
    this.ensureColumn("conversations", "archived_at", "TEXT");
    this.ensureColumn("conversations", "direct_key", "TEXT");
    this.ensureColumn("conversations", "updated_by", "TEXT");
    this.ensureColumn("conversations", "settings_json", "TEXT NOT NULL DEFAULT '{}'");
    this.ensureColumn("conversations", "forked_from", "TEXT");
    this.ensureColumn("conversations", "forked_from_message", "TEXT");
    this.ensureColumn("conversations", "ephemeral", "INTEGER NOT NULL DEFAULT 0");
    this.ensureColumn("conversations", "expires_at", "TEXT");
    this.ensureColumn("conversations", "deleted_at", "TEXT");
    this.ensureColumn("conversation_members", "added_by", "TEXT");
    this.db.exec("DROP INDEX IF EXISTS idx_conversations_room_key");
    this.ensureColumn("messages", "author_id", "TEXT");
    this.ensureColumn("messages", "kind", "TEXT NOT NULL DEFAULT 'text'");
    this.ensureColumn("messages", "addressed_to_ai", "INTEGER NOT NULL DEFAULT 0");
    this.ensureColumn("messages", "reply_to_message_id", "TEXT");
    this.ensureColumn("messages", "thread_root_id", "TEXT");
    this.ensureColumn("messages", "author_type", "TEXT NOT NULL DEFAULT 'user'");
    this.ensureColumn("messages", "deleted_at", "TEXT");
    this.ensureColumn("messages", "deleted_by", "TEXT");
    this.db.exec("CREATE INDEX IF NOT EXISTS idx_messages_thread_root ON messages(thread_root_id, created_at)");
    this.ensureColumn("messages", "idempotency_key", "TEXT");
    this.ensureColumn("turns", "thread_root_id", "TEXT");
    this.db.exec("CREATE INDEX IF NOT EXISTS idx_turns_thread_root ON turns(thread_root_id)");
    this.ensureColumn("attachments", "conversation_id", "TEXT");
    this.ensureColumn("attachments", "message_id", "TEXT");
    this.ensureColumn("attachments", "width", "INTEGER");
    this.ensureColumn("attachments", "height", "INTEGER");
    this.ensureColumn("attachments", "page_count", "INTEGER");
    this.ensureColumn("attachments", "status", "TEXT NOT NULL DEFAULT 'pending'");
    this.ensureColumn("attachments", "note_type", "TEXT");
    this.ensureColumn("attachments", "duration_ms", "INTEGER");
    this.ensureColumn("attachments", "waveform_json", "TEXT");
    this.ensureColumn("attachments", "processing_status", "TEXT NOT NULL DEFAULT 'ready'");
    this.ensureColumn("attachments", "processing_error", "TEXT");
    this.ensureColumn("attachments", "transcript_status", "TEXT NOT NULL DEFAULT 'none'");
    this.ensureColumn("attachments", "transcript", "TEXT");
    this.ensureColumn("attachments", "original_mime", "TEXT");
    this.db.exec("CREATE INDEX IF NOT EXISTS idx_attachments_conversation ON attachments(tenant_id, conversation_id, message_id)");
    this.db.exec("CREATE INDEX IF NOT EXISTS idx_attachments_note_processing ON attachments(processing_status, created_at)");
    for (const [column, ddl] of [
  ["session_id", "TEXT"],
  ["action_class", "TEXT"],
  ["target", "TEXT"],
  ["args_json", "TEXT"],
  ["scope", "TEXT NOT NULL DEFAULT 'ONCE'"],
  ["authorized_approver_ids", "TEXT"],
  ["allow_self_approve", "INTEGER NOT NULL DEFAULT 1"],
  ["chat_id", "TEXT"],
  ["message_id", "TEXT"],
  ["payload_json", "TEXT"],
  ["resume_state_json", "TEXT"],
  ["consumed_at", "TEXT"],
] as const) {
  this.ensureColumn("app_approvals", column, ddl);
}
    this.ensureColumn("finance_expenses", "source_key", "TEXT");
    this.db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_finance_expenses_source_key ON finance_expenses(tenant_id, user_id, source_key) WHERE source_key IS NOT NULL");
    this.ensureColumn("notifications", "delivered_channels_json", "TEXT");
    this.ensureColumn("notifications", "read_at", "TEXT");
    this.ensureColumn("notifications", "next_reminder_at", "TEXT");
    this.ensureColumn("notifications", "reminder_count", "INTEGER NOT NULL DEFAULT 0");
    this.ensureColumn("user_settings", "notify_repeat_important", "INTEGER NOT NULL DEFAULT 1");
    this.ensureColumn("user_settings", "rerank_endpoint", "TEXT");
    this.ensureColumn("user_settings", "rerank_model", "TEXT");
    this.ensureColumn("user_settings", "secretary_cross_room_access", "INTEGER NOT NULL DEFAULT 0");
    this.ensureColumn("provider_configs", "api_key_hint", "TEXT");
    this.db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_idempotency ON messages(conversation_id, idempotency_key) WHERE idempotency_key IS NOT NULL");
    this.ensureColumn("reminders", "conversation_id", "TEXT");
    this.ensureColumn("reminders", "scope", "TEXT NOT NULL DEFAULT 'personal'");
    this.ensureColumn("reminders", "created_by", "TEXT");
    this.ensureColumn("invites", "conversation_id", "TEXT");
    this.ensureColumn("invites", "conversation_role", "TEXT");
    this.ensureColumn("invites", "space_id", "TEXT");
    this.ensureColumn("invites", "room_ids_json", "TEXT");
    this.ensureColumn("invites", "revoked_at", "TEXT");
    this.ensureColumn("provider_usage", "conversation_id", "TEXT");
    this.ensureColumn("provider_usage", "billing_user_id", "TEXT");
    this.ensureColumn("provider_usage", "job_id", "TEXT");
    this.ensureColumn("provider_usage", "estimate_method", "TEXT");
    this.ensureColumn("provider_usage", "estimated", "INTEGER");
    this.ensureColumn("turn_pending_tools", "usage_json", "TEXT");
    this.ensureColumn("dialogue_state", "decision_plan_json", "TEXT");
    this.ensureColumn("spaces", "admin_sees_all", "INTEGER NOT NULL DEFAULT 0");
    this.ensureColumn("conversation_events", "message_id", "TEXT");
    this.db.exec("CREATE INDEX IF NOT EXISTS idx_provider_usage_conversation ON provider_usage(conversation_id, created_at)");
    this.db.exec("CREATE INDEX IF NOT EXISTS idx_provider_usage_user ON provider_usage(tenant_id, user_id, created_at)");
    this.db.exec("CREATE INDEX IF NOT EXISTS idx_provider_usage_turn ON provider_usage(turn_id)");
    this.db.exec("CREATE INDEX IF NOT EXISTS idx_voice_assets_user ON voice_assets(tenant_id, user_id, created_at)");
    this.db.exec("CREATE INDEX IF NOT EXISTS idx_audit_events_user ON audit_events(tenant_id, user_id, id)");
    this.db.exec("CREATE INDEX IF NOT EXISTS idx_provider_usage_billing ON provider_usage(billing_user_id, created_at)");
    // R-36: run the legacy shared→group data migration once (schema_meta marker).
    this.db.exec("CREATE TABLE IF NOT EXISTS schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL)");
    const migrated = this.db.prepare(`SELECT value FROM schema_meta WHERE key = 'migration.shared_to_group_v1'`).get() as { value?: string } | undefined;
    if (!migrated) {
      this.db.exec("UPDATE conversations SET kind = 'group', ai_mode = 'mention_only' WHERE visibility = 'shared' AND kind = 'personal'");
      this.db.prepare(`INSERT OR IGNORE INTO schema_meta (key, value, updated_at) VALUES ('migration.shared_to_group_v1', 'done', ?)`).run(this.nowIso);
    }
    this.db.exec(
      `INSERT OR IGNORE INTO conversation_members (conversation_id, tenant_id, user_id, role, created_at)
       SELECT id, tenant_id, user_id, 'owner', created_at FROM conversations`,
    );
    const roomsMigrated = this.db.prepare(`SELECT value FROM schema_meta WHERE key = 'migration.rooms_spaces_v1'`).get() as { value?: string } | undefined;
    if (roomsMigrated?.value !== "done") this.migrateRoomsV1();
    this.migrateRoomAccessV1();
    this.db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_conversations_space_room_key ON conversations(tenant_id, space_id, room_key) WHERE room_key IS NOT NULL");
    this.db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_conversations_active_direct ON conversations(tenant_id, space_id, direct_key) WHERE kind = 'group' AND room_type = 'direct' AND archived_at IS NULL");
    this.db.exec("CREATE INDEX IF NOT EXISTS idx_conversations_space ON conversations(tenant_id, space_id, kind, archived_at, updated_at DESC)");
    this.db.exec("CREATE INDEX IF NOT EXISTS idx_conversations_tenant_updated ON conversations(tenant_id, updated_at DESC)");
    this.db.exec("CREATE INDEX IF NOT EXISTS idx_conversations_tenant_pinned_updated ON conversations(tenant_id, COALESCE(pinned, 0) DESC, updated_at DESC)");
    this.db.exec("CREATE INDEX IF NOT EXISTS idx_conversation_events_type ON conversation_events(conversation_id, type, seq)");
    this.db.exec("CREATE INDEX IF NOT EXISTS idx_conversation_events_message ON conversation_events(message_id)");
    this.db.exec("CREATE INDEX IF NOT EXISTS idx_messages_conv_deleted ON messages(conversation_id, deleted_at, created_at)");
    this.migrateW1SecurityV1();
    this.migrateW2WorkspaceV1();
    this.migrateW3ContextV1();
    this.migrateW4AutomationV1();
    this.ensureColumn("automation_runs", "quiet", "INTEGER NOT NULL DEFAULT 0");
    this.ensureColumn("automation_runs", "notified", "INTEGER NOT NULL DEFAULT 0");
    this.ensureColumn("automation_runs", "delivered_to", "TEXT");
    this.migrateW5GovernanceV1();
    this.migrateW6IntegrationV1();
    this.migrateW7ConnectorsMemoryV1();
    this.migrateW8WorkspaceToolsV1();
    this.migrateAuditFixesV1();
    this.migrateAgentKernelV1();
    this.migrateLiveVoiceV1();
    this.migratePiPatternsV1();
    this.migrateApiSkillsV1();
    this.migratePushConfigV1();
    this.migrateUnreadV2();
    this.migratePromptCacheV1();
    this.migrateAccessLinksV1();
    this.ensureColumn("messages", "author_name", "TEXT");
    this.ensureColumn("subagent_runs", "tokens_used", "INTEGER NOT NULL DEFAULT 0");
    this.ensureColumn("subagent_runs", "tool_calls", "INTEGER NOT NULL DEFAULT 0");
    this.ensureColumn("subagent_runs", "cost_usd", "REAL NOT NULL DEFAULT 0");
    this.ensureColumn("subagent_runs", "limits_json", "TEXT");
    this.migrateCliSkillsV2();
      this.db.exec("COMMIT");
    } catch (error) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        /* already rolled back */
      }
      try {
        this.db.close();
      } catch {
        /* best-effort */
      }
      throw error;
    }
  }

  private migratePromptCacheV1(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS conversation_prompt_states (
        conversation_id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        system_head TEXT NOT NULL,
        committed_sections_json TEXT NOT NULL DEFAULT '{}',
        compaction_anchor TEXT NOT NULL DEFAULT '',
        last_delta_turn_id TEXT,
        last_delta_text TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_conversation_prompt_states_tenant ON conversation_prompt_states(tenant_id, conversation_id);
      CREATE TABLE IF NOT EXISTS turn_system_deltas (
        turn_id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        conversation_id TEXT NOT NULL,
        delta TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_turn_system_deltas_conversation ON turn_system_deltas(conversation_id, created_at);
    `);
  }

  private migrateAccessLinksV1(): void {
    this.ensureColumn("pair_codes", "purpose", "TEXT NOT NULL DEFAULT 'pair'");
    this.ensureColumn("pair_codes", "created_by", "TEXT");
    this.ensureColumn("pair_codes", "max_uses", "INTEGER NOT NULL DEFAULT 1");
    this.ensureColumn("pair_codes", "used_count", "INTEGER NOT NULL DEFAULT 0");
    this.ensureColumn("pair_codes", "revoked_at", "TEXT");
    this.ensureColumn("pair_codes", "last_used_at", "TEXT");
    this.ensureColumn("pair_codes", "note", "TEXT");
    this.db.prepare(`UPDATE pair_codes SET used_count = 1 WHERE used_at IS NOT NULL AND used_count = 0`).run();
  }

  private migrateCliSkillsV2(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS cli_skills (
        tenant_id TEXT NOT NULL,
        skill_name TEXT NOT NULL,
        version TEXT NOT NULL,
        scope_type TEXT NOT NULL DEFAULT 'tenant',
        scope_id TEXT NOT NULL DEFAULT '',
        display_name TEXT,
        description TEXT,
        manifest_json TEXT NOT NULL,
        tool_yaml TEXT NOT NULL,
        skill_md TEXT NOT NULL,
        input_schema_json TEXT,
        output_schema_json TEXT,
        package_dir TEXT NOT NULL,
        entrypoint TEXT NOT NULL,
        package_hash TEXT NOT NULL DEFAULT '',
        content_hash TEXT NOT NULL,
        signature TEXT,
        source_type TEXT NOT NULL DEFAULT 'explicit',
        source_meta_json TEXT,
        test_report_json TEXT,
        status TEXT NOT NULL DEFAULT 'draft',
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (tenant_id, skill_name, version)
      );
      CREATE INDEX IF NOT EXISTS idx_cli_skills_active ON cli_skills(tenant_id, status, skill_name);
      CREATE INDEX IF NOT EXISTS idx_cli_skills_scope ON cli_skills(tenant_id, scope_type, scope_id, status);
      CREATE TABLE IF NOT EXISTS cli_skill_runs (
        run_id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        skill_name TEXT NOT NULL,
        version TEXT NOT NULL,
        operation_id TEXT NOT NULL,
        status TEXT NOT NULL,
        exit_code INTEGER,
        duration_ms INTEGER NOT NULL DEFAULT 0,
        error_code TEXT,
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_cli_skill_runs_name ON cli_skill_runs(tenant_id, skill_name, created_at DESC);
      CREATE TABLE IF NOT EXISTS cli_skill_executions (
        execution_id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        skill_name TEXT NOT NULL,
        version TEXT NOT NULL,
        operation_id TEXT,
        parent_execution_id TEXT,
        subagent_run_id TEXT,
        kind TEXT NOT NULL DEFAULT 'operation',
        status TEXT NOT NULL,
        source_code TEXT,
        input_json TEXT,
        args_hash TEXT,
        result_json TEXT,
        result_artifact_id TEXT,
        error_code TEXT,
        sandbox_report_json TEXT,
        limits_json TEXT,
        idempotency_key TEXT,
        created_at TEXT NOT NULL,
        started_at TEXT,
        finished_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_cli_skill_exec_tenant ON cli_skill_executions(tenant_id, skill_name, created_at DESC);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_cli_skill_exec_idem ON cli_skill_executions(tenant_id, idempotency_key) WHERE idempotency_key IS NOT NULL AND idempotency_key <> '';
      CREATE TABLE IF NOT EXISTS cli_skill_execution_log (
        execution_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        connector TEXT NOT NULL,
        method TEXT NOT NULL,
        args_json TEXT NOT NULL,
        args_hash TEXT,
        result_json TEXT,
        result_artifact_id TEXT,
        requires_approval INTEGER NOT NULL DEFAULT 0,
        replay_policy TEXT NOT NULL DEFAULT 'replay',
        state TEXT NOT NULL DEFAULT 'executing',
        error_code TEXT,
        created_at TEXT NOT NULL,
        PRIMARY KEY (execution_id, seq)
      );
      CREATE TABLE IF NOT EXISTS cli_skill_approvals (
        approval_id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        execution_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        skill_name TEXT NOT NULL,
        version TEXT NOT NULL,
        operation_id TEXT NOT NULL,
        args_hash TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        decided_by TEXT,
        decided_at TEXT,
        expires_at TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_cli_skill_approvals_exec ON cli_skill_approvals(execution_id, status);
      CREATE TABLE IF NOT EXISTS cli_skill_snippets (
        snippet_id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        scope_type TEXT NOT NULL DEFAULT 'tenant',
        scope_id TEXT NOT NULL DEFAULT '',
        name TEXT NOT NULL,
        description TEXT,
        code TEXT NOT NULL,
        input_schema_json TEXT,
        connectors_json TEXT,
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE (tenant_id, name)
      );
      CREATE TABLE IF NOT EXISTS cli_skill_tests (
        test_run_id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        skill_name TEXT NOT NULL,
        version TEXT NOT NULL,
        case_name TEXT NOT NULL,
        status TEXT NOT NULL,
        exit_code INTEGER,
        report_json TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_cli_skill_tests_name ON cli_skill_tests(tenant_id, skill_name, created_at DESC);
      CREATE TABLE IF NOT EXISTS cli_skill_artifacts (
        artifact_id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        execution_id TEXT,
        relative_path TEXT NOT NULL,
        bytes INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );
    `);
    // Additive upgrade for databases created by the earlier WIP migration.
    const ensure = (table: string, column: string, ddl: string) => {
      try {
        this.ensureColumn(table, column, ddl);
      } catch {
        /* table may not exist in exotic/partial schemas */
      }
    };
    ensure("cli_skills", "scope_type", "TEXT NOT NULL DEFAULT 'tenant'");
    ensure("cli_skills", "scope_id", "TEXT NOT NULL DEFAULT ''");
    ensure("cli_skills", "input_schema_json", "TEXT");
    ensure("cli_skills", "output_schema_json", "TEXT");
    ensure("cli_skills", "package_hash", "TEXT NOT NULL DEFAULT ''");
    ensure("cli_skills", "signature", "TEXT");
    ensure("cli_skills", "source_type", "TEXT NOT NULL DEFAULT 'explicit'");
    ensure("cli_skills", "source_meta_json", "TEXT");
    ensure("cli_skills", "test_report_json", "TEXT");
  }

  private migrateUnreadV2(): void {
    this.ensureColumn("room_user_state", "last_read_at", "TEXT");
    this.ensureColumn("notifications", "room_id", "TEXT");
    this.ensureColumn("notifications", "message_id", "TEXT");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS message_reads (
        tenant_id TEXT NOT NULL,
        conversation_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        message_id TEXT NOT NULL,
        read_at TEXT NOT NULL,
        source TEXT NOT NULL DEFAULT 'room_open',
        PRIMARY KEY (tenant_id, user_id, message_id)
      );
      CREATE INDEX IF NOT EXISTS idx_message_reads_room_user
        ON message_reads(tenant_id, user_id, conversation_id, read_at);
      CREATE INDEX IF NOT EXISTS idx_notifications_user_read
        ON notifications(tenant_id, user_id, read_at, status);
      CREATE INDEX IF NOT EXISTS idx_notifications_user_room
        ON notifications(tenant_id, user_id, room_id, read_at);
      CREATE INDEX IF NOT EXISTS idx_notifications_user_message
        ON notifications(tenant_id, user_id, message_id);
    `);
    const baseline = this.db
      .prepare(`SELECT value FROM schema_meta WHERE key = 'migration.unread_v2_baseline'`)
      .get() as { value?: string } | undefined;
    if (baseline?.value === "done") return;
    const ts = this.nowIso;
    this.runInTransaction(() => {
      this.db
        .prepare(
          `INSERT OR IGNORE INTO room_user_state (room_id, tenant_id, user_id, notification_mode, last_read_seq, created_at, updated_at)
           SELECT c.id, c.tenant_id, cm.user_id, 'all',
                  COALESCE((SELECT MAX(e.seq) FROM conversation_events e WHERE e.conversation_id = c.id), 0), ?, ?
           FROM conversation_members cm
           JOIN conversations c ON c.id = cm.conversation_id AND c.tenant_id = cm.tenant_id
           WHERE c.kind = 'group'`,
        )
        .run(ts, ts);
      this.db
        .prepare(
          `INSERT OR IGNORE INTO room_user_state (room_id, tenant_id, user_id, notification_mode, last_read_seq, created_at, updated_at)
           SELECT c.id, c.tenant_id, sm.user_id, 'all',
                  COALESCE((SELECT MAX(e.seq) FROM conversation_events e WHERE e.conversation_id = c.id), 0), ?, ?
           FROM space_members sm
           JOIN conversations c ON c.space_id = sm.space_id AND c.tenant_id = sm.tenant_id
           WHERE c.kind = 'group' AND c.room_visibility = 'space'`,
        )
        .run(ts, ts);
      this.db
        .prepare(`INSERT OR IGNORE INTO schema_meta (key, value, updated_at) VALUES ('migration.unread_v2_baseline', 'done', ?)`)
        .run(ts);
    });
  }

  private migratePushConfigV1(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS push_vapid_keys (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        public_key TEXT NOT NULL,
        private_key TEXT NOT NULL,
        subject TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS push_action_nonces (nonce TEXT PRIMARY KEY, expires_at INTEGER NOT NULL, created_at TEXT NOT NULL);
    `);
  }

  private migrateApiSkillsV1(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS api_skill_versions (
        skill_name TEXT NOT NULL,
        version TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        tool_yaml TEXT NOT NULL,
        skill_md TEXT NOT NULL,
        cases_json TEXT NOT NULL DEFAULT '{}',
        status TEXT NOT NULL DEFAULT 'draft',
        created_by TEXT,
        created_at TEXT NOT NULL,
        PRIMARY KEY (skill_name, version)
      );
      CREATE INDEX IF NOT EXISTS idx_api_skill_versions_active ON api_skill_versions(skill_name, status, created_at DESC);
      CREATE TABLE IF NOT EXISTS api_skill_proposals (
        proposal_id TEXT PRIMARY KEY,
        skill_name TEXT NOT NULL,
        kind TEXT NOT NULL,
        version TEXT NOT NULL,
        draft_json TEXT NOT NULL,
        reason TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        approval_id TEXT,
        tenant_id TEXT NOT NULL DEFAULT '',
        created_by TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_api_skill_proposals_name ON api_skill_proposals(skill_name, status, created_at DESC);
      CREATE TABLE IF NOT EXISTS api_skill_runs (
        run_id TEXT PRIMARY KEY,
        skill_name TEXT NOT NULL,
        version TEXT NOT NULL,
        operation_id TEXT NOT NULL,
        status TEXT NOT NULL,
        http_status INTEGER,
        latency_ms INTEGER NOT NULL DEFAULT 0,
        error_code TEXT,
        tenant_id TEXT NOT NULL DEFAULT '',
        created_by TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_api_skill_runs_name ON api_skill_runs(skill_name, created_at DESC);
      CREATE TABLE IF NOT EXISTS api_skill_captures (
        capture_id TEXT PRIMARY KEY,
        turn_id TEXT NOT NULL,
        tenant_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        call_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_api_skill_captures_turn ON api_skill_captures(turn_id, user_id, created_at ASC);
    `);
    this.ensureColumn("api_skill_proposals", "tenant_id", "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn("api_skill_runs", "tenant_id", "TEXT NOT NULL DEFAULT ''");
  }

  private migratePiPatternsV1(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS agent_requests (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        conversation_id TEXT,
        turn_id TEXT,
        kind TEXT NOT NULL,
        title TEXT NOT NULL,
        body_json TEXT NOT NULL DEFAULT '{}',
        status TEXT NOT NULL DEFAULT 'pending',
        priority TEXT NOT NULL DEFAULT 'P2',
        source TEXT NOT NULL DEFAULT 'agent',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        resolved_at TEXT,
        resolved_by TEXT,
        response_json TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_agent_requests_user_status ON agent_requests(tenant_id, user_id, status, created_at DESC);
      CREATE TABLE IF NOT EXISTS tool_sets (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        workspace_id TEXT,
        name TEXT NOT NULL,
        tools_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_tool_sets_tenant_workspace ON tool_sets(tenant_id, workspace_id);
      CREATE TABLE IF NOT EXISTS tool_switches (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        workspace_id TEXT,
        user_id TEXT,
        tool TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        reason TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_tool_switches_unique ON tool_switches(tenant_id, COALESCE(workspace_id, ''), COALESCE(user_id, ''), tool);
      CREATE TABLE IF NOT EXISTS session_states (
        session_id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        conversation_id TEXT,
        desired_json TEXT NOT NULL DEFAULT '{}',
        observed_json TEXT NOT NULL DEFAULT '{}',
        status TEXT NOT NULL DEFAULT 'idle',
        worker_id TEXT,
        incarnation INTEGER NOT NULL DEFAULT 0,
        report_seq INTEGER NOT NULL DEFAULT 0,
        heartbeat_at TEXT,
        stopped_at TEXT,
        stop_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_session_states_user ON session_states(tenant_id, user_id, status, updated_at DESC);
    `);
  }

  private migrateLiveVoiceV1(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS live_sessions (
        session_id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        conversation_id TEXT,
        transport TEXT NOT NULL,
        protocol_version INTEGER NOT NULL DEFAULT 2,
        status TEXT NOT NULL DEFAULT 'active',
        state_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        last_activity_at TEXT NOT NULL,
        closed_at TEXT,
        close_reason TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_live_sessions_user ON live_sessions(tenant_id, user_id, status, last_activity_at DESC);
      CREATE TABLE IF NOT EXISTS live_session_events (
        session_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        event_id TEXT NOT NULL,
        type TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (session_id, seq)
      );
      CREATE INDEX IF NOT EXISTS idx_live_session_events_session ON live_session_events(session_id, seq);
    `);
  }

  private migrateAgentKernelV1(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS run_graph_runs (
        run_id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        plan_id TEXT NOT NULL,
        plan_hash TEXT,
        workflow_name TEXT,
        graph_json TEXT NOT NULL,
        status TEXT NOT NULL,
        attempt INTEGER NOT NULL DEFAULT 0,
        max_attempts INTEGER NOT NULL DEFAULT 3,
        lease_owner TEXT,
        lease_until TEXT,
        state_json TEXT NOT NULL DEFAULT '{}',
        output_json TEXT,
        error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        completed_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_run_graph_runs_tenant ON run_graph_runs(tenant_id, status, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_run_graph_runs_lease ON run_graph_runs(status, lease_until);
      CREATE TABLE IF NOT EXISTS run_graph_nodes (
        run_id TEXT NOT NULL,
        node_id TEXT NOT NULL,
        status TEXT NOT NULL,
        attempt INTEGER NOT NULL DEFAULT 0,
        input_json TEXT,
        output_json TEXT,
        error TEXT,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (run_id, node_id)
      );
      CREATE INDEX IF NOT EXISTS idx_run_graph_nodes_status ON run_graph_nodes(status, updated_at);
      CREATE TABLE IF NOT EXISTS run_effects (
        effect_id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        run_id TEXT NOT NULL,
        node_id TEXT NOT NULL,
        idempotency_key TEXT NOT NULL,
        tool_name TEXT NOT NULL,
        args_hash TEXT NOT NULL,
        side_effect TEXT NOT NULL,
        status TEXT NOT NULL,
        result_json TEXT,
        error TEXT,
        created_at TEXT NOT NULL,
        committed_at TEXT,
        UNIQUE(tenant_id, idempotency_key)
      );
      CREATE INDEX IF NOT EXISTS idx_run_effects_run ON run_effects(run_id, node_id);
      CREATE TABLE IF NOT EXISTS run_approvals (
        approval_id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        run_id TEXT NOT NULL,
        node_id TEXT NOT NULL,
        plan_hash TEXT NOT NULL,
        action_hash TEXT NOT NULL,
        actor_id TEXT NOT NULL,
        action TEXT NOT NULL,
        reason TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        decided_by TEXT,
        consumed_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_run_approvals_tenant ON run_approvals(tenant_id, status, expires_at);
      CREATE TABLE IF NOT EXISTS kernel_artifacts (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        owner_user_id TEXT,
        kind TEXT NOT NULL,
        mime TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        sha256 TEXT NOT NULL,
        summary TEXT,
        content BLOB NOT NULL,
        metadata_json TEXT,
        created_at TEXT NOT NULL,
        expires_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_kernel_artifacts_tenant ON kernel_artifacts(tenant_id, created_at DESC);
      CREATE TABLE IF NOT EXISTS memory_versions (
        id TEXT PRIMARY KEY,
        memory_id TEXT NOT NULL,
        tenant_id TEXT NOT NULL,
        version INTEGER NOT NULL,
        content TEXT NOT NULL,
        kind TEXT NOT NULL,
        scope TEXT NOT NULL,
        source TEXT NOT NULL,
        status TEXT NOT NULL,
        evidence_json TEXT NOT NULL DEFAULT '[]',
        confidence REAL NOT NULL DEFAULT 0.7,
        created_at TEXT NOT NULL,
        UNIQUE(memory_id, version)
      );
      CREATE INDEX IF NOT EXISTS idx_memory_versions_memory ON memory_versions(memory_id, version);
      CREATE TABLE IF NOT EXISTS kernel_memory_records (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        user_id TEXT,
        conversation_id TEXT,
        room_id TEXT,
        space_id TEXT,
        project_id TEXT,
        scope TEXT NOT NULL,
        kind TEXT NOT NULL,
        content TEXT NOT NULL,
        source TEXT NOT NULL,
        evidence_json TEXT NOT NULL DEFAULT '[]',
        confidence REAL NOT NULL DEFAULT 0.7,
        status TEXT NOT NULL DEFAULT 'candidate',
        version INTEGER NOT NULL DEFAULT 1,
        supersedes TEXT,
        expires_at TEXT,
        memory_key TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_kernel_memory_tenant ON kernel_memory_records(tenant_id, scope, status, updated_at DESC);
    `);
    // V4-03 / D18(A): owner_user_id добавляется идемпотентно; легаси-строки НЕ бэкфиллятся
    // (owner_user_id IS NULL) и видны только owner/admin тенанта.
    this.ensureColumn("kernel_artifacts", "owner_user_id", "TEXT");
    this.ensureColumn("budget_reservations", "run_id", "TEXT");
    this.ensureColumn("budget_reservations", "amount_usd", "REAL NOT NULL DEFAULT 0");
    this.ensureColumn("budget_reservations", "status", "TEXT NOT NULL DEFAULT 'reserved'");
    this.ensureColumn("budget_reservations", "reservation_id", "TEXT");
    this.db.exec(`CREATE INDEX IF NOT EXISTS idx_budget_reservations_run ON budget_reservations(tenant_id, run_id, status, expires_at)`);
  }

  private migrateAuditFixesV1(): void {
    const urlPrimaryKey = this.db.prepare(`PRAGMA table_info(url_fetch_cache)`).all() as Array<{ name?: string; pk?: number }>;
    const urlHashPk = urlPrimaryKey.some((column) => column.name === "url_hash" && Number(column.pk) > 0);
    const tenantPk = urlPrimaryKey.some((column) => column.name === "tenant_id" && Number(column.pk) > 0);
    if (urlHashPk && !tenantPk) {
      const migrateUrlCache = this.db.transaction(() => {
        this.db.exec(`
          ALTER TABLE url_fetch_cache RENAME TO url_fetch_cache_old;
          CREATE TABLE url_fetch_cache (
            url_hash TEXT NOT NULL,
            tenant_id TEXT NOT NULL,
            url TEXT NOT NULL,
            final_url TEXT NOT NULL,
            title TEXT,
            content_md TEXT NOT NULL,
            content_type TEXT,
            bytes INTEGER NOT NULL DEFAULT 0,
            fetched_at TEXT NOT NULL,
            expires_at TEXT,
            PRIMARY KEY (tenant_id, url_hash)
          );
          INSERT OR REPLACE INTO url_fetch_cache (url_hash, tenant_id, url, final_url, title, content_md, content_type, bytes, fetched_at, expires_at)
            SELECT url_hash, tenant_id, url, final_url, title, content_md, content_type, bytes, fetched_at, expires_at FROM url_fetch_cache_old;
          DROP TABLE url_fetch_cache_old;
          CREATE INDEX IF NOT EXISTS idx_url_cache_tenant ON url_fetch_cache(tenant_id, fetched_at DESC);
        `);
      });
      migrateUrlCache();
    }
    this.db.prepare(`INSERT OR IGNORE INTO schema_meta (key, value, updated_at) VALUES ('migration.audit_url_cache_v2', 'done', ?)`).run(this.nowIso);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS permission_profile_bindings (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        profile_id TEXT NOT NULL,
        user_id TEXT,
        room_id TEXT,
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE(tenant_id, profile_id, user_id, room_id)
      );
      CREATE INDEX IF NOT EXISTS idx_permission_profile_bindings_scope
        ON permission_profile_bindings(tenant_id, user_id, room_id, created_at DESC);
    `);
    this.ensureColumn("remote_executor_jobs", "idempotency_key", "TEXT");
    this.ensureColumn("remote_executor_jobs", "attempts", "INTEGER NOT NULL DEFAULT 0");
    this.ensureColumn("remote_executor_jobs", "lease_owner", "TEXT");
    this.ensureColumn("subagent_runs", "prompt", "TEXT");
    this.db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_remote_executor_jobs_idempotency ON remote_executor_jobs(executor_id, idempotency_key) WHERE idempotency_key IS NOT NULL`);
    this.db.prepare(`INSERT OR IGNORE INTO schema_meta (key, value, updated_at) VALUES ('migration.audit_remote_jobs_v2', 'done', ?)`).run(this.nowIso);
    this.ensureColumn("app_approvals", "scope", "TEXT");
    this.ensureColumn("app_approvals", "scope_id", "TEXT");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS approval_grants (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        scope_type TEXT NOT NULL,
        scope_id TEXT NOT NULL,
        tool_name TEXT NOT NULL,
        action_hash TEXT NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT,
        UNIQUE(tenant_id, user_id, scope_type, scope_id, tool_name, action_hash)
      );
      CREATE INDEX IF NOT EXISTS idx_approval_grants_lookup ON approval_grants(tenant_id, user_id, action_hash);
    `);
  }

  private migrateW8WorkspaceToolsV1(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS workspace_tasks (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        title TEXT NOT NULL,
        description TEXT,
        status TEXT NOT NULL DEFAULT 'todo',
        depends_on_json TEXT NOT NULL DEFAULT '[]',
        worktree_path TEXT,
        branch TEXT,
        agent_profile_id TEXT,
        commit_sha TEXT,
        pr_url TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_workspace_tasks_ws ON workspace_tasks(tenant_id, workspace_id, status);
      CREATE TABLE IF NOT EXISTS watch_rules (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        path_glob TEXT NOT NULL DEFAULT '**/*',
        marker TEXT NOT NULL DEFAULT 'AI!',
        enabled INTEGER NOT NULL DEFAULT 1,
        debounce_ms INTEGER NOT NULL DEFAULT 500,
        conversation_id TEXT,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS qa_runs (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        skill TEXT NOT NULL DEFAULT 'qa',
        target TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'queued',
        args_json TEXT NOT NULL DEFAULT '{}',
        result_json TEXT,
        artifacts_json TEXT NOT NULL DEFAULT '[]',
        error_message TEXT,
        approval_id TEXT,
        created_at TEXT NOT NULL,
        finished_at TEXT
      );
    `);
    this.db.prepare(`INSERT OR IGNORE INTO schema_meta (key, value, updated_at) VALUES ('migration.w8_workspace_tools_v1', 'done', ?)`).run(this.nowIso);
  }

  private migrateW7ConnectorsMemoryV1(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS connector_threads (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        channel TEXT NOT NULL,
        external_thread_id TEXT NOT NULL,
        conversation_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(tenant_id, channel, external_thread_id)
      );
      CREATE TABLE IF NOT EXISTS connector_sender_rules (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        channel TEXT NOT NULL,
        external_user_id TEXT NOT NULL,
        action TEXT NOT NULL DEFAULT 'deny',
        created_at TEXT NOT NULL,
        UNIQUE(tenant_id, channel, external_user_id)
      );
      CREATE TABLE IF NOT EXISTS connector_webhook_events (
        channel TEXT NOT NULL,
        event_id TEXT NOT NULL,
        tenant_id TEXT NOT NULL,
        received_at TEXT NOT NULL,
        PRIMARY KEY(channel, event_id)
      );
      CREATE TABLE IF NOT EXISTS episodic_memories (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        conversation_id TEXT,
        source_turn_id TEXT,
        source_message_id TEXT,
        kind TEXT NOT NULL DEFAULT 'fact',
        title TEXT NOT NULL,
        summary TEXT NOT NULL,
        facts_json TEXT NOT NULL DEFAULT '[]',
        citations_json TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL DEFAULT 'candidate',
        importance REAL NOT NULL DEFAULT 0.5,
        confidence REAL NOT NULL DEFAULT 0.7,
        usage_count INTEGER NOT NULL DEFAULT 0,
        last_used_at TEXT,
        content_hash TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(tenant_id, user_id, content_hash)
      );
      CREATE INDEX IF NOT EXISTS idx_episodic_tenant_user ON episodic_memories(tenant_id, user_id, status, updated_at DESC);
      CREATE VIRTUAL TABLE IF NOT EXISTS episodic_memory_fts USING fts5(memory_id UNINDEXED, title, summary, facts_text);
      CREATE TABLE IF NOT EXISTS memory_consolidation_runs (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        user_id TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'running',
        stats_json TEXT NOT NULL DEFAULT '{}',
        error_message TEXT,
        started_at TEXT NOT NULL,
        finished_at TEXT
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_memory_consolidation_running ON memory_consolidation_runs(tenant_id, user_id) WHERE status = 'running';
    `);
    this.db.prepare(`INSERT OR IGNORE INTO schema_meta (key, value, updated_at) VALUES ('migration.w7_connectors_memory_v1', 'done', ?)`).run(this.nowIso);
  }

  private migrateW6IntegrationV1(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS url_fetch_cache (
        url_hash TEXT NOT NULL,
        tenant_id TEXT NOT NULL,
        url TEXT NOT NULL,
        final_url TEXT NOT NULL,
        title TEXT,
        content_md TEXT NOT NULL,
        content_type TEXT,
        bytes INTEGER NOT NULL DEFAULT 0,
        fetched_at TEXT NOT NULL,
        expires_at TEXT,
        PRIMARY KEY (tenant_id, url_hash)
      );
      CREATE INDEX IF NOT EXISTS idx_url_cache_tenant ON url_fetch_cache(tenant_id, fetched_at DESC);
      CREATE TABLE IF NOT EXISTS acp_backends (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        name TEXT NOT NULL,
        command TEXT NOT NULL,
        args_json TEXT NOT NULL DEFAULT '[]',
        env_refs_json TEXT NOT NULL DEFAULT '{}',
        cwd TEXT,
        enabled INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL DEFAULT 'unknown',
        capabilities_json TEXT NOT NULL DEFAULT '{}',
        last_health_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(tenant_id, name)
      );
      CREATE TABLE IF NOT EXISTS acp_sessions (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        conversation_id TEXT,
        backend_id TEXT NOT NULL,
        external_session_id TEXT,
        status TEXT NOT NULL DEFAULT 'starting',
        cursor_seq INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        created_at TEXT NOT NULL,
        ended_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_acp_sessions_user ON acp_sessions(tenant_id, user_id, created_at DESC);
      CREATE TABLE IF NOT EXISTS remote_executors (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        name TEXT NOT NULL,
        endpoint TEXT NOT NULL,
        public_key TEXT,
        status TEXT NOT NULL DEFAULT 'active',
        capabilities_json TEXT NOT NULL DEFAULT '{}',
        last_seen_at TEXT,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS remote_executor_jobs (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        executor_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'exec',
        command_json TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'queued',
        lease_until TEXT,
        result_json TEXT,
        error_message TEXT,
        created_at TEXT NOT NULL,
        started_at TEXT,
        finished_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_remote_executor_jobs_claim ON remote_executor_jobs(executor_id, status, created_at);
    `);
    this.ensureColumn("remote_executors", "token_hash", "TEXT");
    this.db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_remote_executors_token ON remote_executors(token_hash) WHERE token_hash IS NOT NULL`);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS subagent_runs (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        parent_turn_id TEXT,
        conversation_id TEXT,
        role TEXT NOT NULL DEFAULT 'assistant',
        status TEXT NOT NULL DEFAULT 'queued',
        depth INTEGER NOT NULL DEFAULT 0,
        max_turns INTEGER NOT NULL DEFAULT 10,
        timeout_ms INTEGER NOT NULL DEFAULT 120000,
        max_budget_usd REAL,
        allowed_tools_json TEXT NOT NULL DEFAULT '[]',
        result_summary TEXT,
        error_message TEXT,
        created_at TEXT NOT NULL,
        started_at TEXT,
        finished_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_subagent_runs_user ON subagent_runs(tenant_id, user_id, created_at DESC);
      CREATE TABLE IF NOT EXISTS agent_teams (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        conversation_id TEXT,
        name TEXT NOT NULL,
        coordinator TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS team_tasks (
        id TEXT PRIMARY KEY,
        team_id TEXT NOT NULL,
        title TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        assigned_to TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS agent_mailbox (
        id TEXT PRIMARY KEY,
        team_id TEXT NOT NULL,
        from_agent TEXT NOT NULL,
        to_agent TEXT NOT NULL,
        body TEXT NOT NULL,
        read_at TEXT,
        created_at TEXT NOT NULL
      );
    `);
    this.db.prepare(`INSERT OR IGNORE INTO schema_meta (key, value, updated_at) VALUES ('migration.w6_integration_v1', 'done', ?)`).run(this.nowIso);
  }

  private migrateW5GovernanceV1(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS plugins (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        name TEXT NOT NULL,
        version TEXT NOT NULL,
        source TEXT NOT NULL,
        source_ref TEXT,
        manifest_json TEXT NOT NULL,
        capabilities_json TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL DEFAULT 'enabled',
        checksum TEXT,
        installed_by TEXT NOT NULL,
        installed_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(tenant_id, name)
      );
      CREATE TABLE IF NOT EXISTS plugin_settings (
        tenant_id TEXT NOT NULL,
        scope_type TEXT NOT NULL,
        scope_id TEXT NOT NULL,
        plugin_name TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL,
        PRIMARY KEY(tenant_id, scope_type, scope_id, plugin_name)
      );
      CREATE TABLE IF NOT EXISTS permission_profiles (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        name TEXT NOT NULL,
        mode TEXT NOT NULL DEFAULT 'smart',
        rules_json TEXT NOT NULL DEFAULT '{}',
        max_risk_auto TEXT NOT NULL DEFAULT 'low',
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(tenant_id, name)
      );
      CREATE TABLE IF NOT EXISTS tool_permission_rules (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        profile_id TEXT NOT NULL,
        tool_name TEXT NOT NULL,
        action TEXT NOT NULL,
        constraints_json TEXT,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS guardian_reviews (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        approval_id TEXT NOT NULL,
        mode TEXT NOT NULL,
        decision TEXT NOT NULL,
        confidence REAL NOT NULL DEFAULT 0,
        reason TEXT,
        cost_usd REAL NOT NULL DEFAULT 0,
        latency_ms INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_guardian_reviews_approval ON guardian_reviews(tenant_id, approval_id, created_at DESC);
    `);
    this.db.prepare(`INSERT OR IGNORE INTO schema_meta (key, value, updated_at) VALUES ('migration.w5_governance_v1', 'done', ?)`).run(this.nowIso);
  }

  private migrateW4AutomationV1(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS hook_definitions (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        scope_type TEXT NOT NULL DEFAULT 'tenant',
        scope_id TEXT,
        name TEXT NOT NULL,
        event TEXT NOT NULL,
        matcher TEXT,
        handler_type TEXT NOT NULL DEFAULT 'builtin',
        handler_json TEXT NOT NULL,
        timeout_ms INTEGER NOT NULL DEFAULT 5000,
        on_failure TEXT NOT NULL DEFAULT 'allow',
        enabled INTEGER NOT NULL DEFAULT 1,
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_hooks_event ON hook_definitions(tenant_id, event, enabled);
      CREATE TABLE IF NOT EXISTS hook_invocations (
        id TEXT PRIMARY KEY,
        hook_id TEXT NOT NULL,
        tenant_id TEXT NOT NULL,
        event TEXT NOT NULL,
        decision TEXT NOT NULL,
        duration_ms INTEGER NOT NULL DEFAULT 0,
        error_message TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_hook_invocations ON hook_invocations(tenant_id, hook_id, created_at DESC);
      CREATE TABLE IF NOT EXISTS automations (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        conversation_id TEXT,
        name TEXT NOT NULL,
        description TEXT,
        trigger_type TEXT NOT NULL DEFAULT 'manual',
        trigger_json TEXT NOT NULL DEFAULT '{}',
        recipe_json TEXT NOT NULL,
        timezone TEXT NOT NULL DEFAULT 'Europe/Moscow',
        mode TEXT NOT NULL DEFAULT 'exclusive',
        max_budget_usd REAL,
        max_iterations INTEGER NOT NULL DEFAULT 20,
        enabled INTEGER NOT NULL DEFAULT 1,
        next_run_at TEXT,
        version INTEGER NOT NULL DEFAULT 1,
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_automations_due ON automations(enabled, next_run_at);
      CREATE TABLE IF NOT EXISTS automation_runs (
        id TEXT PRIMARY KEY,
        automation_id TEXT NOT NULL,
        tenant_id TEXT NOT NULL,
        status TEXT NOT NULL,
        trigger_source TEXT NOT NULL,
        input_json TEXT NOT NULL DEFAULT '{}',
        output_json TEXT,
        error_message TEXT,
        turn_id TEXT,
        cost_usd REAL NOT NULL DEFAULT 0,
        tokens INTEGER NOT NULL DEFAULT 0,
        started_at TEXT,
        finished_at TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_automation_runs_auto ON automation_runs(automation_id, created_at DESC);
      CREATE TABLE IF NOT EXISTS automation_steps (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        step_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        status TEXT NOT NULL,
        input_json TEXT NOT NULL DEFAULT '{}',
        output_json TEXT,
        error_message TEXT,
        started_at TEXT,
        finished_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_automation_steps_run ON automation_steps(run_id);
      CREATE TABLE IF NOT EXISTS automation_webhook_keys (
        id TEXT PRIMARY KEY,
        automation_id TEXT NOT NULL,
        tenant_id TEXT NOT NULL,
        secret_ref TEXT NOT NULL,
        created_at TEXT NOT NULL,
        revoked_at TEXT
      );
      CREATE TABLE IF NOT EXISTS automation_webhook_events (
        automation_id TEXT NOT NULL,
        event_id TEXT NOT NULL,
        tenant_id TEXT NOT NULL,
        received_at TEXT NOT NULL,
        PRIMARY KEY(automation_id, event_id)
      );
      CREATE TABLE IF NOT EXISTS automation_kv (
        automation_id TEXT NOT NULL,
        key TEXT NOT NULL,
        value_json TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY(automation_id, key)
      );
      CREATE TABLE IF NOT EXISTS goals (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        conversation_id TEXT,
        workspace_id TEXT,
        title TEXT NOT NULL,
        objective TEXT NOT NULL,
        definition_of_done TEXT,
        status TEXT NOT NULL DEFAULT 'active',
        max_tokens INTEGER,
        max_cost_usd REAL,
        max_steps INTEGER NOT NULL DEFAULT 20,
        no_progress_limit INTEGER NOT NULL DEFAULT 3,
        no_progress_count INTEGER NOT NULL DEFAULT 0,
        tokens_used INTEGER NOT NULL DEFAULT 0,
        cost_usd REAL NOT NULL DEFAULT 0,
        next_wake_at TEXT,
        revision INTEGER NOT NULL DEFAULT 1,
        last_error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        completed_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_goals_user ON goals(tenant_id, user_id, status, updated_at DESC);
      CREATE TABLE IF NOT EXISTS goal_steps (
        id TEXT PRIMARY KEY,
        goal_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        title TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        evidence_json TEXT,
        tokens_used INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        completed_at TEXT,
        UNIQUE(goal_id, seq)
      );
    `);
    this.db.prepare(`INSERT OR IGNORE INTO schema_meta (key, value, updated_at) VALUES ('migration.w4_automation_v1', 'done', ?)`).run(this.nowIso);
  }

  private migrateW3ContextV1(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS context_compactions (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        user_id TEXT,
        conversation_id TEXT NOT NULL,
        turn_id TEXT,
        strategy TEXT NOT NULL,
        reason TEXT NOT NULL,
        before_tokens INTEGER NOT NULL DEFAULT 0,
        after_tokens INTEGER NOT NULL DEFAULT 0,
        summary_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_context_compactions_conv ON context_compactions(tenant_id, conversation_id, created_at DESC);
      CREATE TABLE IF NOT EXISTS workspace_repo_maps (
        workspace_id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        root_hash TEXT NOT NULL,
        budget_tokens INTEGER NOT NULL,
        map_text TEXT NOT NULL,
        files_json TEXT NOT NULL DEFAULT '[]',
        generated_at TEXT NOT NULL,
        expires_at TEXT
      );
      CREATE TABLE IF NOT EXISTS workspace_context_pins (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        path TEXT NOT NULL,
        mode TEXT NOT NULL DEFAULT 'read_only',
        label TEXT,
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE(tenant_id, workspace_id, path)
      );
      CREATE INDEX IF NOT EXISTS idx_workspace_pins ON workspace_context_pins(tenant_id, workspace_id);
      CREATE TABLE IF NOT EXISTS workspace_verify_configs (
        workspace_id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        lint_json TEXT NOT NULL DEFAULT '[]',
        test_json TEXT NOT NULL DEFAULT '[]',
        timeout_ms INTEGER NOT NULL DEFAULT 60000,
        enabled INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS conversation_workspace_bindings (
        conversation_id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        updated_by TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_conv_workspace_tenant ON conversation_workspace_bindings(tenant_id, workspace_id);
    `);
    this.ensureColumn("conversation_tool_packs", "deferred_json", "TEXT NOT NULL DEFAULT '[]'");
    this.db.prepare(`INSERT OR IGNORE INTO schema_meta (key, value, updated_at) VALUES ('migration.w3_context_v1', 'done', ?)`).run(this.nowIso);
  }

  private migrateW2WorkspaceV1(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS workspace_checkpoints (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        conversation_id TEXT,
        turn_id TEXT,
        workspace_id TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'files',
        git_ref TEXT NOT NULL,
        index_scratch TEXT,
        manifest_json TEXT NOT NULL DEFAULT '[]',
        task_snapshot_json TEXT,
        file_count INTEGER NOT NULL DEFAULT 0,
        size_bytes INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        expires_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_workspace_checkpoints_tenant ON workspace_checkpoints(tenant_id, workspace_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_workspace_checkpoints_conversation ON workspace_checkpoints(tenant_id, conversation_id, created_at DESC);
      CREATE TABLE IF NOT EXISTS workspace_restores (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        checkpoint_id TEXT NOT NULL,
        mode TEXT NOT NULL,
        status TEXT NOT NULL,
        files_restored INTEGER NOT NULL DEFAULT 0,
        error TEXT,
        created_at TEXT NOT NULL,
        finished_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_workspace_restores_tenant ON workspace_restores(tenant_id, created_at DESC);
      CREATE TABLE IF NOT EXISTS plan_artifacts (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        conversation_id TEXT NOT NULL,
        turn_id TEXT,
        title TEXT NOT NULL,
        goal TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending_approval',
        steps_json TEXT NOT NULL DEFAULT '[]',
        risks_json TEXT NOT NULL DEFAULT '[]',
        approval_id TEXT,
        approved_by TEXT,
        approved_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_plan_artifacts_conversation ON plan_artifacts(tenant_id, conversation_id, created_at DESC);
      CREATE TABLE IF NOT EXISTS agent_profiles (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        space_id TEXT,
        room_id TEXT,
        name TEXT NOT NULL,
        description TEXT,
        instructions TEXT NOT NULL,
        model_role TEXT NOT NULL DEFAULT 'main',
        allowed_tools_json TEXT,
        max_turns INTEGER,
        max_budget_usd REAL,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_agent_profiles_tenant ON agent_profiles(tenant_id, enabled, updated_at DESC);
      CREATE TABLE IF NOT EXISTS eval_runs (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        suite TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'running',
        commit_sha TEXT,
        model TEXT,
        metrics_json TEXT NOT NULL DEFAULT '{}',
        cost_usd REAL NOT NULL DEFAULT 0,
        started_at TEXT NOT NULL,
        finished_at TEXT,
        error TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_eval_runs_tenant ON eval_runs(tenant_id, started_at DESC);
      CREATE TABLE IF NOT EXISTS eval_results (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id TEXT NOT NULL,
        case_id TEXT NOT NULL,
        category TEXT,
        status TEXT NOT NULL,
        score REAL,
        details_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_eval_results_run ON eval_results(run_id, case_id);
    `);
    this.ensureColumn("turns", "operation_mode", "TEXT NOT NULL DEFAULT 'act'");
    this.ensureColumn("turns", "plan_id", "TEXT");
    this.ensureColumn("turns", "agent_profile_id", "TEXT");
    this.ensureColumn("messages", "restored_from_checkpoint_id", "TEXT");
    this.ensureColumn("room_agent_profiles", "agent_profile_id", "TEXT");
    this.ensureColumn("room_agent_profiles", "persona_name", "TEXT");
    this.ensureColumn("room_agent_profiles", "persona_avatar", "TEXT");
    this.ensureColumn("room_agent_profiles", "persona_color", "TEXT");
    this.ensureColumn("room_agent_profiles", "persona_icon", "TEXT");
    this.ensureColumn("room_agent_profiles", "persona_public", "INTEGER NOT NULL DEFAULT 0");
    this.ensureColumn("skill_registry", "triggers_json", "TEXT");
    this.ensureColumn("skill_registry", "resources_json", "TEXT");
    this.ensureColumn("skill_registry", "body_sha256", "TEXT");
    this.ensureColumn("skill_registry", "metadata_hash", "TEXT");
    this.ensureColumn("skill_registry", "last_indexed_at", "TEXT");
    this.db.prepare(`INSERT OR IGNORE INTO schema_meta (key, value, updated_at) VALUES ('migration.w2_workspace_v1', 'done', ?)`).run(this.nowIso);
  }

  private migrateW1SecurityV1(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS runtime_profiles (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        name TEXT NOT NULL,
        policy_json TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_by TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(tenant_id, name)
      );
      CREATE INDEX IF NOT EXISTS idx_runtime_profiles_tenant ON runtime_profiles(tenant_id, enabled, updated_at DESC);
      CREATE TABLE IF NOT EXISTS runtime_instances (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        conversation_id TEXT,
        workspace_id TEXT,
        profile_id TEXT NOT NULL,
        backend TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        work_dir TEXT NOT NULL,
        created_at TEXT NOT NULL,
        last_used_at TEXT NOT NULL,
        released_at TEXT,
        error TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_runtime_instances_tenant ON runtime_instances(tenant_id, user_id, status, last_used_at DESC);
      CREATE TABLE IF NOT EXISTS sandbox_violations (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        runtime_id TEXT,
        user_id TEXT,
        kind TEXT NOT NULL,
        path TEXT,
        detail TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_sandbox_violations_tenant ON sandbox_violations(tenant_id, created_at DESC);
      CREATE TABLE IF NOT EXISTS exec_policy_sets (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        name TEXT NOT NULL,
        scope_type TEXT NOT NULL DEFAULT 'tenant',
        scope_id TEXT,
        version INTEGER NOT NULL DEFAULT 1,
        rules_json TEXT NOT NULL,
        checksum TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_by TEXT NOT NULL,
        updated_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(tenant_id, name, version)
      );
      CREATE INDEX IF NOT EXISTS idx_exec_policy_sets_scope ON exec_policy_sets(tenant_id, scope_type, scope_id, enabled, version DESC);
      CREATE TABLE IF NOT EXISTS exec_policy_evaluations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        tenant_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        turn_id TEXT,
        tool_name TEXT,
        command_hash TEXT NOT NULL,
        executable TEXT,
        decision TEXT NOT NULL,
        risk REAL NOT NULL DEFAULT 0,
        rule_ids_json TEXT NOT NULL DEFAULT '[]',
        policy_set_id TEXT,
        reason TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_exec_policy_eval_tenant ON exec_policy_evaluations(tenant_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_exec_policy_eval_turn ON exec_policy_evaluations(turn_id, created_at);
      CREATE TABLE IF NOT EXISTS provider_cache_policies (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        provider_kind TEXT NOT NULL,
        model_pattern TEXT NOT NULL DEFAULT '*',
        policy_json TEXT NOT NULL,
        version INTEGER NOT NULL DEFAULT 1,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(tenant_id, provider_kind, model_pattern, version)
      );
      CREATE INDEX IF NOT EXISTS idx_provider_cache_policies ON provider_cache_policies(tenant_id, provider_kind, enabled, version DESC);
    `);
    this.ensureColumn("provider_usage", "cache_read_tokens", "INTEGER");
    this.ensureColumn("provider_usage", "cache_write_tokens", "INTEGER");
    this.ensureColumn("provider_usage", "cache_policy_version", "TEXT");
    this.ensureColumn("provider_usage", "cache_estimated", "INTEGER");
    this.db.prepare(
      `INSERT OR IGNORE INTO schema_meta (key, value, updated_at) VALUES ('migration.w1_security_v1', 'done', ?)`,
    ).run(this.nowIso);
  }

  private migrateRoomAccessV1(): void {
    const adminMigrated = this.db.prepare(`SELECT value FROM schema_meta WHERE key = 'migration.spaces_admin_sees_all_v1'`).get() as { value?: string } | undefined;
    if (adminMigrated?.value !== "done") {
      this.db.transaction(() => {
        const rows = this.db.prepare(`SELECT id, settings_json FROM spaces`).all() as Array<{ id?: string; settings_json?: string }>;
        const update = this.db.prepare(`UPDATE spaces SET admin_sees_all = ? WHERE id = ?`);
        for (const row of rows) {
          const id = String(row.id ?? "");
          if (!id) continue;
          const settings = parseJson<Record<string, unknown>>(String(row.settings_json ?? "{}"), {});
          update.run(settings.adminSeesAll === true ? 1 : 0, id);
        }
        this.db.prepare(`INSERT INTO schema_meta (key, value, updated_at) VALUES ('migration.spaces_admin_sees_all_v1', 'done', ?) ON CONFLICT(key) DO UPDATE SET value = 'done', updated_at = excluded.updated_at`).run(this.nowIso);
      }).immediate();
    }
    const eventsMigrated = this.db.prepare(`SELECT value FROM schema_meta WHERE key = 'migration.conversation_events_message_id_v1'`).get() as { value?: string } | undefined;
    if (eventsMigrated?.value !== "done") {
      this.db.transaction(() => {
        const rows = this.db.prepare(`SELECT id, payload_json FROM conversation_events WHERE type = 'message.created' AND (message_id IS NULL OR message_id = '')`).all() as Array<{ id?: number; payload_json?: string }>;
        const update = this.db.prepare(`UPDATE conversation_events SET message_id = ? WHERE id = ?`);
        for (const row of rows) {
          const payload = parseJson<Record<string, unknown>>(String(row.payload_json ?? "{}"), {});
          if (typeof payload.messageId === "string" && payload.messageId) update.run(payload.messageId, Number(row.id));
        }
        this.db.prepare(`INSERT INTO schema_meta (key, value, updated_at) VALUES ('migration.conversation_events_message_id_v1', 'done', ?) ON CONFLICT(key) DO UPDATE SET value = 'done', updated_at = excluded.updated_at`).run(this.nowIso);
      }).immediate();
    }
  }

  private ensureColumn(table: string, column: string, definition: string): void {
    const cols = this.db.pragma(`table_info(${table})`) as Array<{ name?: string }>;
    if (cols.some((c) => c.name === column)) return;
    try {
      this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    } catch (error) {
      // FU-COF-02: агент и API делят один файл БД и стартуют одновременно —
      // гонка check-then-ALTER даёт "duplicate column name"; колонка уже добавлена
      // другим процессом, поэтому это не ошибка.
      const message = error instanceof Error ? error.message : String(error);
      if (!/duplicate column name/i.test(message)) throw error;
    }
  }

  private migrateRoomsV1(): void {
    const tx = this.db.transaction(() => {
      const tenants = this.db
        .prepare(
          `SELECT id FROM tenants
           UNION SELECT DISTINCT tenant_id FROM users
           UNION SELECT DISTINCT tenant_id FROM conversations`,
        )
        .all() as Array<{ id?: string }>;
      for (const row of tenants) {
        const tenantId = String(row.id ?? "");
        if (!tenantId) continue;
        const space = this.ensureDefaultSpaceForTenant(tenantId);
        if (!space) continue;
        this.db
          .prepare(
            `UPDATE conversations SET
               space_id = ?,
               room_type = CASE WHEN room_type IS NULL OR room_type = '' THEN 'group' ELSE room_type END,
               room_visibility = CASE
                 WHEN room_key IS NOT NULL AND room_key != '' THEN 'space'
                 WHEN visibility = 'shared' THEN 'space'
                 WHEN room_visibility IS NULL OR room_visibility = '' OR room_visibility = 'members' THEN 'members'
                 ELSE room_visibility END,
               posting_mode = CASE
                 WHEN announcements_only = 1 THEN 'owners_only'
                 WHEN posting_mode IS NULL OR posting_mode = '' THEN 'all_members'
                 ELSE posting_mode END,
               archived_at = COALESCE(archived_at, CASE WHEN archived = 1 THEN updated_at ELSE NULL END),
               created_by = COALESCE(created_by, user_id)
             WHERE tenant_id = ? AND kind = 'group' AND (space_id IS NULL OR space_id = '')`,
          )
          .run(space.id, tenantId);
        this.db
          .prepare(
            `UPDATE conversations SET archived_at = updated_at
             WHERE tenant_id = ? AND kind = 'group' AND archived = 1 AND archived_at IS NULL`,
          )
          .run(tenantId);
        const groupRooms = this.db
          .prepare(`SELECT id, user_id, created_by FROM conversations WHERE tenant_id = ? AND kind = 'group'`)
          .all(tenantId) as Array<{ id?: string; user_id?: string; created_by?: string }>;
        for (const room of groupRooms) {
          const roomId = String(room.id ?? "");
          if (!roomId) continue;
          const owner = this.db
            .prepare(`SELECT 1 AS ok FROM conversation_members WHERE conversation_id = ? AND role = 'owner' LIMIT 1`)
            .get(roomId) as { ok?: number } | undefined;
          if (!owner) {
            const ownerId = String(room.created_by || room.user_id || "");
            if (ownerId) {
              this.db
                .prepare(
                  `INSERT INTO conversation_members (conversation_id, tenant_id, user_id, role, created_at)
                   VALUES (?, ?, ?, 'owner', ?)
                   ON CONFLICT(conversation_id, user_id) DO UPDATE SET role = 'owner'`,
                )
                .run(roomId, tenantId, ownerId, this.nowIso);
            }
          }
        }
      }
      this.db.exec(
        `UPDATE messages SET author_type = CASE
           WHEN role = 'assistant' THEN 'assistant'
           WHEN role = 'system' THEN 'system'
           WHEN role = 'tool' THEN 'tool'
           WHEN author_type IS NULL OR author_type = '' THEN 'user'
           ELSE author_type END`,
      );
      const replies = this.db
        .prepare(
          `SELECT id, conversation_id, reply_to_message_id, thread_root_id
           FROM messages
           WHERE reply_to_message_id IS NOT NULL AND (thread_root_id IS NULL OR thread_root_id = '')`,
        )
        .all() as Array<{ id?: string; conversation_id?: string; reply_to_message_id?: string }>;
      const byId = new Map<string, { id: string; conversationId: string; replyTo?: string }>();
      for (const row of replies) {
        byId.set(String(row.id), {
          id: String(row.id),
          conversationId: String(row.conversation_id),
          ...(row.reply_to_message_id ? { replyTo: String(row.reply_to_message_id) } : {}),
        });
      }
      for (const row of replies) {
        const startId = String(row.id ?? "");
        const conversationId = String(row.conversation_id ?? "");
        let current: string | undefined = String(row.reply_to_message_id ?? "");
        const seen = new Set<string>([startId]);
        let rootId: string | null = null;
        while (current) {
          if (seen.has(current)) {
            rootId = null;
            break;
          }
          seen.add(current);
          const node: { id: string; conversationId: string; replyTo?: string } | undefined = byId.get(current) ?? (() => {
            const dbRow = this.db
              .prepare(`SELECT id, conversation_id, reply_to_message_id FROM messages WHERE id = ?`)
              .get(current) as { id?: string; conversation_id?: string; reply_to_message_id?: string } | undefined;
            return dbRow
              ? {
                  id: String(dbRow.id),
                  conversationId: String(dbRow.conversation_id),
                  ...(dbRow.reply_to_message_id ? { replyTo: String(dbRow.reply_to_message_id) } : {}),
                }
              : undefined;
          })();
          if (!node || node.conversationId !== conversationId) {
            rootId = null;
            break;
          }
          if (!node.replyTo) {
            rootId = node.id;
            break;
          }
          current = node.replyTo;
        }
        if (rootId && rootId !== startId) {
          this.db.prepare(`UPDATE messages SET thread_root_id = ? WHERE id = ?`).run(rootId, startId);
        }
      }
      this.db
        .prepare(
          `INSERT INTO schema_meta (key, value, updated_at) VALUES ('migration.rooms_spaces_v1', 'done', ?)
           ON CONFLICT(key) DO UPDATE SET value = 'done', updated_at = excluded.updated_at`,
        )
        .run(this.nowIso);
    });
    tx.immediate();
  }

  private mapSpaceRole(role: string): SpaceRole {
    if (role === "owner") return "space_owner";
    if (role === "admin") return "space_admin";
    if (role === "viewer") return "viewer";
    return "member";
  }

  /** Idempotently create the default space for a tenant and add every tenant user to it. */
  ensureDefaultSpaceForTenant(tenantId: string): Space | null {
    const users = this.db
      .prepare(`SELECT id, role, display_name, telegram_id FROM users WHERE tenant_id = ? ORDER BY created_at ASC`)
      .all(tenantId) as Array<{ id?: string; role?: string }>;
    if (users.length === 0) return null;
    const owner = users.find((u) => u.role === "owner") ?? users[0]!;
    const spaceId = `sp_${tenantId}`;
    const ts = this.nowIso;
    this.db
      .prepare(
        `INSERT OR IGNORE INTO spaces (id, tenant_id, name, kind, icon, created_by, settings_json, created_at, updated_at)
         VALUES (?, ?, 'Основное', 'business', '🏠', ?, '{"adminSeesAll":false}', ?, ?)`,
      )
      .run(spaceId, tenantId, String(owner.id ?? ""), ts, ts);
    for (const user of users) {
      this.db
        .prepare(
          `INSERT OR IGNORE INTO space_members (space_id, tenant_id, user_id, role, added_by, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(spaceId, tenantId, String(user.id), this.mapSpaceRole(String(user.role ?? "member")), String(owner.id ?? ""), ts);
    }
    return this.getSpace(spaceId, tenantId);
  }

  runInTransaction<T>(fn: () => T): T {
    const outer = this.transactionDepth === 0;
    this.transactionDepth++;
    try {
      // STR-2: BEGIN IMMEDIATE — берём write-lock сразу, а не по первому INSERT.
      // Deferred-транзакция с чтением до записи падает с SQLITE_BUSY_SNAPSHOT,
      // если другая подключённая процесса успела закоммитить (agent + API на одном файле).
      const result = this.db.transaction(fn).immediate();
      this.transactionDepth--;
      if (outer && this.transactionDepth === 0) {
        const conversationIds = [...this.pendingConversationEventIds];
        const turnIds = [...this.pendingTurnEventIds];
        this.pendingConversationEventIds.clear();
        this.pendingTurnEventIds.clear();
        for (const conversationId of conversationIds) this.notify(this.conversationEventListeners, conversationId);
        for (const turnId of turnIds) this.notify(this.turnEventListeners, turnId);
      }
      return result;
    } catch (error) {
      this.transactionDepth--;
      if (this.transactionDepth === 0) {
        this.pendingConversationEventIds.clear();
        this.pendingTurnEventIds.clear();
      }
      throw error;
    }
  }

  healthCheck(): { ok: boolean; quickCheck?: string; error?: string } {
    try {
      const quick = this.db.pragma("quick_check", { simple: true }) as unknown;
      this.db.prepare("SELECT 1 AS ok").get();
      return { ok: quick === "ok", ...(typeof quick === "string" ? { quickCheck: quick } : {}) };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : "db_error" };
    }
  }

  close(): void {
    this.db.close();
  }

  private get nowIso(): string {
    return nowIso(this.now);
  }

  // ---------- users/tenants ----------
  ensureOwner(telegramId: string, displayName = "Owner"): User {
    const ts = this.nowIso;
    this.db
      .prepare(`INSERT OR IGNORE INTO tenants (id, name, plan, status, created_at) VALUES (?, ?, 'free', 'active', ?)`)
      .run(DEFAULT_TENANT_ID, "Default", ts);
    const existing = this.getUserByTelegramId(telegramId);
    if (existing) return existing;
    const id = shortId("u");
    this.db
      .prepare(
        `INSERT INTO users (id, tenant_id, telegram_id, display_name, role, timezone, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'owner', ?, ?, ?)`,
      )
      .run(id, DEFAULT_TENANT_ID, telegramId, displayName, process.env.GRIHA_TZ || DEFAULT_TIMEZONE, ts, ts);
    this.ensureDefaultSpaceForTenant(DEFAULT_TENANT_ID);
    return this.getUser(id)!;
  }

  createUser(input: { tenantId?: string; telegramId?: string; displayName?: string; role: User["role"] }): User {
    const ts = this.nowIso;
    const tenantId = input.tenantId ?? DEFAULT_TENANT_ID;
    this.db
      .prepare(`INSERT OR IGNORE INTO tenants (id, name, plan, status, created_at) VALUES (?, ?, 'free', 'active', ?)`)
      .run(tenantId, tenantId, ts);
    const id = shortId("u");
    this.db
      .prepare(
        `INSERT INTO users (id, tenant_id, telegram_id, display_name, role, timezone, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        tenantId,
        input.telegramId ?? null,
        input.displayName ?? null,
        input.role,
        process.env.GRIHA_TZ || DEFAULT_TIMEZONE,
        ts,
        ts,
      );
    this.applyDefaultEmployeeBudget(id, input.role);
    this.ensureDefaultSpaceForTenant(tenantId);
    return this.getUser(id)!;
  }

  registerTenantOwner(telegramId: string, displayName = "User"): User {
    const existing = this.getUserByTelegramId(telegramId);
    if (existing) return existing;
    const ts = this.nowIso;
    const tenantId = shortId("t");
    this.db.prepare(
      `INSERT INTO tenants (id, name, plan, status, created_at) VALUES (?, ?, 'free', 'active', ?)`,
    ).run(tenantId, displayName || telegramId, ts);
    const id = shortId("u");
    this.db.prepare(
      `INSERT INTO users (id, tenant_id, telegram_id, display_name, role, timezone, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'owner', ?, ?, ?)`,
    ).run(id, tenantId, telegramId, displayName || "User", process.env.GRIHA_TZ || DEFAULT_TIMEZONE, ts, ts);
    this.ensureDefaultSpaceForTenant(tenantId);
    return this.getUser(id)!;
  }

  createInvite(input: {
    tenantId: string;
    createdBy: string;
    role?: User["role"];
    conversationId?: string;
    conversationRole?: ConversationMemberRole;
    spaceId?: string;
    roomIds?: string[];
    ttlMs?: number;
  }): { id: string; code: string; expiresAt: string } {
    const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    const bytes = randomBytes(8);
    let code = "";
    for (let i = 0; i < 8; i++) code += alphabet[bytes[i]! % alphabet.length];
    const id = shortId("inv");
    const expiresAt = new Date(this.now().getTime() + (input.ttlMs ?? 24 * 3_600_000)).toISOString();
    this.db.prepare(
      `INSERT INTO invites (id, tenant_id, created_by, code_hash, role, conversation_id, conversation_role, space_id, room_ids_json, expires_at, used_at, used_by, revoked_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?)`,
    ).run(
      id,
      input.tenantId,
      input.createdBy,
      hash(code),
      input.role ?? "member",
      input.conversationId ?? null,
      input.conversationRole ?? null,
      input.spaceId ?? null,
      input.roomIds?.length ? JSON.stringify(input.roomIds) : null,
      expiresAt,
      this.nowIso,
    );
    return { id, code, expiresAt };
  }

  redeemInvite(code: string, telegramId: string | null, displayName = "User", options?: { maxUsers?: number }): User | null {
    const existing = telegramId ? this.getUserByTelegramId(telegramId) : null;
    if (existing) return existing;
    const row = this.db
      .prepare(`SELECT * FROM invites WHERE code_hash = ? AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ?`)
      .get(hash(code.trim().toUpperCase()), this.nowIso) as Record<string, unknown> | undefined;
    if (!row) return null;
    const ts = this.nowIso;
    const id = shortId("u");
    let claimed = false;
    let quotaExceeded = false;
    const maxUsers = options?.maxUsers ?? 0;
    const tx = this.db.transaction(() => {
      // AUTH-04: check the tenant quota inside the same IMMEDIATE transaction as the claim so
      // two processes sharing the DB cannot both pass the check and exceed the quota.
      if (maxUsers > 0) {
        const count = this.db.prepare(`SELECT COUNT(*) AS c FROM users WHERE tenant_id = ?`).get(String(row.tenant_id)) as { c?: number } | undefined;
        if (Number(count?.c ?? 0) >= maxUsers) {
          quotaExceeded = true;
          return;
        }
      }
      // Atomic single-use claim: only one caller can flip used_at from NULL.
      const claim = this.db.prepare(`UPDATE invites SET used_at = ?, used_by = ? WHERE id = ? AND used_at IS NULL AND revoked_at IS NULL`).run(ts, id, String(row.id));
      if (claim.changes === 0) return;
      this.db.prepare(
        `INSERT INTO users (id, tenant_id, telegram_id, display_name, role, timezone, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(id, String(row.tenant_id), telegramId, displayName || "User", String(row.role), process.env.GRIHA_TZ || DEFAULT_TIMEZONE, ts, ts);
      if (row.conversation_id) {
        const convRole = row.conversation_role === "viewer" ? "viewer" : "editor";
        this.addConversationMember({ conversationId: String(row.conversation_id), tenantId: String(row.tenant_id), userId: id, role: convRole });
      }
      const targetSpaceId = row.space_id ? String(row.space_id) : null;
      const targetSpace = targetSpaceId ? this.getSpace(targetSpaceId, String(row.tenant_id)) : null;
      if (targetSpaceId && targetSpace && !targetSpace.archivedAt) {
        const spaceRole = this.mapSpaceRole(String(row.role));
        this.db
          .prepare(
            `INSERT INTO space_members (space_id, tenant_id, user_id, role, added_by, created_at)
             VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT(space_id, user_id) DO NOTHING`,
          )
          .run(targetSpaceId, String(row.tenant_id), id, spaceRole, String(row.created_by ?? ""), ts);
        const roomIds = parseJson<unknown>(row.room_ids_json as string | undefined, []);
        const roomRole = String(row.role) === "viewer" ? "viewer" : "editor";
        if (Array.isArray(roomIds)) {
          for (const roomId of roomIds) {
            if (typeof roomId !== "string" || roomId.length === 0) continue;
            const room = this.getRoom(roomId, String(row.tenant_id));
            if (!room || room.archivedAt || room.spaceId !== targetSpaceId || room.type === "direct") continue;
            this.addConversationMember({ conversationId: room.id, tenantId: String(row.tenant_id), userId: id, role: roomRole, addedBy: String(row.created_by ?? "") });
          }
        }
      }
      this.applyDefaultEmployeeBudget(id, String(row.role));
      claimed = true;
    });
    tx.immediate();
    if (quotaExceeded || !claimed) return null;
    this.ensureDefaultSpaceForTenant(String(row.tenant_id));
    return this.getUser(id);
  }

  listInvites(tenantId: string, spaceId?: string): Array<{
    id: string;
    role: string;
    conversationId?: string;
    conversationRole?: string;
    spaceId?: string;
    roomIds?: string[];
    expiresAt: string;
    usedAt?: string;
    usedBy?: string;
    revokedAt?: string;
    createdAt: string;
  }> {
    const rows = (spaceId
      ? this.db.prepare(`SELECT * FROM invites WHERE tenant_id = ? AND space_id = ? ORDER BY created_at DESC LIMIT 200`).all(tenantId, spaceId)
      : this.db.prepare(`SELECT * FROM invites WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 100`).all(tenantId)) as Array<Record<string, unknown>>;
    return rows.map((row) => {
      const parsedRoomIds = parseJson<unknown>(row.room_ids_json as string, []);
      const roomIds = Array.isArray(parsedRoomIds) ? parsedRoomIds.filter((id): id is string => typeof id === "string") : [];
      return {
        id: String(row.id),
        role: String(row.role),
        ...(row.conversation_id ? { conversationId: String(row.conversation_id) } : {}),
        ...(row.conversation_role ? { conversationRole: String(row.conversation_role) } : {}),
        ...(row.space_id ? { spaceId: String(row.space_id) } : {}),
        ...(roomIds.length ? { roomIds } : {}),
        expiresAt: String(row.expires_at),
        ...(row.used_at ? { usedAt: String(row.used_at) } : {}),
        ...(row.used_by ? { usedBy: String(row.used_by) } : {}),
        ...(row.revoked_at ? { revokedAt: String(row.revoked_at) } : {}),
        createdAt: String(row.created_at),
      };
    });
  }

  revokeInvite(input: { inviteId: string; tenantId: string; actorId: string }): boolean {
    const row = this.db
      .prepare(`SELECT id, tenant_id, role, space_id FROM invites WHERE id = ? AND tenant_id = ? AND used_at IS NULL AND revoked_at IS NULL`)
      .get(input.inviteId, input.tenantId) as Record<string, unknown> | undefined;
    if (!row) return false;
    this.db.prepare(`UPDATE invites SET revoked_at = ? WHERE id = ? AND tenant_id = ? AND used_at IS NULL AND revoked_at IS NULL`).run(this.nowIso, input.inviteId, input.tenantId);
    this.appendAudit({
      tenantId: input.tenantId,
      userId: input.actorId,
      action: "invite.revoke",
      targetType: "invite",
      targetId: input.inviteId,
      meta: { role: String(row.role), ...(row.space_id ? { spaceId: String(row.space_id) } : {}) },
    });
    return true;
  }

  getUser(id: string): User | null {
    const row = this.db.prepare(`SELECT * FROM users WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
    return row ? rowToUser(row) : null;
  }

  getUserByTelegramId(telegramId: string): User | null {
    const row = this.db.prepare(`SELECT * FROM users WHERE telegram_id = ?`).get(telegramId) as Record<string, unknown> | undefined;
    return row ? rowToUser(row) : null;
  }

  tenantUserCount(tenantId: string): number {
    const row = this.db.prepare(`SELECT COUNT(*) AS c FROM users WHERE tenant_id = ?`).get(tenantId) as { c?: number } | undefined;
    return Number(row?.c ?? 0);
  }

  /** R-45: inspect an invite without consuming it (quota checks before redeem). */
  peekInvite(code: string): { id: string; tenantId: string; role: string; valid: boolean; spaceId?: string } | null {
    const row = this.db
      .prepare(`SELECT id, tenant_id, role, space_id, used_at, revoked_at, expires_at FROM invites WHERE code_hash = ?`)
      .get(hash(code.trim().toUpperCase())) as { id?: string; tenant_id?: string; role?: string; space_id?: string | null; used_at?: string | null; revoked_at?: string | null; expires_at?: string } | undefined;
    if (!row) return null;
    const valid = !row.used_at && !row.revoked_at && (!row.expires_at || String(row.expires_at) > this.nowIso);
    return {
      id: String(row.id),
      tenantId: String(row.tenant_id),
      role: String(row.role),
      valid,
      ...(row.space_id ? { spaceId: String(row.space_id) } : {}),
    };
  }

  listUsers(tenantId?: string): User[] {
    const rows = (tenantId
      ? this.db.prepare(`SELECT * FROM users WHERE tenant_id = ? ORDER BY created_at`).all(tenantId)
      : this.db.prepare(`SELECT * FROM users ORDER BY created_at`).all()) as Array<Record<string, unknown>>;
    return rows.map(rowToUser);
  }

  updateUser(id: string, patch: { displayName?: string; role?: User["role"]; timezone?: string; telegramId?: string }): User | null {
    const current = this.getUser(id);
    if (!current) return null;
    const ts = this.nowIso;
    this.db
      .prepare(`UPDATE users SET telegram_id = ?, display_name = ?, role = ?, timezone = ?, updated_at = ? WHERE id = ?`)
      .run(
        patch.telegramId ?? current.telegramId ?? null,
        patch.displayName ?? current.displayName ?? null,
        patch.role ?? current.role,
        patch.timezone ?? current.timezone ?? null,
        ts,
        id,
      );
    return this.getUser(id);
  }

  // ---------- auth ----------
  createPairCode(
    userId: string,
    ttlMs = 5 * 60_000,
    options: { deviceId?: string; scopes?: string[]; deviceName?: string; platform?: string } = {},
  ): { code: string; expiresAt: string } {
    const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    const bytes = randomBytes(8);
    let code = "";
    for (let i = 0; i < 8; i++) code += alphabet[bytes[i]! % alphabet.length];
    const expiresAt = new Date(this.now().getTime() + ttlMs).toISOString();
    this.db
      .prepare(
        `INSERT INTO pair_codes (id, user_id, code_hash, expires_at, used_at, device_id, scopes_json, device_name, platform, created_at)
         VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)`,
      )
      .run(
        shortId("pc"),
        userId,
        hash(code),
        expiresAt,
        options.deviceId ?? null,
        options.scopes ? JSON.stringify(options.scopes) : null,
        options.deviceName ?? null,
        options.platform ?? null,
        this.nowIso,
      );
    return { code, expiresAt };
  }

  /**
   * Create a direct-login link for an existing user. It is bound to user_id,
   * never creates a second user, and revokes any earlier active reentry links
   * for that user. Default: 24h TTL, up to 2 uses.
   */
  createReentryLink(input: {
    tenantId: string;
    userId: string;
    createdBy: string;
    ttlMs?: number;
    maxUses?: number;
    note?: string;
  }): { id: string; code: string; expiresAt: string; maxUses: number } | null {
    const user = this.getUser(input.userId);
    if (!user || user.tenantId !== input.tenantId) return null;
    const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    const bytes = randomBytes(24);
    let code = "";
    for (let i = 0; i < 24; i++) code += alphabet[bytes[i]! % alphabet.length];
    const maxUses = Math.min(10, Math.max(1, Math.floor(input.maxUses ?? 2)));
    const ttlMs = input.ttlMs ?? 24 * 60 * 60 * 1000;
    const expiresAt = new Date(this.now().getTime() + ttlMs).toISOString();
    const id = shortId("rl");
    this.runInTransaction(() => {
      this.db
        .prepare(`UPDATE pair_codes SET revoked_at = ? WHERE user_id = ? AND purpose = 'reentry' AND revoked_at IS NULL AND used_count < max_uses`)
        .run(this.nowIso, input.userId);
      this.db
        .prepare(
          `INSERT INTO pair_codes
           (id, user_id, code_hash, expires_at, used_at, device_id, scopes_json, device_name, platform, created_at, purpose, created_by, max_uses, used_count, revoked_at, last_used_at, note)
           VALUES (?, ?, ?, ?, NULL, NULL, NULL, NULL, NULL, ?, 'reentry', ?, ?, 0, NULL, NULL, ?)`,
        )
        .run(id, input.userId, hash(code), expiresAt, this.nowIso, input.createdBy, maxUses, input.note ?? null);
    });
    return { id, code, expiresAt, maxUses };
  }

  private claimAccessCodeRecord(
    code: string,
    purpose: "pair" | "reentry",
  ): { user: User; deviceId?: string; scopes?: string[]; deviceName?: string; platform?: string } | null {
    const h = hash(code.trim().toUpperCase());
    const now = this.now();
    const row = this.db
      .prepare(`SELECT * FROM pair_codes WHERE code_hash = ? AND purpose = ?`)
      .get(h, purpose) as Record<string, unknown> | undefined;
    if (!row) return null;
    if (row.revoked_at) return null;
    if (Date.parse(String(row.expires_at)) <= now.getTime()) return null;
    if (Number(row.used_count ?? 0) >= Number(row.max_uses ?? 1)) return null;
    const info = this.db
      .prepare(
        `UPDATE pair_codes
         SET used_count = used_count + 1, used_at = COALESCE(used_at, ?), last_used_at = ?
         WHERE id = ? AND revoked_at IS NULL AND used_count < max_uses AND expires_at > ?`,
      )
      .run(this.nowIso, this.nowIso, String(row.id), this.nowIso);
    if (info.changes === 0) return null;
    const user = this.getUser(String(row.user_id));
    if (!user) return null;
    return {
      user,
      ...(row.device_id ? { deviceId: String(row.device_id) } : {}),
      ...(row.scopes_json ? { scopes: parseJson<string[]>(row.scopes_json as string, []) } : {}),
      ...(row.device_name ? { deviceName: String(row.device_name) } : {}),
      ...(row.platform ? { platform: String(row.platform) } : {}),
    };
  }

  claimReentryCode(code: string): { user: User; codeId: string; usedCount: number; maxUses: number } | null {
    const claimed = this.claimAccessCodeRecord(code, "reentry");
    if (!claimed) return null;
    const row = this.db
      .prepare(`SELECT id, used_count, max_uses FROM pair_codes WHERE code_hash = ? AND purpose = 'reentry'`)
      .get(hash(code.trim().toUpperCase())) as { id?: string; used_count?: number; max_uses?: number } | undefined;
    return {
      user: claimed.user,
      codeId: String(row?.id ?? ""),
      usedCount: Number(row?.used_count ?? 1),
      maxUses: Number(row?.max_uses ?? 1),
      ...(claimed.deviceId ? { deviceId: claimed.deviceId } : {}),
      ...(claimed.scopes ? { scopes: claimed.scopes } : {}),
    };
  }

  claimPairCodeRecord(code: string): { user: User; deviceId?: string; scopes?: string[]; deviceName?: string; platform?: string } | null {
    return this.claimAccessCodeRecord(code, "pair");
  }

  claimPairCode(code: string): User | null {
    return this.claimPairCodeRecord(code)?.user ?? null;
  }

  createSession(
    userId: string,
    ttlMs = 30 * 86_400_000,
    options: { deviceId?: string; scopes?: string[] } = {},
  ): { token: string; session: AuthSession; expiresAt: string } {
    const user = this.getUser(userId);
    if (!user) throw new Error("user not found");
    const token = randomBytes(32).toString("base64url");
    const expiresAt = new Date(this.now().getTime() + ttlMs).toISOString();
    const id = shortId("ses");
    this.db
      .prepare(`INSERT INTO sessions (id, token_hash, user_id, tenant_id, expires_at, device_id, scopes_json, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(
        id,
        hash(token),
        user.id,
        user.tenantId,
        expiresAt,
        options.deviceId ?? null,
        options.scopes ? JSON.stringify(options.scopes) : null,
        this.nowIso,
        this.nowIso,
      );
    return {
      token,
      expiresAt,
      session: {
        id,
        userId: user.id,
        tenantId: user.tenantId,
        expiresAt,
        createdAt: this.nowIso,
        ...(options.deviceId ? { deviceId: options.deviceId } : {}),
        ...(options.scopes ? { scopes: [...options.scopes] } : {}),
      },
    };
  }

  getSessionScopesById(sessionId: string): string[] | null {
    const row = this.db
      .prepare(`SELECT s.scopes_json, s.device_id, s.tenant_id, s.user_id FROM sessions s WHERE s.id = ?`)
      .get(sessionId) as Record<string, unknown> | undefined;
    if (!row) return null;
    if (row.device_id) {
      const device = this.db
        .prepare(`SELECT scopes_json, revoked_at FROM client_devices WHERE id = ? AND tenant_id = ? AND user_id = ?`)
        .get(String(row.device_id), String(row.tenant_id), String(row.user_id)) as Record<string, unknown> | undefined;
      if (!device || device.revoked_at) return [];
      if (row.scopes_json) return parseJson<string[]>(row.scopes_json as string, []);
      return parseJson<string[]>(device.scopes_json as string, ["read"]);
    }
    return row.scopes_json ? parseJson<string[]>(row.scopes_json as string, []) : null;
  }

  getSession(token: string): { user: User; session: AuthSession } | null {
    const row = this.db
      .prepare(`SELECT s.*, u.*, s.id AS session_id, s.created_at AS session_created_at, s.expires_at AS session_expires_at, s.user_id AS session_user_id, s.tenant_id AS session_tenant_id
                FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`)
      .get(hash(token)) as Record<string, unknown> | undefined;
    if (!row) return null;
    if (Date.parse(String(row.session_expires_at)) <= this.now().getTime()) return null;
    const user = this.getUser(String(row.session_user_id));
    if (!user) return null;
    if (row.device_id) {
      const device = this.db
        .prepare(`SELECT scopes_json, revoked_at FROM client_devices WHERE id = ? AND tenant_id = ? AND user_id = ?`)
        .get(String(row.device_id), user.tenantId, user.id) as Record<string, unknown> | undefined;
      if (!device || device.revoked_at) return null;
      const scopes = row.scopes_json
        ? parseJson<string[]>(row.scopes_json as string, [])
        : parseJson<string[]>(device.scopes_json as string, ["read"]);
      return {
        user,
        session: {
          id: String(row.session_id),
          userId: user.id,
          tenantId: String(row.session_tenant_id),
          expiresAt: String(row.session_expires_at),
          createdAt: String(row.session_created_at),
          deviceId: String(row.device_id),
          scopes,
        },
      };
    }
    return {
      user,
      session: {
        id: String(row.session_id),
        userId: user.id,
        tenantId: String(row.session_tenant_id),
        expiresAt: String(row.session_expires_at),
        createdAt: String(row.session_created_at),
        ...(row.scopes_json ? { scopes: parseJson<string[]>(row.scopes_json as string, []) } : {}),
      },
    };
  }

  /** R-36: revoke one session of a user (other sessions stay logged in). */
  revokeSessionById(sessionId: string, userId: string): boolean {
    const info = this.db.prepare(`DELETE FROM sessions WHERE id = ? AND user_id = ?`).run(sessionId, userId);
    return info.changes > 0;
  }

  /** An attachment is readable by its uploader, or by members of the room it was attached to. */
  canAccessAttachment(attachmentId: string, tenantId: string, userId: string): boolean {
    const attachment = this.db.prepare(`SELECT * FROM attachments WHERE id = ? AND tenant_id = ?`).get(attachmentId, tenantId) as Record<string, unknown> | undefined;
    if (!attachment) return false;
    const record = rowToAttachment(attachment);
    if (record.conversationId) {
      const conv = this.getConversation(record.conversationId);
      if (!conv || conv.tenantId !== tenantId) return false;
      if (conv.kind === "group") return this.getConversationRole(conv.id, userId) !== null;
      if (conv.userId === userId || this.getConversationRole(conv.id, userId) !== null) return true;
      return this.grantPermission({ tenantId, resourceType: "chat", resourceId: conv.id, subjectId: userId }) !== null;
    }
    if (record.userId === userId) return true;
    if (this.grantPermission({ tenantId, resourceType: "file", resourceId: record.id, subjectId: userId }) !== null) return true;
    if (!/^[A-Za-z0-9_-]+$/.test(attachmentId)) return false;
    const rows = this.db
      .prepare(
        `SELECT m.conversation_id FROM messages m
         JOIN conversations c ON c.id = m.conversation_id
         LEFT JOIN conversation_members cm ON cm.conversation_id = c.id AND cm.user_id = ?
         WHERE c.tenant_id = ? AND m.attachments_json LIKE ? AND (c.user_id = ? OR cm.user_id IS NOT NULL)`,
      )
      .all(userId, tenantId, `%"id":"${attachmentId}"%`, userId) as Array<{ conversation_id?: string }>;
    return rows.length > 0;
  }

  revokeSession(token: string): void {
    this.db.prepare(`DELETE FROM sessions WHERE token_hash = ?`).run(hash(token));
  }

  revokeAllSessions(userId: string): void {
    this.db.prepare(`DELETE FROM sessions WHERE user_id = ?`).run(userId);
  }

  createClientDevice(input: {
    tenantId: string;
    userId: string;
    name: string;
    platform?: string;
    publicKey?: string;
    scopes?: string[];
  }): { id: string; tenantId: string; userId: string; name: string; platform?: string; publicKey?: string; scopes: string[]; createdAt: string; revokedAt?: string } {
    const id = shortId("dev");
    const ts = this.nowIso;
    this.db
      .prepare(
        `INSERT INTO client_devices (id, tenant_id, user_id, name, platform, public_key, scopes_json, created_at, last_seen_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, input.tenantId, input.userId, input.name, input.platform ?? null, input.publicKey ?? null, JSON.stringify(input.scopes ?? ["read"]), ts, ts);
    return {
      id,
      tenantId: input.tenantId,
      userId: input.userId,
      name: input.name,
      ...(input.platform ? { platform: input.platform } : {}),
      ...(input.publicKey ? { publicKey: input.publicKey } : {}),
      scopes: input.scopes ?? ["read"],
      createdAt: ts,
    };
  }

  listClientDevices(tenantId: string, userId: string): Array<{ id: string; tenantId: string; userId: string; name: string; platform?: string; scopes: string[]; createdAt: string; lastSeenAt?: string; revokedAt?: string }> {
    const rows = this.db
      .prepare(`SELECT * FROM client_devices WHERE tenant_id = ? AND user_id = ? ORDER BY created_at DESC`)
      .all(tenantId, userId) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.id),
      tenantId: String(row.tenant_id),
      userId: String(row.user_id),
      name: String(row.name),
      ...(row.platform ? { platform: String(row.platform) } : {}),
      scopes: parseJson<string[]>(row.scopes_json as string, ["read"]),
      createdAt: String(row.created_at),
      ...(row.last_seen_at ? { lastSeenAt: String(row.last_seen_at) } : {}),
      ...(row.revoked_at ? { revokedAt: String(row.revoked_at) } : {}),
    }));
  }

  countActiveDevicePairCodes(tenantId: string, userId: string, nowIso: string): number {
    const row = this.db
      .prepare(`SELECT COUNT(*) AS count FROM device_pair_codes WHERE tenant_id = ? AND user_id = ? AND status = 'pending' AND expires_at > ?`)
      .get(tenantId, userId, nowIso) as { count?: number } | undefined;
    return Number(row?.count ?? 0);
  }

  createDevicePairCode(input: { tenantId: string; userId: string; codeHash: string; expiresAt: string; deviceId?: string }): Record<string, unknown> {
    const id = shortId("dpc");
    this.db
      .prepare(`INSERT INTO device_pair_codes (id, tenant_id, user_id, device_id, code_hash, expires_at, status, created_at) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)`)
      .run(id, input.tenantId, input.userId, input.deviceId ?? null, input.codeHash, input.expiresAt, this.nowIso);
    return this.getDevicePairCodeById(id, input.tenantId)!;
  }

  getDevicePairCodeById(id: string, tenantId: string): Record<string, unknown> | null {
    return (this.db.prepare(`SELECT * FROM device_pair_codes WHERE id = ? AND tenant_id = ?`).get(id, tenantId) as Record<string, unknown> | undefined) ?? null;
  }

  findDevicePairCodeByHash(codeHash: string, tenantId: string): Record<string, unknown> | null {
    return (this.db.prepare(`SELECT * FROM device_pair_codes WHERE code_hash = ? AND tenant_id = ? ORDER BY created_at DESC LIMIT 1`).get(codeHash, tenantId) as Record<string, unknown> | undefined) ?? null;
  }

  markDevicePairCode(id: string, tenantId: string, patch: { status: string; deviceId?: string }): boolean {
    const ts = this.nowIso;
    return this.db
      .prepare(`UPDATE device_pair_codes SET status = ?, approved_at = CASE WHEN ? = 'used' THEN ? ELSE approved_at END, device_id = COALESCE(?, device_id) WHERE id = ? AND tenant_id = ?`)
      .run(patch.status, patch.status, ts, patch.deviceId ?? null, id, tenantId).changes > 0;
  }

  listPendingDevicePairCodes(tenantId: string, userId: string, nowIso: string): Array<Record<string, unknown>> {
    return this.db
      .prepare(`SELECT id, tenant_id, user_id, device_id, expires_at, status, approved_at, created_at FROM device_pair_codes WHERE tenant_id = ? AND user_id = ? AND status = 'pending' AND expires_at > ? ORDER BY created_at DESC LIMIT 20`)
      .all(tenantId, userId, nowIso) as Array<Record<string, unknown>>;
  }

  createHostOperation(input: {
    tenantId: string;
    userId: string;
    workspaceId?: string;
    kind: string;
    command: Record<string, unknown>;
    cwd?: string;
    riskLevel: "low" | "medium" | "high";
    status?: string;
    approvalId?: string;
  }): { id: string; status: string } {
    const id = shortId("hop");
    this.db
      .prepare(
        `INSERT INTO host_operations (id, tenant_id, user_id, workspace_id, kind, command_json, cwd, risk_level, approval_id, status, created_at, started_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.tenantId,
        input.userId,
        input.workspaceId ?? null,
        input.kind,
        JSON.stringify(input.command),
        input.cwd ?? null,
        input.riskLevel,
        input.approvalId ?? null,
        input.status ?? "running",
        this.nowIso,
        this.nowIso,
      );
    return { id, status: input.status ?? "running" };
  }

  finishHostOperation(id: string, result: { status: "done" | "failed"; exitCode?: number; errorMessage?: string }): void {
    this.db
      .prepare(`UPDATE host_operations SET status = ?, exit_code = ?, error_message = ?, finished_at = ? WHERE id = ?`)
      .run(result.status, result.exitCode ?? null, result.errorMessage ?? null, this.nowIso, id);
  }

  createSelfChangeProposal(input: {
    tenantId: string;
    userId: string;
    title: string;
    goal: string;
    evolutionInvestigationId?: string;
    baseSha: string;
    branch: string;
    worktreePath?: string;
    diffHash: string;
    diffPath: string;
    commands?: unknown[];
    tests?: unknown[];
    packageChanges?: unknown;
    riskLevel: "low" | "medium" | "high";
  }): { id: string; status: string } {
    const id = shortId("scp");
    this.db
      .prepare(
        `INSERT INTO self_change_proposals (id, tenant_id, user_id, title, goal, evolution_investigation_id, base_sha, branch, worktree_path, diff_hash, diff_path, commands_json, tests_json, package_changes_json, risk_level, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'proposed', ?)`,
      )
      .run(
        id,
        input.tenantId,
        input.userId,
        input.title,
        input.goal,
        input.evolutionInvestigationId ?? null,
        input.baseSha,
        input.branch,
        input.worktreePath ?? null,
        input.diffHash,
        input.diffPath,
        JSON.stringify(input.commands ?? []),
        JSON.stringify(input.tests ?? []),
        input.packageChanges === undefined ? null : JSON.stringify(input.packageChanges),
        input.riskLevel,
        this.nowIso,
      );
    return { id, status: "proposed" };
  }

  listSelfChangeProposals(tenantId: string, userId: string, limit = 50): Array<{ id: string; title: string; goal: string; status: string; riskLevel: string; baseSha: string; branch: string; evolutionInvestigationId?: string; createdAt: string }> {
    const rows = this.db
      .prepare(`SELECT * FROM self_change_proposals WHERE tenant_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT ?`)
      .all(tenantId, userId, Math.max(1, Math.min(200, limit))) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.id),
      title: String(row.title),
      goal: String(row.goal),
      status: String(row.status),
      riskLevel: String(row.risk_level),
      baseSha: String(row.base_sha),
      branch: String(row.branch),
      ...(row.evolution_investigation_id ? { evolutionInvestigationId: String(row.evolution_investigation_id) } : {}),
      createdAt: String(row.created_at),
    }));
  }

  getSelfChangeProposal(id: string, tenantId: string, userId: string): Record<string, unknown> | null {
    const row = this.db
      .prepare(`SELECT * FROM self_change_proposals WHERE id = ? AND tenant_id = ? AND user_id = ?`)
      .get(id, tenantId, userId) as Record<string, unknown> | undefined;
    return row ?? null;
  }

  updateSelfChangeProposal(
    id: string,
    tenantId: string,
    userId: string,
    patch: { status?: string; approvalId?: string | null; appliedCommitSha?: string | null; rollbackSha?: string | null; completedAt?: string | null },
  ): void {
    const current = this.getSelfChangeProposal(id, tenantId, userId);
    if (!current) return;
    this.db
      .prepare(
        `UPDATE self_change_proposals SET status = ?, approval_id = ?, applied_commit_sha = ?, rollback_sha = ?, completed_at = ? WHERE id = ? AND tenant_id = ? AND user_id = ?`,
      )
      .run(
        patch.status ?? String(current.status),
        patch.approvalId === undefined ? (current.approval_id ?? null) : patch.approvalId,
        patch.appliedCommitSha === undefined ? (current.applied_commit_sha ?? null) : patch.appliedCommitSha,
        patch.rollbackSha === undefined ? (current.rollback_sha ?? null) : patch.rollbackSha,
        patch.completedAt === undefined ? (current.completed_at ?? null) : patch.completedAt,
        id,
        tenantId,
        userId,
      );
  }

  createWorkflowRun(input: {
    tenantId: string;
    userId: string;
    conversationId?: string;
    turnId?: string;
    name: string;
    version?: number;
    input?: Record<string, unknown>;
  }): { id: string; status: string } {
    const id = shortId("wfr");
    const ts = this.nowIso;
    this.db
      .prepare(
        `INSERT INTO workflow_runs (id, tenant_id, user_id, conversation_id, turn_id, name, version, status, input_json, state_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'queued', ?, '{}', ?, ?)`,
      )
      .run(
        id,
        input.tenantId,
        input.userId,
        input.conversationId ?? null,
        input.turnId ?? null,
        input.name,
        input.version ?? 1,
        JSON.stringify(input.input ?? {}),
        ts,
        ts,
      );
    return { id, status: "queued" };
  }

  getWorkflowRun(id: string, tenantId: string, userId: string): Record<string, unknown> | null {
    const row = this.db
      .prepare(`SELECT * FROM workflow_runs WHERE id = ? AND tenant_id = ? AND user_id = ?`)
      .get(id, tenantId, userId) as Record<string, unknown> | undefined;
    return row ?? null;
  }

  listWorkflowRuns(tenantId: string, userId: string, limit = 50): Array<Record<string, unknown>> {
    return this.db
      .prepare(`SELECT * FROM workflow_runs WHERE tenant_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT ?`)
      .all(tenantId, userId, Math.max(1, Math.min(200, limit))) as Array<Record<string, unknown>>;
  }

  claimRunnableWorkflowRuns(limit = 5): Array<Record<string, unknown>> {
    const rows = this.db
      .prepare(
        `SELECT * FROM workflow_runs
         WHERE status IN ('queued', 'running', 'waiting_input')
            OR (status = 'waiting_delay' AND (wait_until IS NULL OR wait_until <= ?))
         ORDER BY created_at ASC LIMIT ?`,
      )
      .all(this.nowIso, Math.max(1, Math.min(20, limit))) as Array<Record<string, unknown>>;
    return rows;
  }

  updateWorkflowRun(
    id: string,
    patch: {
      status?: string;
      currentStep?: string | null;
      state?: Record<string, unknown>;
      output?: Record<string, unknown> | null;
      errorMessage?: string | null;
      waitUntil?: string | null;
      completedAt?: string | null;
    },
  ): void {
    const current = this.db.prepare(`SELECT * FROM workflow_runs WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
    if (!current) return;
    this.db
      .prepare(
        `UPDATE workflow_runs SET status = ?, current_step = ?, state_json = ?, output_json = ?, error_message = ?, wait_until = ?, updated_at = ?, completed_at = ? WHERE id = ?`,
      )
      .run(
        patch.status ?? String(current.status),
        patch.currentStep === undefined ? (current.current_step ?? null) : patch.currentStep,
        patch.state === undefined ? String(current.state_json ?? "{}") : JSON.stringify(patch.state),
        patch.output === undefined ? (current.output_json ?? null) : patch.output === null ? null : JSON.stringify(patch.output),
        patch.errorMessage === undefined ? (current.error_message ?? null) : patch.errorMessage,
        patch.waitUntil === undefined ? (current.wait_until ?? null) : patch.waitUntil,
        this.nowIso,
        patch.completedAt === undefined ? (current.completed_at ?? null) : patch.completedAt,
        id,
      );
  }

  addWorkflowStep(input: { runId: string; name: string; tool: string; input?: Record<string, unknown> }): string {
    const id = shortId("wfs");
    this.db
      .prepare(
        `INSERT INTO workflow_steps (id, run_id, name, tool, status, input_json, started_at) VALUES (?, ?, ?, ?, 'running', ?, ?)`,
      )
      .run(id, input.runId, input.name, input.tool, JSON.stringify(input.input ?? {}), this.nowIso);
    return id;
  }

  finishWorkflowStep(id: string, result: { status: "done" | "failed"; output?: unknown; errorMessage?: string }): void {
    this.db
      .prepare(`UPDATE workflow_steps SET status = ?, output_json = ?, error_message = ?, finished_at = ? WHERE id = ?`)
      .run(
        result.status,
        result.output === undefined ? null : JSON.stringify(result.output),
        result.errorMessage ?? null,
        this.nowIso,
        id,
      );
  }

  consumeWorkflowSignal(runId: string, name: string): Record<string, unknown> | null {
    const row = this.db
      .prepare(`SELECT * FROM workflow_signals WHERE run_id = ? AND name = ? AND consumed_at IS NULL ORDER BY created_at ASC LIMIT 1`)
      .get(runId, name) as Record<string, unknown> | undefined;
    if (!row) return null;
    this.db.prepare(`UPDATE workflow_signals SET consumed_at = ? WHERE id = ?`).run(this.nowIso, String(row.id));
    return parseJson<Record<string, unknown>>(row.payload_json as string, {});
  }

  createWorkflowSchedule(input: {
    tenantId: string;
    userId: string;
    conversationId?: string;
    name: string;
    input?: Record<string, unknown>;
    intervalMs: number;
    nextRunAt?: string;
  }): { id: string; nextRunAt: string } {
    const id = shortId("wfs");
    const intervalMs = Math.max(60_000, Math.min(30 * 86_400_000, Math.floor(input.intervalMs)));
    const nextRunAt = input.nextRunAt ?? new Date(this.now().getTime() + intervalMs).toISOString();
    this.db
      .prepare(
        `INSERT INTO workflow_schedules (id, tenant_id, user_id, conversation_id, name, input_json, interval_ms, next_run_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, input.tenantId, input.userId, input.conversationId ?? null, input.name, JSON.stringify(input.input ?? {}), intervalMs, nextRunAt, this.nowIso, this.nowIso);
    return { id, nextRunAt };
  }

  listWorkflowSchedules(tenantId: string, userId: string): Array<Record<string, unknown>> {
    return this.db
      .prepare(`SELECT * FROM workflow_schedules WHERE tenant_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT 100`)
      .all(tenantId, userId) as Array<Record<string, unknown>>;
  }

  dispatchDueWorkflowSchedules(limit = 20): number {
    const rows = this.db
      .prepare(`SELECT * FROM workflow_schedules WHERE enabled = 1 AND next_run_at <= ? ORDER BY next_run_at ASC LIMIT ?`)
      .all(this.nowIso, Math.max(1, Math.min(50, limit))) as Array<Record<string, unknown>>;
    let dispatched = 0;
    for (const row of rows) {
      const intervalMs = Number(row.interval_ms ?? 0);
      const next = new Date(this.now().getTime() + Math.max(60_000, intervalMs)).toISOString();
      const updated = this.db
        .prepare(`UPDATE workflow_schedules SET last_run_at = ?, next_run_at = ?, updated_at = ? WHERE id = ? AND enabled = 1 AND next_run_at <= ?`)
        .run(this.nowIso, next, this.nowIso, String(row.id), this.nowIso);
      if (updated.changes === 0) continue;
      const input = parseJson<Record<string, unknown>>(row.input_json as string, {});
      this.createWorkflowRun({
        tenantId: String(row.tenant_id),
        userId: String(row.user_id),
        ...(row.conversation_id ? { conversationId: String(row.conversation_id) } : {}),
        name: String(row.name),
        input,
      });
      dispatched += 1;
    }
    return dispatched;
  }

  listWorkflowSteps(runId: string): Array<Record<string, unknown>> {
    return this.db
      .prepare(`SELECT * FROM workflow_steps WHERE run_id = ? ORDER BY started_at ASC`)
      .all(runId) as Array<Record<string, unknown>>;
  }

  addWorkflowSignal(runId: string, name: string, payload?: Record<string, unknown>): string {
    const id = shortId("wfg");
    this.db
      .prepare(`INSERT INTO workflow_signals (id, run_id, name, payload_json, created_at) VALUES (?, ?, ?, ?, ?)`)
      .run(id, runId, name, JSON.stringify(payload ?? {}), this.nowIso);
    return id;
  }

  listHostOperations(tenantId: string, userId: string, limit = 50): Array<{ id: string; kind: string; command: Record<string, unknown>; cwd?: string; riskLevel: string; status: string; exitCode?: number; errorMessage?: string; createdAt: string; finishedAt?: string }> {
    const rows = this.db
      .prepare(`SELECT * FROM host_operations WHERE tenant_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT ?`)
      .all(tenantId, userId, Math.max(1, Math.min(200, limit))) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.id),
      kind: String(row.kind),
      command: parseJson<Record<string, unknown>>(row.command_json as string, {}),
      ...(row.cwd ? { cwd: String(row.cwd) } : {}),
      riskLevel: String(row.risk_level),
      status: String(row.status),
      ...(row.exit_code !== null && row.exit_code !== undefined ? { exitCode: Number(row.exit_code) } : {}),
      ...(row.error_message ? { errorMessage: String(row.error_message) } : {}),
      createdAt: String(row.created_at),
      ...(row.finished_at ? { finishedAt: String(row.finished_at) } : {}),
    }));
  }

  // ---------- installed CLI tools ----------
  createCliInstallPlan(input: CliInstallPlanInput): CliInstallPlan {
    const id = input.id ?? shortId("cpl");
    const createdAt = input.createdAt ?? this.nowIso;
    const plan: CliInstallPlan = {
      ...(input as Omit<CliInstallPlan, "id" | "planHash" | "status" | "createdAt">),
      id,
      planHash: input.planHash ?? "",
      status: input.status ?? "prepared",
      createdAt,
    };
    this.db
      .prepare(
        `INSERT INTO cli_install_plans (id, tenant_id, user_id, kind, source_url, status, plan_hash, manifest_hash, plan_json, error, approval_id, created_at, expires_at, completed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        plan.id,
        plan.tenantId,
        plan.userId,
        plan.kind,
        plan.sourceUrl,
        plan.status,
        plan.planHash,
        plan.manifestHash ?? null,
        JSON.stringify(plan),
        plan.error ?? null,
        plan.approvalId ?? null,
        plan.createdAt,
        plan.expiresAt ?? null,
        plan.completedAt ?? null,
      );
    return this.getCliInstallPlan(plan.id, plan.tenantId, plan.userId)!;
  }

  getCliInstallPlan(id: string, tenantId: string, userId: string): CliInstallPlan | null {
    const row = this.db
      .prepare(`SELECT * FROM cli_install_plans WHERE id = ? AND tenant_id = ? AND user_id = ?`)
      .get(id, tenantId, userId) as Record<string, unknown> | undefined;
    return row ? rowToCliInstallPlan(row) : null;
  }

  listCliInstallPlans(tenantId: string, userId: string, limit = 50): CliInstallPlan[] {
    const rows = this.db
      .prepare(`SELECT * FROM cli_install_plans WHERE tenant_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT ?`)
      .all(tenantId, userId, Math.max(1, Math.min(200, limit))) as Array<Record<string, unknown>>;
    return rows.map(rowToCliInstallPlan);
  }

  claimCliInstallPlan(id: string, tenantId: string, userId: string, approvalId?: string): boolean {
    const current = this.getCliInstallPlan(id, tenantId, userId);
    if (!current || current.status !== "prepared") return false;
    const next: CliInstallPlan = {
      ...current,
      status: "applying",
      ...(approvalId ? { approvalId } : {}),
    };
    const info = this.db
      .prepare(
        `UPDATE cli_install_plans SET status = 'applying', plan_json = ?, approval_id = ? WHERE id = ? AND tenant_id = ? AND user_id = ? AND status = 'prepared'`,
      )
      .run(JSON.stringify(next), next.approvalId ?? null, id, tenantId, userId);
    return info.changes > 0;
  }

  updateCliInstallPlan(
    id: string,
    tenantId: string,
    userId: string,
    patch: Partial<Pick<CliInstallPlan, "status" | "error" | "approvalId" | "completedAt" | "manifestJson" | "manifestHash" | "planHash" | "binaryRelpath">>,
  ): void {
    const current = this.getCliInstallPlan(id, tenantId, userId);
    if (!current) return;
    const next: CliInstallPlan = {
      ...current,
      ...(patch.status !== undefined ? { status: patch.status } : {}),
      ...(patch.error !== undefined ? { error: patch.error } : {}),
      ...(patch.approvalId !== undefined ? { approvalId: patch.approvalId } : {}),
      ...(patch.completedAt !== undefined ? { completedAt: patch.completedAt } : {}),
      ...(patch.manifestJson !== undefined ? { manifestJson: patch.manifestJson } : {}),
      ...(patch.manifestHash !== undefined ? { manifestHash: patch.manifestHash } : {}),
      ...(patch.planHash !== undefined ? { planHash: patch.planHash } : {}),
      ...(patch.binaryRelpath !== undefined ? { binaryRelpath: patch.binaryRelpath } : {}),
    };
    this.db
      .prepare(
        `UPDATE cli_install_plans SET status = ?, plan_hash = ?, manifest_hash = ?, plan_json = ?, error = ?, approval_id = ?, completed_at = ? WHERE id = ? AND tenant_id = ? AND user_id = ?`,
      )
      .run(
        next.status,
        next.planHash,
        next.manifestHash ?? null,
        JSON.stringify(next),
        next.error ?? null,
        next.approvalId ?? null,
        next.completedAt ?? null,
        id,
        tenantId,
        userId,
      );
  }

  createCliApp(input: Omit<CliApp, "id" | "createdAt" | "updatedAt"> & { id?: string }): CliApp {
    const id = input.id ?? shortId("capp");
    const ts = this.nowIso;
    this.db
      .prepare(
        `INSERT INTO cli_apps (id, tenant_id, user_id, host_id, slug, display_name, description, source_kind, source_url, repo_owner, repo_name, active_version_id, enabled, status, config_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.tenantId,
        input.userId,
        input.hostId,
        input.slug,
        input.displayName,
        input.description ?? null,
        input.sourceKind,
        input.sourceUrl,
        input.repoOwner ?? null,
        input.repoName ?? null,
        input.activeVersionId ?? null,
        input.enabled ? 1 : 0,
        input.status,
        JSON.stringify(input.config ?? {}),
        ts,
        ts,
      );
    return this.getCliAppById(id, input.tenantId, input.userId)!;
  }

  getCliAppBySlug(tenantId: string, userId: string, slug: string): CliApp | null {
    const row = this.db
      .prepare(`SELECT * FROM cli_apps WHERE tenant_id = ? AND user_id = ? AND slug = ?`)
      .get(tenantId, userId, slug) as Record<string, unknown> | undefined;
    return row ? rowToCliApp(row) : null;
  }

  getCliAppById(id: string, tenantId: string, userId: string): CliApp | null {
    const row = this.db
      .prepare(`SELECT * FROM cli_apps WHERE id = ? AND tenant_id = ? AND user_id = ?`)
      .get(id, tenantId, userId) as Record<string, unknown> | undefined;
    return row ? rowToCliApp(row) : null;
  }

  listCliApps(tenantId: string, userId: string): CliApp[] {
    const rows = this.db
      .prepare(`SELECT * FROM cli_apps WHERE tenant_id = ? AND user_id = ? ORDER BY updated_at DESC`)
      .all(tenantId, userId) as Array<Record<string, unknown>>;
    return rows.map(rowToCliApp);
  }

  updateCliApp(
    id: string,
    tenantId: string,
    userId: string,
    patch: Partial<Pick<CliApp, "displayName" | "description" | "activeVersionId" | "enabled" | "status" | "config">>,
  ): void {
    const current = this.getCliAppById(id, tenantId, userId);
    if (!current) return;
    const next = {
      displayName: patch.displayName ?? current.displayName,
      description: patch.description !== undefined ? patch.description : current.description ?? null,
      activeVersionId: patch.activeVersionId !== undefined ? patch.activeVersionId : current.activeVersionId ?? null,
      enabled: patch.enabled !== undefined ? patch.enabled : current.enabled,
      status: patch.status ?? current.status,
      config: patch.config ?? current.config,
    };
    this.db
      .prepare(
        `UPDATE cli_apps SET display_name = ?, description = ?, active_version_id = ?, enabled = ?, status = ?, config_json = ?, updated_at = ? WHERE id = ? AND tenant_id = ? AND user_id = ?`,
      )
      .run(
        next.displayName,
        next.description,
        next.activeVersionId,
        next.enabled ? 1 : 0,
        next.status,
        JSON.stringify(next.config),
        this.nowIso,
        id,
        tenantId,
        userId,
      );
  }

  createCliAppVersion(input: Omit<CliAppVersion, "id" | "installedAt"> & { id?: string; installedAt?: string }): CliAppVersion {
    const id = input.id ?? shortId("cver");
    const installedAt = input.installedAt ?? this.nowIso;
    this.db
      .prepare(
        `INSERT INTO cli_app_versions (id, app_id, version, resolved_ref, resolved_commit, install_dir, binary_relpath, binary_sha256, manifest_json, manifest_hash, status, installed_at, removed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.appId,
        input.version,
        input.resolvedRef ?? null,
        input.resolvedCommit ?? null,
        input.installDir,
        input.binaryRelpath ?? null,
        input.binarySha256 ?? null,
        input.manifestJson ?? null,
        input.manifestHash ?? null,
        input.status,
        installedAt,
        input.removedAt ?? null,
      );
    return this.getCliAppVersion(id)!;
  }

  getCliAppVersion(id: string): CliAppVersion | null {
    const row = this.db.prepare(`SELECT * FROM cli_app_versions WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
    return row ? rowToCliAppVersion(row) : null;
  }

  listCliAppVersions(appId: string): CliAppVersion[] {
    const rows = this.db
      .prepare(`SELECT * FROM cli_app_versions WHERE app_id = ? ORDER BY installed_at DESC`)
      .all(appId) as Array<Record<string, unknown>>;
    return rows.map(rowToCliAppVersion);
  }

  getActiveCliAppVersion(appId: string): CliAppVersion | null {
    const row = this.db
      .prepare(`SELECT * FROM cli_app_versions WHERE app_id = ? AND status = 'active' ORDER BY installed_at DESC LIMIT 1`)
      .get(appId) as Record<string, unknown> | undefined;
    return row ? rowToCliAppVersion(row) : null;
  }

  updateCliAppVersion(
    id: string,
    patch: Partial<Omit<Pick<CliAppVersion, "manifestJson" | "manifestHash" | "binaryRelpath" | "binarySha256" | "status" | "removedAt">, "manifestJson" | "manifestHash">> & {
      manifestJson?: string | null;
      manifestHash?: string | null;
    },
  ): void {
    const current = this.getCliAppVersion(id);
    if (!current) return;
    const next = {
      manifestJson: patch.manifestJson !== undefined ? patch.manifestJson : current.manifestJson ?? null,
      manifestHash: patch.manifestHash !== undefined ? patch.manifestHash : current.manifestHash ?? null,
      binaryRelpath: patch.binaryRelpath !== undefined ? patch.binaryRelpath : current.binaryRelpath ?? null,
      binarySha256: patch.binarySha256 !== undefined ? patch.binarySha256 : current.binarySha256 ?? null,
      status: patch.status ?? current.status,
      removedAt: patch.removedAt !== undefined ? patch.removedAt : current.removedAt ?? null,
    };
    this.db
      .prepare(
        `UPDATE cli_app_versions SET manifest_json = ?, manifest_hash = ?, binary_relpath = ?, binary_sha256 = ?, status = ?, removed_at = ? WHERE id = ?`,
      )
      .run(
        next.manifestJson,
        next.manifestHash,
        next.binaryRelpath,
        next.binarySha256,
        next.status,
        next.removedAt,
        id,
      );
  }

  listEnabledCliTools(tenantId: string, userId: string): CliEnabledCliTool[] {
    const rows = this.db
      .prepare(
        `SELECT a.*, v.id AS v_id, v.app_id AS v_app_id, v.version AS v_version, v.resolved_ref AS v_resolved_ref, v.resolved_commit AS v_resolved_commit,
                v.install_dir AS v_install_dir, v.binary_relpath AS v_binary_relpath, v.binary_sha256 AS v_binary_sha256,
                v.manifest_json AS v_manifest_json, v.manifest_hash AS v_manifest_hash, v.status AS v_status, v.installed_at AS v_installed_at, v.removed_at AS v_removed_at
         FROM cli_apps a
         JOIN cli_app_versions v ON v.id = a.active_version_id
         WHERE a.tenant_id = ? AND a.user_id = ? AND a.enabled = 1 AND v.status = 'active' AND v.manifest_json IS NOT NULL
         ORDER BY a.updated_at DESC`,
      )
      .all(tenantId, userId) as Array<Record<string, unknown>>;
    const entries: CliEnabledCliTool[] = [];
    for (const row of rows) {
      let manifest: CliManifest;
      try {
        manifest = parseJson<CliManifest>(String(row.v_manifest_json), {} as CliManifest);
        if (!manifest || !Array.isArray(manifest.actions)) continue;
      } catch {
        continue;
      }
      const app = rowToCliApp(row);
      const version = rowToCliAppVersion({
        id: row.v_id,
        app_id: row.v_app_id,
        version: row.v_version,
        resolved_ref: row.v_resolved_ref,
        resolved_commit: row.v_resolved_commit,
        install_dir: row.v_install_dir,
        binary_relpath: row.v_binary_relpath,
        binary_sha256: row.v_binary_sha256,
        manifest_json: row.v_manifest_json,
        manifest_hash: row.v_manifest_hash,
        status: row.v_status,
        installed_at: row.v_installed_at,
        removed_at: row.v_removed_at,
      });
      entries.push({ app, version, manifest });
    }
    return entries;
  }

  revokeClientDevice(id: string, tenantId: string, userId: string): boolean {
    return (
      this.db
        .prepare(`UPDATE client_devices SET revoked_at = ? WHERE id = ? AND tenant_id = ? AND user_id = ? AND revoked_at IS NULL`)
        .run(this.nowIso, id, tenantId, userId).changes > 0
    );
  }

  listSessions(userId: string): AuthSession[] {
    const rows = this.db
      .prepare(`SELECT * FROM sessions WHERE user_id = ? ORDER BY created_at DESC`)
      .all(userId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      userId: String(r.user_id),
      tenantId: String(r.tenant_id),
      expiresAt: String(r.expires_at),
      createdAt: String(r.created_at),
    }));
  }

  // ---------- conversations/messages ----------
  createConversation(input: {
    tenantId: string;
    userId: string;
    channel: ConversationChannel;
    chatId?: string;
    title?: string;
    visibility?: "private" | "shared";
    kind?: "personal" | "group";
    roomKey?: string;
    roomIcon?: string;
    roomDescription?: string;
    announcementsOnly?: boolean;
    aiMode?: "always" | "mention_only" | "silent";
    passiveContext?: boolean;
    proactiveReminders?: boolean;
    tokenBudgetDaily?: number;
    createdBy?: string;
    spaceId?: string;
    roomType?: "group" | "direct";
    roomVisibility?: "members" | "space";
    postingMode?: "all_members" | "owners_only";
    archivedAt?: string;
    directKey?: string;
    updatedBy?: string;
  }): Conversation {
    const id = shortId("c");
    const ts = this.nowIso;
    const kind = input.roomKey ? "group" : input.kind === "group" ? "group" : "personal";
    const visibility = input.visibility === "shared" ? "shared" : "private";
    const aiMode = input.aiMode ?? (kind === "group" ? "mention_only" : "always");
    const spaceId = input.spaceId ?? this.getSpace(`sp_${input.tenantId}`, input.tenantId)?.id ?? null;
    const roomVisibility = input.roomVisibility ?? (kind === "group" && (input.visibility === "shared" || input.roomKey) ? "space" : "members");
    const postingMode = input.postingMode ?? (input.announcementsOnly ? "owners_only" : "all_members");
    this.db
      .prepare(`INSERT INTO conversations (id, tenant_id, user_id, channel, chat_id, title, visibility, kind, room_key, room_icon, room_description, announcements_only, ai_mode, passive_context, proactive_reminders, token_budget_daily, created_by, space_id, room_type, room_visibility, posting_mode, archived_at, direct_key, updated_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, input.tenantId, input.userId, input.channel, input.chatId ?? null, input.title ?? null, visibility, kind, input.roomKey ?? null, input.roomIcon ?? null, input.roomDescription ?? null, input.announcementsOnly ? 1 : 0, aiMode, input.passiveContext === false ? 0 : 1, input.proactiveReminders === false ? 0 : 1, input.tokenBudgetDaily ?? 0, input.createdBy ?? input.userId, spaceId, input.roomType ?? "group", roomVisibility, postingMode, input.archivedAt ?? null, input.directKey ?? null, input.updatedBy ?? null, ts, ts);
    this.db
      .prepare(`INSERT OR IGNORE INTO conversation_members (conversation_id, tenant_id, user_id, role, created_at) VALUES (?, ?, ?, 'owner', ?)`)
      .run(id, input.tenantId, input.userId, ts);
    return this.getConversation(id)!;
  }

  getConversation(id: string): Conversation | null {
    const row = this.db.prepare(`SELECT * FROM conversations WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
    if (!row || row.deleted_at) return null;
    if (Number(row.ephemeral ?? 0) !== 0 && row.expires_at && String(row.expires_at) <= this.nowIso) return null;
    return rowToConversation(row);
  }

  getConversationIncludingDeleted(id: string): Conversation | null {
    const row = this.db.prepare(`SELECT * FROM conversations WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
    return row ? rowToConversation(row) : null;
  }

  private roomAccessSql(alias: string, userId: string): { sql: string; params: unknown[] } {
    const a = alias;
    return {
      sql: `EXISTS (
        SELECT 1 FROM spaces s
        JOIN space_members sm ON sm.space_id = s.id AND sm.tenant_id = s.tenant_id AND sm.user_id = ?
        WHERE s.id = ${a}.space_id AND s.tenant_id = ${a}.tenant_id AND s.archived_at IS NULL
          AND (
            (s.admin_sees_all = 1 AND sm.role IN ('space_owner', 'space_admin'))
            OR EXISTS (SELECT 1 FROM conversation_members cm WHERE cm.conversation_id = ${a}.id AND cm.user_id = ?)
            OR (${a}.room_visibility = 'space' AND sm.role IN ('space_owner', 'space_admin', 'member', 'viewer'))
          )
      )`,
      params: [userId, userId],
    };
  }

  private unreadEventSql(eventAlias: string, stateAlias: string): string {
    return `${eventAlias}.type = 'message.created'
      AND ${eventAlias}.seq > COALESCE(${stateAlias}.last_read_seq, 0)
      AND (${eventAlias}.message_id IS NULL OR (
        EXISTS (
          SELECT 1 FROM messages unread_message
          WHERE unread_message.id = ${eventAlias}.message_id AND unread_message.deleted_at IS NULL
        )
        AND NOT EXISTS (
          SELECT 1 FROM message_reads mr
          WHERE mr.conversation_id = ${eventAlias}.conversation_id
            AND mr.tenant_id = ${stateAlias}.tenant_id
            AND mr.user_id = ${stateAlias}.user_id
            AND mr.message_id = ${eventAlias}.message_id
        )
      ))`;
  }

  private conversationAccessSql(alias: string, userId: string): { sql: string; params: unknown[] } {
    const a = alias;
    const nowIso = this.nowIso;
    const roomAccess = this.roomAccessSql(a, userId);
    return {
      sql: `(
        (COALESCE(${a}.kind, 'personal') <> 'group' AND (
          ${a}.user_id = ?
          OR EXISTS (SELECT 1 FROM conversation_members cm WHERE cm.conversation_id = ${a}.id AND cm.user_id = ?)
          OR EXISTS (
            SELECT 1 FROM resource_grants rg
            WHERE rg.tenant_id = ${a}.tenant_id AND rg.resource_type = 'chat'
              AND rg.resource_id = ${a}.id AND rg.subject_id = ?
              AND (rg.expires_at IS NULL OR rg.expires_at > ?)
          )
        ))
        OR
        (COALESCE(${a}.kind, 'personal') = 'group' AND ${roomAccess.sql})
      )`,
      params: [userId, userId, userId, nowIso, ...roomAccess.params],
    };
  }

  listConversations(tenantId: string, userId: string, limit = 50): Conversation[] {
    const access = this.conversationAccessSql("c", userId);
    const rows = this.db
      .prepare(
        `SELECT c.* FROM conversations c
         WHERE c.tenant_id = ? AND c.deleted_at IS NULL AND COALESCE(c.archived, 0) = 0 AND COALESCE(c.archived_at, '') = ''
           AND NOT (COALESCE(c.ephemeral, 0) = 1 AND c.expires_at IS NOT NULL AND c.expires_at <= ?)
           AND ${access.sql}
         ORDER BY COALESCE(c.pinned, 0) DESC, c.updated_at DESC LIMIT ?`,
      )
      .all(tenantId, this.nowIso, ...access.params, limit) as Array<Record<string, unknown>>;
    return rows.map(rowToConversation);
  }

  /** Ensure the built-in thematic rooms exist in the tenant default space (idempotent). */
  ensureDefaultRooms(tenantId: string, ownerUserId: string): Conversation[] {
    const space = this.ensureDefaultSpaceForTenant(tenantId);
    if (!space) return [];
    this.createDefaultRoomsForSpace({ tenantId, spaceId: space.id, creatorId: ownerUserId, template: "business" });
    return this.listConversations(tenantId, ownerUserId, 200).filter((conv) => Boolean(conv.roomKey));
  }

  /**
   * v2: роль в чате с фоллбэком на conversation_members — старые общие чаты (kind='group'
   * без записи в room_members) иначе давали null и прятали задачи/события от участников.
   */
  getEffectiveConversationRole(conversationId: string, userId: string): ConversationMemberRole | null {
    const role = this.getConversationRole(conversationId, userId);
    if (role) return role;
    const row = this.db
      .prepare(`SELECT role FROM conversation_members WHERE conversation_id = ? AND user_id = ?`)
      .get(conversationId, userId) as { role?: string } | undefined;
    if (row?.role) return row.role === "owner" || row.role === "viewer" ? row.role : "editor";
    return null;
  }

  getConversationRole(conversationId: string, userId: string): ConversationMemberRole | null {
    const conv = this.getConversation(conversationId);
    if (!conv) return null;
    if (conv.kind === "group") return this.roomRoleForConversation(conv, userId);
    if (conv.userId === userId) return "owner";
    const row = this.db
      .prepare(`SELECT role FROM conversation_members WHERE conversation_id = ? AND user_id = ?`)
      .get(conversationId, userId) as { role?: string } | undefined;
    if (row?.role) return row.role === "owner" || row.role === "viewer" ? row.role : "editor";
    return null;
  }

  private roomRoleForConversation(conv: Conversation, userId: string): ConversationMemberRole | null {
    if (conv.kind !== "group" || !conv.spaceId) return null;
    const space = this.getSpace(conv.spaceId, conv.tenantId);
    if (!space || space.archivedAt) return null;
    const membership = this.getSpaceMembership(conv.spaceId, userId);
    const explicit = this.db
      .prepare(`SELECT role FROM conversation_members WHERE conversation_id = ? AND user_id = ?`)
      .get(conv.id, userId) as { role?: string } | undefined;
    return resolveEffectiveRoomRole({
      roomVisibility: conv.roomVisibility,
      space,
      spaceRole: membership?.role ?? null,
      explicitRole: explicit?.role ?? null,
    });
  }

  /** Effective room role from explicit membership, space membership and room visibility. */
  getEffectiveRoomRole(conversationId: string, userId: string): ConversationMemberRole | null {
    const conv = this.getConversation(conversationId);
    if (!conv) return null;
    return this.roomRoleForConversation(conv, userId);
  }

  canAccessConversation(conversationId: string, tenantId: string, userId: string): boolean {
    const conv = this.getConversation(conversationId);
    if (!conv || conv.tenantId !== tenantId) return false;
    if (conv.kind === "group") return this.getConversationRole(conversationId, userId) !== null;
    if (this.getConversationRole(conversationId, userId) !== null) return true;
    // R-38: an explicit chat grant also gives access to personal chats (read-only unless read_write).
    return this.grantPermission({ tenantId, resourceType: "chat", resourceId: conversationId, subjectId: userId }) !== null;
  }

  // ---------- resource grants (R-38) ----------
  createGrant(input: {
    tenantId: string;
    resourceType: "memory" | "file" | "chat" | "task";
    resourceId: string;
    subjectId: string;
    permission: "read" | "read_write";
    createdBy: string;
    expiresAt?: string;
  }): ResourceGrantRecord {
    const id = shortId("gr");
    this.db
      .prepare(
        `INSERT INTO resource_grants (id, tenant_id, resource_type, resource_id, subject_id, permission, created_by, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(tenant_id, resource_type, resource_id, subject_id) DO UPDATE SET permission = excluded.permission, expires_at = excluded.expires_at, created_by = excluded.created_by`,
      )
      .run(id, input.tenantId, input.resourceType, input.resourceId, input.subjectId, input.permission, input.createdBy, this.nowIso, input.expiresAt ?? null);
    const row = this.db
      .prepare(`SELECT * FROM resource_grants WHERE tenant_id = ? AND resource_type = ? AND resource_id = ? AND subject_id = ?`)
      .get(input.tenantId, input.resourceType, input.resourceId, input.subjectId) as Record<string, unknown>;
    return rowToGrant(row);
  }

  listGrants(tenantId: string, filter: { resourceType?: string; resourceId?: string; subjectId?: string } = {}): ResourceGrantRecord[] {
    const clauses = ["tenant_id = ?"];
    const params: unknown[] = [tenantId];
    if (filter.resourceType) {
      clauses.push("resource_type = ?");
      params.push(filter.resourceType);
    }
    if (filter.resourceId) {
      clauses.push("resource_id = ?");
      params.push(filter.resourceId);
    }
    if (filter.subjectId) {
      clauses.push("subject_id = ?");
      params.push(filter.subjectId);
    }
    const rows = this.db
      .prepare(`SELECT * FROM resource_grants WHERE ${clauses.join(" AND ")} ORDER BY created_at DESC LIMIT 200`)
      .all(...params) as Array<Record<string, unknown>>;
    return rows.map(rowToGrant);
  }

  deleteGrant(id: string, tenantId: string): boolean {
    return this.db.prepare(`DELETE FROM resource_grants WHERE id = ? AND tenant_id = ?`).run(id, tenantId).changes > 0;
  }

  /** Highest active permission a subject has on a resource, or null. */
  grantPermission(input: { tenantId: string; resourceType: string; resourceId: string; subjectId: string }): "read" | "read_write" | null {
    const row = this.db
      .prepare(
        `SELECT permission FROM resource_grants
         WHERE tenant_id = ? AND resource_type = ? AND resource_id = ? AND subject_id = ?
           AND (expires_at IS NULL OR expires_at > ?)`,
      )
      .get(input.tenantId, input.resourceType, input.resourceId, input.subjectId, this.nowIso) as { permission?: string } | undefined;
    if (!row) return null;
    return row.permission === "read_write" ? "read_write" : "read";
  }

  addConversationMember(input: { conversationId: string; tenantId: string; userId: string; role: ConversationMemberRole; addedBy?: string }): void {
    this.db
      .prepare(
        `INSERT INTO conversation_members (conversation_id, tenant_id, user_id, role, added_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(conversation_id, user_id) DO UPDATE SET role = excluded.role, added_by = excluded.added_by`,
      )
      .run(input.conversationId, input.tenantId, input.userId, input.role, input.addedBy ?? null, this.nowIso);
  }

  updateConversationSettings(
    conversationId: string,
    tenantId: string,
    patch: Partial<Pick<Conversation, "title" | "aiMode" | "passiveContext" | "proactiveReminders" | "tokenBudgetDaily" | "pinned" | "archived" | "roomIcon" | "roomDescription" | "announcementsOnly">>,
  ): Conversation | null {
    const cur = this.getConversation(conversationId);
    if (!cur || cur.tenantId !== tenantId) return null;
    const ts = this.nowIso;
    this.db
      .prepare(
        `UPDATE conversations SET title = ?, ai_mode = ?, passive_context = ?, proactive_reminders = ?, token_budget_daily = ?, pinned = ?, archived = ?, room_icon = ?, room_description = ?, announcements_only = ?, updated_at = ? WHERE id = ?`,
      )
      .run(
        patch.title ?? cur.title ?? null,
        patch.aiMode ?? cur.aiMode ?? "always",
        patch.passiveContext === undefined ? (cur.passiveContext === false ? 0 : 1) : patch.passiveContext ? 1 : 0,
        patch.proactiveReminders === undefined ? (cur.proactiveReminders === false ? 0 : 1) : patch.proactiveReminders ? 1 : 0,
        patch.tokenBudgetDaily ?? cur.tokenBudgetDaily ?? 0,
        patch.pinned === undefined ? (cur.pinned ? 1 : 0) : patch.pinned ? 1 : 0,
        patch.archived === undefined ? (cur.archived ? 1 : 0) : patch.archived ? 1 : 0,
        patch.roomIcon ?? cur.roomIcon ?? null,
        patch.roomDescription ?? cur.roomDescription ?? null,
        patch.announcementsOnly === undefined ? (cur.announcementsOnly ? 1 : 0) : patch.announcementsOnly ? 1 : 0,
        ts,
        conversationId,
      );
    return this.getConversation(conversationId);
  }

  getConversationPermissionMode(conversationId: string): ConversationPermissionMode {
    const row = this.db.prepare(`SELECT settings_json FROM conversations WHERE id = ?`).get(conversationId) as { settings_json?: string } | undefined;
    if (!row?.settings_json) return "ask";
    try {
      const settings = parseJson<Record<string, unknown>>(row.settings_json, {});
      const mode = settings.permissionMode;
      return mode === "read-only" || mode === "ask" || mode === "auto-review" || mode === "full" ? mode : "ask";
    } catch {
      return "ask";
    }
  }

  setConversationPermissionMode(conversationId: string, tenantId: string, mode: ConversationPermissionMode): Conversation | null {
    const cur = this.getConversation(conversationId);
    if (!cur || cur.tenantId !== tenantId) return null;
    const row = this.db.prepare(`SELECT settings_json FROM conversations WHERE id = ? AND tenant_id = ?`).get(conversationId, tenantId) as { settings_json?: string } | undefined;
    let settings: Record<string, unknown> = {};
    try {
      settings = parseJson<Record<string, unknown>>(row?.settings_json ?? "{}", {});
    } catch {
      settings = {};
    }
    settings.permissionMode = mode;
    this.db
      .prepare(`UPDATE conversations SET settings_json = ?, updated_at = ? WHERE id = ? AND tenant_id = ?`)
      .run(JSON.stringify(settings), this.nowIso, conversationId, tenantId);
    return this.getConversation(conversationId);
  }

  getConversationQueueMode(conversationId: string): "normal" | "collect" | "followup" {
    const row = this.db.prepare(`SELECT settings_json FROM conversations WHERE id = ?`).get(conversationId) as { settings_json?: string } | undefined;
    if (!row?.settings_json) return "normal";
    try {
      const settings = parseJson<Record<string, unknown>>(row.settings_json, {});
      const mode = settings.queueMode;
      return mode === "collect" || mode === "followup" ? mode : "normal";
    } catch {
      return "normal";
    }
  }

  setConversationQueueMode(conversationId: string, tenantId: string, mode: "normal" | "collect" | "followup"): Conversation | null {
    const cur = this.getConversation(conversationId);
    if (!cur || cur.tenantId !== tenantId) return null;
    const row = this.db.prepare(`SELECT settings_json FROM conversations WHERE id = ? AND tenant_id = ?`).get(conversationId, tenantId) as { settings_json?: string } | undefined;
    let settings: Record<string, unknown> = {};
    try {
      settings = parseJson<Record<string, unknown>>(row?.settings_json ?? "{}", {});
    } catch {
      settings = {};
    }
    settings.queueMode = mode;
    this.db
      .prepare(`UPDATE conversations SET settings_json = ?, updated_at = ? WHERE id = ? AND tenant_id = ?`)
      .run(JSON.stringify(settings), this.nowIso, conversationId, tenantId);
    return this.getConversation(conversationId);
  }

  forkConversation(input: { sourceId: string; tenantId: string; userId: string; messageId?: string }): Conversation | null {
    const source = this.getConversation(input.sourceId);
    if (!source || source.tenantId !== input.tenantId) return null;
    const messages = this.listMessages(input.sourceId, { limit: 500 });
    let selected = messages;
    if (input.messageId) {
      const index = messages.findIndex((message) => message.id === input.messageId);
      if (index < 0) return null;
      selected = messages.slice(0, index + 1);
    } else if (selected.length > 200) {
      selected = selected.slice(-200);
    }
    const created = this.runInTransaction(() => {
      const conv = this.createConversation({
        tenantId: input.tenantId,
        userId: input.userId,
        channel: source.channel,
        title: `${source.title ?? "Чат"} (ветка)`,
        kind: "personal",
        visibility: "private",
        createdBy: input.userId,
      });
      const sourceSettings = this.db.prepare(`SELECT settings_json FROM conversations WHERE id = ? AND tenant_id = ?`).get(input.sourceId, input.tenantId) as { settings_json?: string } | undefined;
      this.db
        .prepare(`UPDATE conversations SET forked_from = ?, forked_from_message = ?, settings_json = ?, updated_at = ? WHERE id = ? AND tenant_id = ?`)
        .run(input.sourceId, input.messageId ?? null, sourceSettings?.settings_json ?? "{}", this.nowIso, conv.id, input.tenantId);
      const stmt = this.db.prepare(
        `INSERT INTO messages (id, conversation_id, turn_id, role, kind, author_id, author_name, author_type, content, addressed_to_ai, reply_to_message_id, thread_root_id, attachments_json, ui_json, metadata_json, created_at)
         VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, 0, NULL, NULL, ?, ?, ?, ?)`,
      );
      for (const message of selected) {
        stmt.run(
          shortId("m"),
          conv.id,
          message.role,
          message.kind ?? "text",
          message.authorId ?? null,
          message.authorName ?? null,
          message.authorType ?? (message.role === "assistant" ? "assistant" : "user"),
          message.content,
          message.attachments ? JSON.stringify(message.attachments) : null,
          message.ui === undefined ? null : JSON.stringify(message.ui),
          message.metadata ? JSON.stringify(message.metadata) : null,
          message.createdAt,
        );
      }
      return this.getConversation(conv.id)!;
    });
    return created;
  }

  createTemporaryConversation(input: { tenantId: string; userId: string; channel?: ConversationChannel }): Conversation {
    return this.runInTransaction(() => {
      const conv = this.createConversation({ tenantId: input.tenantId, userId: input.userId, channel: input.channel ?? "pwa", title: "Временный чат" });
      const expiresAt = new Date(this.now().getTime() + 24 * 60 * 60 * 1000).toISOString();
      this.db.prepare(`UPDATE conversations SET ephemeral = 1, expires_at = ? WHERE id = ? AND tenant_id = ?`).run(expiresAt, conv.id, input.tenantId);
      return this.getConversation(conv.id)!;
    });
  }

  purgeExpiredEphemeralConversations(nowIso: string = this.nowIso): number {
    const rows = this.db
      .prepare(`SELECT id, tenant_id FROM conversations WHERE COALESCE(ephemeral, 0) = 1 AND expires_at IS NOT NULL AND expires_at <= ?`)
      .all(nowIso) as Array<{ id?: string; tenant_id?: string }>;
    let removed = 0;
    for (const row of rows) {
      const id = String(row.id ?? "");
      if (!id) continue;
      this.db.prepare(`DELETE FROM messages WHERE conversation_id = ?`).run(id);
      this.db.prepare(`DELETE FROM conversation_members WHERE conversation_id = ?`).run(id);
      this.db.prepare(`DELETE FROM conversations WHERE id = ?`).run(id);
      removed += 1;
    }
    return removed;
  }

  bulkUpdateConversations(input: { tenantId: string; ids: string[]; action: "archive" | "unarchive" | "delete" | "restore" }): number {
    if (input.ids.length === 0) return 0;
    const placeholders = input.ids.map(() => "?").join(",");
    const ts = this.nowIso;
    if (input.action === "delete") {
      return this.db.prepare(`UPDATE conversations SET deleted_at = ?, updated_at = ? WHERE tenant_id = ? AND id IN (${placeholders})`).run(ts, ts, input.tenantId, ...input.ids).changes;
    }
    if (input.action === "restore") {
      return this.db.prepare(`UPDATE conversations SET deleted_at = NULL, updated_at = ? WHERE tenant_id = ? AND id IN (${placeholders})`).run(ts, input.tenantId, ...input.ids).changes;
    }
    if (input.action === "archive") {
      return this.db.prepare(`UPDATE conversations SET archived = 1, updated_at = ? WHERE tenant_id = ? AND id IN (${placeholders})`).run(ts, input.tenantId, ...input.ids).changes;
    }
    return this.db.prepare(`UPDATE conversations SET archived = 0, updated_at = ? WHERE tenant_id = ? AND id IN (${placeholders})`).run(ts, input.tenantId, ...input.ids).changes;
  }

  listStaleConversations(tenantId: string, userId: string, beforeIso: string, limit = 50): Conversation[] {
    const access = this.conversationAccessSql("c", userId);
    const rows = this.db
      .prepare(
        `SELECT c.* FROM conversations c
         WHERE c.tenant_id = ? AND c.deleted_at IS NULL AND c.updated_at < ?
           AND NOT (COALESCE(c.ephemeral, 0) = 1 AND c.expires_at IS NOT NULL AND c.expires_at <= ?)
           AND ${access.sql}
         ORDER BY c.updated_at ASC LIMIT ?`,
      )
      .all(tenantId, beforeIso, this.nowIso, ...access.params, Math.min(50, Math.max(1, limit))) as Array<Record<string, unknown>>;
    return rows.map(rowToConversation);
  }

  createChatSnapshot(input: { tenantId: string; conversationId: string; createdBy: string; messageIds: string[]; uptoMessageId?: string; expiresAt: string; token: string }): Record<string, unknown> {
    const id = shortId("snap");
    this.db
      .prepare(`INSERT INTO chat_snapshots (id, token, tenant_id, conversation_id, created_by, upto_message_id, message_ids_json, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, input.token, input.tenantId, input.conversationId, input.createdBy, input.uptoMessageId ?? null, JSON.stringify(input.messageIds), input.expiresAt, this.nowIso);
    return this.getChatSnapshot(id, input.tenantId)!;
  }

  getChatSnapshot(id: string, tenantId: string): Record<string, unknown> | null {
    return (this.db.prepare(`SELECT * FROM chat_snapshots WHERE id = ? AND tenant_id = ?`).get(id, tenantId) as Record<string, unknown> | undefined) ?? null;
  }

  getChatSnapshotByToken(token: string): Record<string, unknown> | null {
    return (this.db.prepare(`SELECT * FROM chat_snapshots WHERE token = ?`).get(token) as Record<string, unknown> | undefined) ?? null;
  }

  listChatSnapshots(tenantId: string, conversationId: string): Array<Record<string, unknown>> {
    return this.db
      .prepare(`SELECT * FROM chat_snapshots WHERE tenant_id = ? AND conversation_id = ? AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 50`)
      .all(tenantId, conversationId) as Array<Record<string, unknown>>;
  }

  revokeChatSnapshot(id: string, tenantId: string): boolean {
    return this.db.prepare(`UPDATE chat_snapshots SET revoked_at = ? WHERE id = ? AND tenant_id = ? AND revoked_at IS NULL`).run(this.nowIso, id, tenantId).changes > 0;
  }

  replaceProgressCard(input: { tenantId: string; conversationId: string; turnId: string; plan: unknown[]; markdown?: string; updatedBy?: string }): Record<string, unknown> {
    this.db.prepare(`DELETE FROM progress_cards WHERE tenant_id = ? AND turn_id = ?`).run(input.tenantId, input.turnId);
    const id = shortId("pc");
    this.db
      .prepare(`INSERT INTO progress_cards (id, tenant_id, conversation_id, turn_id, plan_json, markdown, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, input.tenantId, input.conversationId, input.turnId, JSON.stringify(input.plan ?? []), input.markdown ?? null, this.nowIso, input.updatedBy ?? null);
    return this.getProgressCardByTurn(input.tenantId, input.turnId)!;
  }

  getProgressCardByTurn(tenantId: string, turnId: string): Record<string, unknown> | null {
    return (this.db.prepare(`SELECT * FROM progress_cards WHERE tenant_id = ? AND turn_id = ? ORDER BY updated_at DESC LIMIT 1`).get(tenantId, turnId) as Record<string, unknown> | undefined) ?? null;
  }

  listProgressCards(tenantId: string, conversationId: string, limit = 20): Array<Record<string, unknown>> {
    return this.db
      .prepare(`SELECT * FROM progress_cards WHERE tenant_id = ? AND conversation_id = ? ORDER BY updated_at DESC LIMIT ?`)
      .all(tenantId, conversationId, Math.min(50, Math.max(1, limit))) as Array<Record<string, unknown>>;
  }

  removeConversationMember(conversationId: string, tenantId: string, userId: string): boolean {
    const conv = this.getConversation(conversationId);
    if (!conv || conv.tenantId !== tenantId) return false;
    const current = this.db
      .prepare(`SELECT role FROM conversation_members WHERE conversation_id = ? AND tenant_id = ? AND user_id = ?`)
      .get(conversationId, tenantId, userId) as { role?: string } | undefined;
    if (!current) return false;
    if (conv.kind === "group") {
      if (current.role === "owner") {
        const owners = this.db
          .prepare(`SELECT COUNT(*) AS count FROM conversation_members WHERE conversation_id = ? AND role = 'owner'`)
          .get(conversationId) as { count?: number };
        if (Number(owners.count ?? 0) <= 1) return false;
      }
    } else if (conv.userId === userId) {
      return false;
    }
    const removed = this.db
      .prepare(`DELETE FROM conversation_members WHERE conversation_id = ? AND tenant_id = ? AND user_id = ?`)
      .run(conversationId, tenantId, userId).changes > 0;
    if (removed) this.db.prepare(`DELETE FROM room_user_state WHERE room_id = ? AND user_id = ?`).run(conversationId, userId);
    return removed;
  }

  updateConversationMemberRole(conversationId: string, tenantId: string, userId: string, role: ConversationMemberRole): boolean {
    const conv = this.getConversation(conversationId);
    if (!conv || conv.tenantId !== tenantId) return false;
    const current = this.db
      .prepare(`SELECT role FROM conversation_members WHERE conversation_id = ? AND tenant_id = ? AND user_id = ?`)
      .get(conversationId, tenantId, userId) as { role?: string } | undefined;
    if (!current) return false;
    if (conv.kind === "group") {
      if (current.role === "owner" && role !== "owner") {
        const owners = this.db
          .prepare(`SELECT COUNT(*) AS count FROM conversation_members WHERE conversation_id = ? AND role = 'owner'`)
          .get(conversationId) as { count?: number };
        if (Number(owners.count ?? 0) <= 1) return false;
      }
    } else if (conv.userId === userId) {
      return false;
    }
    return this.db
      .prepare(`UPDATE conversation_members SET role = ? WHERE conversation_id = ? AND tenant_id = ? AND user_id = ?`)
      .run(role, conversationId, tenantId, userId).changes > 0;
  }

  listConversationMembers(conversationId: string): ConversationMember[] {
    const rows = this.db
      .prepare(
        `SELECT m.conversation_id, m.tenant_id, m.user_id, m.role, m.added_by, m.created_at, u.display_name, u.telegram_id
         FROM conversation_members m LEFT JOIN users u ON u.id = m.user_id
         WHERE m.conversation_id = ? ORDER BY m.created_at ASC`,
      )
      .all(conversationId) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      conversationId: String(row.conversation_id),
      tenantId: String(row.tenant_id),
      userId: String(row.user_id),
      role: (row.role === "owner" || row.role === "viewer" ? row.role : "editor") as ConversationMemberRole,
      ...(row.added_by ? { addedBy: String(row.added_by) } : {}),
      ...(row.display_name ? { displayName: String(row.display_name) } : {}),
      ...(row.telegram_id ? { telegramId: String(row.telegram_id) } : {}),
      createdAt: String(row.created_at),
    }));
  }

  touchConversation(id: string, title?: string): void {
    const ts = this.nowIso;
    if (title) this.db.prepare(`UPDATE conversations SET updated_at = ?, title = ? WHERE id = ?`).run(ts, title, id);
    else this.db.prepare(`UPDATE conversations SET updated_at = ? WHERE id = ?`).run(ts, id);
  }


  // ---------- spaces/rooms ----------
  getSpace(id: string, tenantId: string): Space | null {
    const row = this.db.prepare(`SELECT * FROM spaces WHERE id = ? AND tenant_id = ?`).get(id, tenantId) as Record<string, unknown> | undefined;
    return row ? rowToSpace(row) : null;
  }

  getSpaceMembership(spaceId: string, userId: string): SpaceMember | null {
    const row = this.db
      .prepare(
        `SELECT m.*, u.display_name, u.telegram_id FROM space_members m
         LEFT JOIN users u ON u.id = m.user_id
         WHERE m.space_id = ? AND m.user_id = ?`,
      )
      .get(spaceId, userId) as Record<string, unknown> | undefined;
    return row ? rowToSpaceMember(row) : null;
  }

  createSpace(input: { tenantId: string; ownerUserId: string; name: string; kind?: SpaceKind; icon?: string; withDefaultRooms?: boolean }): Space {
    const id = shortId("sp");
    const ts = this.nowIso;
    const name = input.name.trim().slice(0, 80) || "Основное";
    const kind = input.kind ?? "other";
    this.db
      .prepare(
        `INSERT INTO spaces (id, tenant_id, name, kind, icon, created_by, settings_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, '{"adminSeesAll":false}', ?, ?)`,
      )
      .run(id, input.tenantId, name, kind, input.icon ?? null, input.ownerUserId, ts, ts);
    this.db
      .prepare(`INSERT OR IGNORE INTO space_members (space_id, tenant_id, user_id, role, added_by, created_at) VALUES (?, ?, ?, 'space_owner', ?, ?)`)
      .run(id, input.tenantId, input.ownerUserId, input.ownerUserId, ts);
    this.appendAudit({ tenantId: input.tenantId, userId: input.ownerUserId, action: "space.created", targetType: "space", targetId: id, meta: { name, kind } });
    if (input.withDefaultRooms) {
      this.createDefaultRoomsForSpace({ tenantId: input.tenantId, spaceId: id, creatorId: input.ownerUserId, template: kind === "family" ? "family" : kind === "personal" ? "personal" : "business" });
    }
    return this.getSpace(id, input.tenantId)!;
  }

  listSpacesForUser(tenantId: string, userId: string): Array<Space & { role: SpaceRole; roomCount: number; unreadCount: number }> {
    const access = this.roomAccessSql("c", userId);
    const unreadSql = this.unreadEventSql("e", "rs");
    const rows = this.db
      .prepare(
        `SELECT sp.*, m.role AS member_role,
           COALESCE(counts.room_count, 0) AS room_count,
           COALESCE(counts.unread_count, 0) AS unread_count
         FROM spaces sp
         JOIN space_members m ON m.space_id = sp.id AND m.user_id = ?
         LEFT JOIN (
           SELECT c.space_id,
             COUNT(*) AS room_count,
             COALESCE(SUM((
               SELECT COUNT(*) FROM conversation_events e
               WHERE e.conversation_id = c.id AND ${unreadSql}
             )), 0) AS unread_count
           FROM conversations c
           LEFT JOIN room_user_state rs ON rs.room_id = c.id AND rs.tenant_id = c.tenant_id AND rs.user_id = ?
           WHERE c.tenant_id = ? AND c.kind = 'group'
             AND COALESCE(c.archived, 0) = 0 AND COALESCE(c.archived_at, '') = ''
             AND ${access.sql}
           GROUP BY c.space_id
         ) counts ON counts.space_id = sp.id
         WHERE sp.tenant_id = ? AND sp.archived_at IS NULL
         ORDER BY sp.updated_at DESC`,
      )
      .all(userId, userId, tenantId, ...access.params, tenantId) as Array<Record<string, unknown>>;
    return rows.map((row) => {
      const space = rowToSpace(row);
      const role = (row.member_role === "space_owner" || row.member_role === "space_admin" || row.member_role === "viewer" || row.member_role === "guest" ? row.member_role : "member") as SpaceRole;
      return {
        ...space,
        role,
        roomCount: Number(row.room_count ?? 0),
        unreadCount: Number(row.unread_count ?? 0),
      };
    });
  }

  updateSpace(id: string, tenantId: string, patch: { name?: string; icon?: string; settings?: Partial<{ adminSeesAll: boolean }> }): Space | null {
    const cur = this.getSpace(id, tenantId);
    if (!cur) return null;
    const settings = { ...cur.settings, ...(patch.settings ?? {}) };
    this.db
      .prepare(`UPDATE spaces SET name = ?, icon = ?, settings_json = ?, admin_sees_all = ?, updated_at = ? WHERE id = ? AND tenant_id = ?`)
      .run(
        patch.name !== undefined ? patch.name.trim().slice(0, 80) : cur.name,
        patch.icon !== undefined ? patch.icon.slice(0, 8) : cur.icon ?? null,
        JSON.stringify(settings),
        settings.adminSeesAll ? 1 : 0,
        this.nowIso,
        id,
        tenantId,
      );
    return this.getSpace(id, tenantId);
  }

  archiveSpace(id: string, tenantId: string, actorId: string): Space | null {
    const cur = this.getSpace(id, tenantId);
    if (!cur) return null;
    const ts = this.nowIso;
    const tx = this.db.transaction(() => {
      this.db.prepare(`UPDATE spaces SET archived_at = ?, updated_at = ? WHERE id = ? AND tenant_id = ?`).run(ts, ts, id, tenantId);
      this.db
        .prepare(`UPDATE conversations SET archived = 1, archived_at = COALESCE(archived_at, ?), updated_at = ? WHERE tenant_id = ? AND space_id = ? AND kind = 'group'`)
        .run(ts, ts, tenantId, id);
    });
    tx();
    this.appendAudit({ tenantId, userId: actorId, action: "space.archived", targetType: "space", targetId: id });
    return this.getSpace(id, tenantId);
  }

  listSpaceMembers(spaceId: string): SpaceMember[] {
    const rows = this.db
      .prepare(
        `SELECT m.*, u.display_name, u.telegram_id FROM space_members m
         JOIN users u ON u.id = m.user_id WHERE m.space_id = ? ORDER BY m.created_at ASC`,
      )
      .all(spaceId) as Array<Record<string, unknown>>;
    return rows.map(rowToSpaceMember);
  }

  addSpaceMember(input: { spaceId: string; tenantId: string; userId: string; role: SpaceRole; addedBy: string }): SpaceMember {
    const target = this.getUser(input.userId);
    if (!target || target.tenantId !== input.tenantId) throw new Error("user_not_found");
    this.db
      .prepare(
        `INSERT INTO space_members (space_id, tenant_id, user_id, role, added_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(space_id, user_id) DO UPDATE SET role = excluded.role, added_by = excluded.added_by`,
      )
      .run(input.spaceId, input.tenantId, input.userId, input.role, input.addedBy, this.nowIso);
    this.appendAudit({ tenantId: input.tenantId, userId: input.addedBy, action: "space.member.add", targetType: "space", targetId: input.spaceId, meta: { userId: input.userId, role: input.role } });
    return this.getSpaceMembership(input.spaceId, input.userId)!;
  }

  updateSpaceMemberRole(input: { spaceId: string; tenantId: string; userId: string; role: SpaceRole }): SpaceMember | null {
    const current = this.getSpaceMembership(input.spaceId, input.userId);
    if (!current || current.tenantId !== input.tenantId) return null;
    if (current.role === "space_owner" && input.role !== "space_owner") {
      const owners = this.db
        .prepare(`SELECT COUNT(*) AS count FROM space_members WHERE space_id = ? AND role = 'space_owner'`)
        .get(input.spaceId) as { count?: number };
      if (Number(owners.count ?? 0) <= 1) return null;
    }
    this.db.prepare(`UPDATE space_members SET role = ? WHERE space_id = ? AND user_id = ?`).run(input.role, input.spaceId, input.userId);
    return this.getSpaceMembership(input.spaceId, input.userId);
  }

  removeSpaceMember(input: { spaceId: string; tenantId: string; actorId: string; userId: string }): { ok: boolean; reason?: "last_owner" | "owns_rooms" | "not_found" } {
    const current = this.getSpaceMembership(input.spaceId, input.userId);
    if (!current || current.tenantId !== input.tenantId) return { ok: false, reason: "not_found" };
    if (current.role === "space_owner") {
      const owners = this.db
        .prepare(`SELECT COUNT(*) AS count FROM space_members WHERE space_id = ? AND role = 'space_owner'`)
        .get(input.spaceId) as { count?: number };
      if (Number(owners.count ?? 0) <= 1) return { ok: false, reason: "last_owner" };
    }
    const ownsRooms = this.db
      .prepare(
        `SELECT c.id FROM conversations c
         JOIN conversation_members owner ON owner.conversation_id = c.id AND owner.user_id = ? AND owner.role = 'owner'
         WHERE c.tenant_id = ? AND c.space_id = ? AND c.kind = 'group'
           AND EXISTS (
             SELECT 1 FROM conversation_members other
             WHERE other.conversation_id = c.id AND other.user_id <> ?
           )
           AND NOT EXISTS (
             SELECT 1 FROM conversation_members other_owner
             WHERE other_owner.conversation_id = c.id AND other_owner.user_id <> ? AND other_owner.role = 'owner'
           )
         LIMIT 1`,
      )
      .get(input.userId, input.tenantId, input.spaceId, input.userId, input.userId) as { id?: string } | undefined;
    if (ownsRooms) return { ok: false, reason: "owns_rooms" };
    const ts = this.nowIso;
    const tx = this.db.transaction(() => {
      this.db
        .prepare(
          `DELETE FROM conversation_members WHERE user_id = ? AND conversation_id IN
             (SELECT id FROM conversations WHERE tenant_id = ? AND space_id = ? AND kind = 'group')`,
        )
        .run(input.userId, input.tenantId, input.spaceId);
      this.db
        .prepare(
          `DELETE FROM room_user_state WHERE user_id = ? AND room_id IN
             (SELECT id FROM conversations WHERE tenant_id = ? AND space_id = ? AND kind = 'group')`,
        )
        .run(input.userId, input.tenantId, input.spaceId);
      this.db.prepare(`DELETE FROM space_members WHERE space_id = ? AND user_id = ?`).run(input.spaceId, input.userId);
      this.db
        .prepare(
          `UPDATE conversations SET archived = 1, archived_at = COALESCE(archived_at, ?), updated_at = ?
           WHERE tenant_id = ? AND space_id = ? AND kind = 'group' AND archived_at IS NULL
             AND room_type <> 'direct' AND room_visibility <> 'space'
             AND NOT EXISTS (SELECT 1 FROM conversation_members cm WHERE cm.conversation_id = conversations.id)`,
        )
        .run(ts, ts, input.tenantId, input.spaceId);
      this.db
        .prepare(
          `UPDATE conversations SET archived = 1, archived_at = COALESCE(archived_at, ?), updated_at = ?
           WHERE tenant_id = ? AND space_id = ? AND kind = 'group' AND archived_at IS NULL
             AND room_type = 'direct'
             AND (SELECT COUNT(*) FROM conversation_members cm WHERE cm.conversation_id = conversations.id) < 2`,
        )
        .run(ts, ts, input.tenantId, input.spaceId);
    });
    tx();
    this.appendAudit({ tenantId: input.tenantId, userId: input.actorId, action: "space.member.remove", targetType: "space", targetId: input.spaceId, meta: { userId: input.userId } });
    return { ok: true };
  }

  createRoom(input: {
    tenantId: string;
    spaceId: string;
    creatorId: string;
    title: string;
    icon?: string;
    description?: string;
    type?: "group" | "direct";
    visibility?: "members" | "space";
    postingMode?: "all_members" | "owners_only";
    aiMode?: "off" | "mention_only" | "always";
    memberIds?: string[];
    roomKey?: string;
  }): Room {
    const type = input.type ?? "group";
    const dbAiMode = input.aiMode === "off" ? "silent" : input.aiMode ?? "mention_only";
    const memberIds = [...new Set(input.memberIds ?? [])].filter((userId) => userId && userId !== input.creatorId);
    for (const userId of memberIds) {
      const member = this.getSpaceMembership(input.spaceId, userId);
      if (!member || member.tenantId !== input.tenantId) throw new Error("user_not_in_space");
    }
    const room = this.createConversation({
      tenantId: input.tenantId,
      userId: input.creatorId,
      channel: "pwa",
      title: input.title.trim().slice(0, 80) || "Комната",
      kind: "group",
      ...(input.roomKey ? { roomKey: input.roomKey } : {}),
      ...(input.icon ? { roomIcon: input.icon.slice(0, 8) } : {}),
      ...(input.description ? { roomDescription: input.description.slice(0, 240) } : {}),
      announcementsOnly: input.postingMode === "owners_only",
      aiMode: dbAiMode,
      proactiveReminders: true,
      createdBy: input.creatorId,
      spaceId: input.spaceId,
      roomType: type,
      roomVisibility: input.visibility ?? "members",
      postingMode: input.postingMode ?? "all_members",
    });
    for (const userId of memberIds) {
      this.addConversationMember({ conversationId: room.id, tenantId: input.tenantId, userId, role: "editor", addedBy: input.creatorId });
      this.appendConversationEvent(room.id, "room.member.added", { roomId: room.id, userId, role: "editor", addedBy: input.creatorId });
    }
    this.appendAudit({ tenantId: input.tenantId, userId: input.creatorId, action: "room.created", targetType: "room", targetId: room.id, meta: { spaceId: input.spaceId, type } });
    return this.getRoom(room.id, input.tenantId)!;
  }

  createDefaultRoomsForSpace(input: { tenantId: string; spaceId: string; creatorId: string; template: "business" | "family" | "personal" }): Room[] {
    const templates: Record<string, Array<{ key: string; icon: string; title: string; description: string; visibility: "members" | "space"; postingMode: "all_members" | "owners_only" }>> = {
      business: [
        { key: "general", icon: "📢", title: "Общая комната", description: "Объявления и важная информация для всех сотрудников", visibility: "space", postingMode: "owners_only" },
        { key: "barista", icon: "☕", title: "Бариста", description: "Рабочие вопросы, рецептуры и приготовление кофе", visibility: "space", postingMode: "all_members" },
        { key: "supplies", icon: "📦", title: "Поставки и закупки", description: "Заказы, остатки и поставщики", visibility: "space", postingMode: "all_members" },
        { key: "equipment", icon: "🔧", title: "Оборудование", description: "Неисправности, обслуживание и технические вопросы", visibility: "space", postingMode: "all_members" },
        { key: "ideas", icon: "💡", title: "Идеи и предложения", description: "Улучшения и новые решения", visibility: "space", postingMode: "all_members" },
      ],
      family: [
        { key: "family", icon: "🏠", title: "Семейная комната", description: "Общие планы и новости семьи", visibility: "space", postingMode: "all_members" },
        { key: "plans", icon: "📅", title: "Планы", description: "Поездки, встречи и важные даты", visibility: "space", postingMode: "all_members" },
      ],
      personal: [
        { key: "notes", icon: "📝", title: "Заметки", description: "Личные заметки и идеи", visibility: "members", postingMode: "all_members" },
      ],
    };
    const list = templates[input.template] ?? templates.business!;
    const existing = this.db
      .prepare(`SELECT room_key FROM conversations WHERE tenant_id = ? AND space_id = ? AND room_key IS NOT NULL`)
      .all(input.tenantId, input.spaceId) as Array<{ room_key?: string }>;
    const present = new Set(existing.map((row) => String(row.room_key)));
    for (const item of list) {
      if (present.has(item.key)) continue;
      this.createRoom({
        tenantId: input.tenantId,
        spaceId: input.spaceId,
        creatorId: input.creatorId,
        title: item.title,
        icon: item.icon,
        description: item.description,
        visibility: item.visibility,
        postingMode: item.postingMode,
        aiMode: "mention_only",
        roomKey: item.key,
      });
    }
    const rows = this.db
      .prepare(`SELECT id FROM conversations WHERE tenant_id = ? AND space_id = ? AND kind = 'group' AND room_key IS NOT NULL ORDER BY created_at ASC`)
      .all(input.tenantId, input.spaceId) as Array<{ id?: string }>;
    return rows.map((row) => this.getRoom(String(row.id), input.tenantId)).filter((room): room is Room => Boolean(room));
  }

  getRoom(id: string, tenantId: string): Room | null {
    const row = this.db.prepare(`SELECT * FROM conversations WHERE id = ? AND tenant_id = ? AND kind = 'group'`).get(id, tenantId) as Record<string, unknown> | undefined;
    return row ? rowToRoom(row) : null;
  }

  getRoomAccessContext(roomId: string, tenantId: string, userId: string): RoomAccessContext | null {
    const row = this.db
      .prepare(
        `SELECT c.*,
           s.id AS joined_space_id,
           s.tenant_id AS joined_space_tenant_id,
           s.name AS joined_space_name,
           s.kind AS joined_space_kind,
           s.icon AS joined_space_icon,
           s.created_by AS joined_space_created_by,
           s.settings_json AS joined_space_settings_json,
           s.admin_sees_all AS joined_space_admin_sees_all,
           s.created_at AS joined_space_created_at,
           s.updated_at AS joined_space_updated_at,
           s.archived_at AS joined_space_archived_at,
           m.role AS joined_membership_role,
           m.added_by AS joined_membership_added_by,
           m.created_at AS joined_membership_created_at,
           u.display_name AS joined_membership_display_name,
           u.telegram_id AS joined_membership_telegram_id,
           cm.role AS joined_explicit_role
         FROM conversations c
         JOIN spaces s ON s.id = c.space_id AND s.tenant_id = c.tenant_id
         JOIN space_members m ON m.space_id = s.id AND m.tenant_id = s.tenant_id AND m.user_id = ?
         LEFT JOIN users u ON u.id = m.user_id
         LEFT JOIN conversation_members cm ON cm.conversation_id = c.id AND cm.user_id = ?
         WHERE c.id = ? AND c.tenant_id = ? AND c.kind = 'group'
           AND s.archived_at IS NULL`,
      )
      .get(userId, userId, roomId, tenantId) as Record<string, unknown> | undefined;
    if (!row) return null;
    const room = rowToRoom(row);
    const space = rowToSpace({
      id: row.joined_space_id,
      tenant_id: row.joined_space_tenant_id,
      name: row.joined_space_name,
      kind: row.joined_space_kind,
      icon: row.joined_space_icon,
      created_by: row.joined_space_created_by,
       settings_json: row.joined_space_settings_json,
       admin_sees_all: row.joined_space_admin_sees_all,
       created_at: row.joined_space_created_at,
      updated_at: row.joined_space_updated_at,
      archived_at: row.joined_space_archived_at,
    });
    const membership = rowToSpaceMember({
      space_id: row.joined_space_id,
      tenant_id: row.joined_space_tenant_id,
      user_id: userId,
      role: row.joined_membership_role,
      added_by: row.joined_membership_added_by,
      display_name: row.joined_membership_display_name,
      telegram_id: row.joined_membership_telegram_id,
      created_at: row.joined_membership_created_at,
    });
    const explicitRole = row.joined_explicit_role === "owner" || row.joined_explicit_role === "editor" || row.joined_explicit_role === "viewer"
      ? row.joined_explicit_role
      : null;
    return { room, space, membership, explicitRole };
  }

  listRoomsForUser(input: { tenantId: string; spaceId: string; userId: string; includeArchived?: boolean }): RoomSummary[] {
    const space = this.getSpace(input.spaceId, input.tenantId);
    if (!space || space.archivedAt) return [];
    const membership = this.getSpaceMembership(input.spaceId, input.userId);
    if (!membership) return [];
    const rows = this.db
      .prepare(
        `SELECT c.*,
           cm.role AS explicit_role,
           COALESCE(rs.last_read_seq, 0) AS last_read_seq,
           COALESCE((
             SELECT COUNT(*) FROM conversation_events e
             WHERE e.conversation_id = c.id AND e.type = 'message.created'
               AND e.seq > COALESCE(rs.last_read_seq, 0)
               AND (e.message_id IS NULL OR EXISTS (
                 SELECT 1 FROM messages unread_message
                 WHERE unread_message.id = e.message_id AND unread_message.deleted_at IS NULL
               ))
           ), 0) AS unread_count,
           lm.id AS last_message_id,
           lm.author_id AS last_message_author_id,
           lm.author_type AS last_message_author_type,
           lm.content AS last_message_content,
           lm.created_at AS last_message_created_at
         FROM conversations c
         LEFT JOIN conversation_members cm ON cm.conversation_id = c.id AND cm.user_id = ?
         LEFT JOIN room_user_state rs ON rs.room_id = c.id AND rs.tenant_id = c.tenant_id AND rs.user_id = ?
         LEFT JOIN messages lm ON lm.id = (
           SELECT m.id FROM messages m
           WHERE m.conversation_id = c.id AND m.deleted_at IS NULL
           ORDER BY m.created_at DESC LIMIT 1
         )
         WHERE c.tenant_id = ? AND c.space_id = ? AND c.kind = 'group'
           ${input.includeArchived ? "" : "AND c.archived_at IS NULL AND COALESCE(c.archived, 0) = 0"}
         ORDER BY c.updated_at DESC`,
      )
      .all(input.userId, input.userId, input.tenantId, input.spaceId) as Array<Record<string, unknown>>;
    const result: RoomSummary[] = [];
    for (const row of rows) {
      const room = rowToRoom(row);
      const explicitRole = row.explicit_role ? String(row.explicit_role) : null;
      const role = resolveEffectiveRoomRole({
        roomVisibility: room.visibility,
        space,
        spaceRole: membership.role,
        explicitRole,
      });
      if (!role) continue;
      if (membership.role === "guest" && !explicitRole) continue;
      const lastMessage = row.last_message_id
        ? {
            id: String(row.last_message_id),
            ...(row.last_message_author_id ? { authorId: String(row.last_message_author_id) } : {}),
            authorType: (row.last_message_author_type === "assistant" || row.last_message_author_type === "system" || row.last_message_author_type === "tool" || row.last_message_author_type === "telegram"
              ? row.last_message_author_type
              : "user") as MessageAuthorType,
            preview: String(row.last_message_content ?? "").slice(0, 160),
            createdAt: String(row.last_message_created_at),
          }
        : undefined;
      result.push({
        ...room,
        role,
        unreadCount: Number(row.unread_count ?? 0),
        lastReadSeq: Number(row.last_read_seq ?? 0),
        ...(lastMessage ? { lastMessage } : {}),
      });
    }
    return result;
  }

  updateRoom(id: string, tenantId: string, patch: {
    title?: string; icon?: string; description?: string;
    visibility?: "members" | "space"; postingMode?: "all_members" | "owners_only"; aiMode?: "off" | "mention_only" | "always";
  }): Room | null {
    const cur = this.getRoom(id, tenantId);
    if (!cur) return null;
    const dbAiMode = patch.aiMode === "off" ? "silent" : patch.aiMode === "always" ? "always" : patch.aiMode === "mention_only" ? "mention_only" : cur.aiMode === "off" ? "silent" : cur.aiMode;
    this.db
      .prepare(
        `UPDATE conversations SET title = ?, room_icon = ?, room_description = ?, room_visibility = ?, posting_mode = ?, announcements_only = ?, ai_mode = ?, updated_at = ? WHERE id = ? AND tenant_id = ? AND kind = 'group'`,
      )
      .run(
        patch.title !== undefined ? patch.title.trim().slice(0, 80) : cur.title,
        patch.icon !== undefined ? patch.icon.slice(0, 8) : cur.icon ?? null,
        patch.description !== undefined ? patch.description.slice(0, 240) : cur.description ?? null,
        patch.visibility ?? cur.visibility,
        patch.postingMode ?? cur.postingMode,
        (patch.postingMode ?? cur.postingMode) === "owners_only" ? 1 : 0,
        dbAiMode,
        this.nowIso,
        id,
        tenantId,
      );
    return this.getRoom(id, tenantId);
  }

  archiveRoom(id: string, tenantId: string, actorId: string): Room | null {
    const cur = this.getRoom(id, tenantId);
    if (!cur) return null;
    const ts = this.nowIso;
    this.db
      .prepare(`UPDATE conversations SET archived = 1, archived_at = COALESCE(archived_at, ?), updated_by = ?, updated_at = ? WHERE id = ? AND tenant_id = ? AND kind = 'group'`)
      .run(ts, actorId, ts, id, tenantId);
    this.appendConversationEvent(id, "room.archived", { roomId: id, archivedAt: ts, actorId });
    this.appendAudit({ tenantId, userId: actorId, action: "room.archived", targetType: "room", targetId: id });
    return this.getRoom(id, tenantId);
  }

  getRoomMember(roomId: string, userId: string): RoomMember | null {
    const row = this.db
      .prepare(
        `SELECT m.*, u.display_name, u.telegram_id FROM conversation_members m
         LEFT JOIN users u ON u.id = m.user_id WHERE m.conversation_id = ? AND m.user_id = ?`,
      )
      .get(roomId, userId) as Record<string, unknown> | undefined;
    return row ? rowToRoomMember(row) : null;
  }

  listRoomMembers(roomId: string): RoomMember[] {
    const rows = this.db
      .prepare(
        `SELECT m.*, u.display_name, u.telegram_id FROM conversation_members m
         LEFT JOIN users u ON u.id = m.user_id WHERE m.conversation_id = ? ORDER BY m.created_at ASC`,
      )
      .all(roomId) as Array<Record<string, unknown>>;
    return rows.map(rowToRoomMember);
  }

  addRoomMember(input: { roomId: string; tenantId: string; userId: string; role: RoomMemberRole; addedBy: string }): RoomMember {
    const room = this.getRoom(input.roomId, input.tenantId);
    if (!room) throw new Error("room_not_found");
    if (room.type === "direct") throw new Error("direct_member_limit");
    const membership = this.getSpaceMembership(room.spaceId, input.userId);
    if (!membership || membership.tenantId !== input.tenantId) throw new Error("user_not_in_space");
    this.addConversationMember({ conversationId: input.roomId, tenantId: input.tenantId, userId: input.userId, role: input.role, addedBy: input.addedBy });
    this.appendConversationEvent(input.roomId, "room.member.added", { roomId: input.roomId, userId: input.userId, role: input.role, addedBy: input.addedBy });
    this.appendAudit({ tenantId: input.tenantId, userId: input.addedBy, action: "room.member.add", targetType: "room", targetId: input.roomId, meta: { userId: input.userId, role: input.role } });
    return this.getRoomMember(input.roomId, input.userId)!;
  }

  updateRoomMemberRole(input: { roomId: string; tenantId: string; userId: string; role: RoomMemberRole }): RoomMember | null {
    const room = this.getRoom(input.roomId, input.tenantId);
    if (!room || room.type === "direct") return null;
    const current = this.db
      .prepare(`SELECT role FROM conversation_members WHERE conversation_id = ? AND tenant_id = ? AND user_id = ?`)
      .get(input.roomId, input.tenantId, input.userId) as { role?: string } | undefined;
    if (!current) return null;
    if (current.role === "owner" && input.role !== "owner") {
      const owners = this.db
        .prepare(`SELECT COUNT(*) AS count FROM conversation_members WHERE conversation_id = ? AND role = 'owner'`)
        .get(input.roomId) as { count?: number };
      if (Number(owners.count ?? 0) <= 1) return null;
    }
    this.db.prepare(`UPDATE conversation_members SET role = ? WHERE conversation_id = ? AND tenant_id = ? AND user_id = ?`).run(input.role, input.roomId, input.tenantId, input.userId);
    this.appendConversationEvent(input.roomId, "room.member.role_changed", { roomId: input.roomId, userId: input.userId, role: input.role });
    return this.getRoomMember(input.roomId, input.userId);
  }

  removeRoomMember(input: { roomId: string; tenantId: string; actorId: string; userId: string }): { ok: boolean; reason?: "last_owner" | "direct_member" | "not_found" } {
    const room = this.getRoom(input.roomId, input.tenantId);
    if (!room) return { ok: false, reason: "not_found" };
    if (room.type === "direct") return { ok: false, reason: "direct_member" };
    const current = this.db
      .prepare(`SELECT role FROM conversation_members WHERE conversation_id = ? AND tenant_id = ? AND user_id = ?`)
      .get(input.roomId, input.tenantId, input.userId) as { role?: string } | undefined;
    if (!current) return { ok: false, reason: "not_found" };
    if (current.role === "owner") {
      const owners = this.db
        .prepare(`SELECT COUNT(*) AS count FROM conversation_members WHERE conversation_id = ? AND role = 'owner'`)
        .get(input.roomId) as { count?: number };
      if (Number(owners.count ?? 0) <= 1) return { ok: false, reason: "last_owner" };
    }
    this.db.prepare(`DELETE FROM conversation_members WHERE conversation_id = ? AND tenant_id = ? AND user_id = ?`).run(input.roomId, input.tenantId, input.userId);
    this.db.prepare(`DELETE FROM room_user_state WHERE room_id = ? AND user_id = ?`).run(input.roomId, input.userId);
    this.appendConversationEvent(input.roomId, "room.member.removed", { roomId: input.roomId, userId: input.userId, removedBy: input.actorId });
    if (room.visibility !== "space") {
      const remaining = this.db
        .prepare(`SELECT COUNT(*) AS count FROM conversation_members WHERE conversation_id = ? AND tenant_id = ?`)
        .get(input.roomId, input.tenantId) as { count?: number };
      if (Number(remaining.count ?? 0) === 0) this.archiveRoom(input.roomId, input.tenantId, input.actorId);
    }
    this.appendAudit({ tenantId: input.tenantId, userId: input.actorId, action: "room.member.remove", targetType: "room", targetId: input.roomId, meta: { userId: input.userId } });
    return { ok: true };
  }

  leaveRoom(input: { roomId: string; tenantId: string; userId: string }): { ok: boolean; archived?: boolean; reason?: "last_owner" | "not_found" } {
    const room = this.getRoom(input.roomId, input.tenantId);
    if (!room) return { ok: false, reason: "not_found" };
    const current = this.db
      .prepare(`SELECT role FROM conversation_members WHERE conversation_id = ? AND tenant_id = ? AND user_id = ?`)
      .get(input.roomId, input.tenantId, input.userId) as { role?: string } | undefined;
    if (!current) return { ok: false, reason: "not_found" };
    if (current.role === "owner") {
      const owners = this.db
        .prepare(`SELECT COUNT(*) AS count FROM conversation_members WHERE conversation_id = ? AND role = 'owner'`)
        .get(input.roomId) as { count?: number };
      if (Number(owners.count ?? 0) <= 1) return { ok: false, reason: "last_owner" };
    }
    this.db.prepare(`DELETE FROM conversation_members WHERE conversation_id = ? AND tenant_id = ? AND user_id = ?`).run(input.roomId, input.tenantId, input.userId);
    this.db.prepare(`DELETE FROM room_user_state WHERE room_id = ? AND user_id = ?`).run(input.roomId, input.userId);
    const remaining = this.db
      .prepare(`SELECT COUNT(*) AS count FROM conversation_members WHERE conversation_id = ? AND tenant_id = ?`)
      .get(input.roomId, input.tenantId) as { count?: number };
    const left = Number(remaining.count ?? 0);
    const shouldArchive = room.type === "direct" ? left < 2 : room.visibility !== "space" && left === 0;
    this.appendConversationEvent(input.roomId, "room.member.removed", { roomId: input.roomId, userId: input.userId, removedBy: input.userId });
    if (shouldArchive) this.archiveRoom(input.roomId, input.tenantId, input.userId);
    return { ok: true, ...(shouldArchive ? { archived: true } : {}) };
  }

  findOrCreateDirectRoom(input: { tenantId: string; spaceId: string; creatorId: string; targetUserId: string }): { room: Room; created: boolean } {
    if (input.creatorId === input.targetUserId) throw new Error("direct_self");
    const creator = this.getSpaceMembership(input.spaceId, input.creatorId);
    const target = this.getSpaceMembership(input.spaceId, input.targetUserId);
    if (!creator || creator.tenantId !== input.tenantId || creator.role === "guest") throw new Error("user_not_in_space");
    if (!target || target.tenantId !== input.tenantId || target.role === "guest") throw new Error("user_not_in_space");
    const directKey = [input.creatorId, input.targetUserId].sort().join(":");
    const findExisting = (): Room | null => {
      const row = this.db
        .prepare(
          `SELECT id FROM conversations WHERE tenant_id = ? AND space_id = ? AND kind = 'group'
           AND room_type = 'direct' AND direct_key = ? AND archived_at IS NULL LIMIT 1`,
        )
        .get(input.tenantId, input.spaceId, directKey) as { id?: string } | undefined;
      return row?.id ? this.getRoom(String(row.id), input.tenantId) : null;
    };
    const existing = findExisting();
    if (existing) return { room: existing, created: false };
    let conv: Conversation;
    try {
      const targetUser = this.getUser(input.targetUserId);
      conv = this.createConversation({
        tenantId: input.tenantId,
        userId: input.creatorId,
        channel: "pwa",
        title: targetUser?.displayName || "Личный чат",
        kind: "group",
        aiMode: "mention_only",
        createdBy: input.creatorId,
        spaceId: input.spaceId,
        roomType: "direct",
        roomVisibility: "members",
        postingMode: "all_members",
        directKey,
      });
    } catch {
      const raced = findExisting();
      if (raced) return { room: raced, created: false };
      throw new Error("direct_create_failed");
    }
    this.db
      .prepare(`UPDATE conversation_members SET role = 'editor' WHERE conversation_id = ? AND user_id = ?`)
      .run(conv.id, input.creatorId);
    this.db
      .prepare(
        `INSERT OR IGNORE INTO conversation_members (conversation_id, tenant_id, user_id, role, added_by, created_at)
         VALUES (?, ?, ?, 'editor', ?, ?)`,
      )
      .run(conv.id, input.tenantId, input.targetUserId, input.creatorId, this.nowIso);
    this.appendAudit({ tenantId: input.tenantId, userId: input.creatorId, action: "room.created", targetType: "room", targetId: conv.id, meta: { spaceId: input.spaceId, type: "direct" } });
    return { room: this.getRoom(conv.id, input.tenantId)!, created: true };
  }

  getRoomUserState(roomId: string, tenantId: string, userId: string): RoomUserState {
    const row = this.db
      .prepare(`SELECT * FROM room_user_state WHERE room_id = ? AND tenant_id = ? AND user_id = ?`)
      .get(roomId, tenantId, userId) as Record<string, unknown> | undefined;
    if (row) return rowToRoomUserState(row);
    return { roomId, tenantId, userId, notificationMode: "all", notificationModeExplicit: false, lastReadSeq: 0, updatedAt: this.nowIso };
  }

  listRoomUserStates(roomId: string, tenantId: string): RoomUserState[] {
    const rows = this.db
      .prepare(`SELECT * FROM room_user_state WHERE room_id = ? AND tenant_id = ?`)
      .all(roomId, tenantId) as Array<Record<string, unknown>>;
    return rows.map(rowToRoomUserState);
  }

  listRoomNotificationRecipients(input: { roomId: string; tenantId: string; mentionedUserIds?: string[] }): string[] {
    const room = this.getRoom(input.roomId, input.tenantId);
    if (!room) return [];
    const recipients = new Set<string>();
    const memberRows = this.db
      .prepare(`SELECT user_id FROM conversation_members WHERE conversation_id = ? AND tenant_id = ?`)
      .all(input.roomId, input.tenantId) as Array<{ user_id?: string }>;
    for (const row of memberRows) {
      if (row.user_id) recipients.add(String(row.user_id));
    }
    if (room.visibility === "space") {
      const spaceRows = this.db
        .prepare(`SELECT user_id FROM space_members WHERE space_id = ? AND tenant_id = ? AND role <> 'guest'`)
        .all(room.spaceId, input.tenantId) as Array<{ user_id?: string }>;
      for (const row of spaceRows) {
        if (row.user_id) recipients.add(String(row.user_id));
      }
    }
    for (const userId of input.mentionedUserIds ?? []) {
      if (userId) recipients.add(userId);
    }
    return [...recipients];
  }

  upsertRoomUserState(input: { roomId: string; tenantId: string; userId: string; notificationMode?: RoomNotificationMode; lastReadSeq?: number }): RoomUserState {
    const cur = this.getRoomUserState(input.roomId, input.tenantId, input.userId);
    const mode = input.notificationMode ?? cur.notificationMode;
    const explicit = input.notificationMode !== undefined ? true : cur.notificationModeExplicit === true;
    const lastRead = Math.max(cur.lastReadSeq, input.lastReadSeq ?? cur.lastReadSeq);
    const ts = this.nowIso;
    const lastReadAt = lastRead > cur.lastReadSeq || (lastRead > 0 && !cur.lastReadAt) ? ts : (cur.lastReadAt ?? null);
    this.db
      .prepare(
        `INSERT INTO room_user_state (room_id, tenant_id, user_id, notification_mode, notification_mode_explicit, last_read_seq, last_read_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(room_id, user_id) DO UPDATE SET
           notification_mode = excluded.notification_mode,
           notification_mode_explicit = excluded.notification_mode_explicit,
           last_read_seq = excluded.last_read_seq,
           last_read_at = CASE WHEN excluded.last_read_seq > room_user_state.last_read_seq THEN excluded.last_read_at ELSE room_user_state.last_read_at END,
           updated_at = excluded.updated_at`,
      )
      .run(input.roomId, input.tenantId, input.userId, mode, explicit ? 1 : 0, lastRead, lastReadAt, ts, ts);
    return {
      roomId: input.roomId,
      tenantId: input.tenantId,
      userId: input.userId,
      notificationMode: mode,
      notificationModeExplicit: explicit,
      lastReadSeq: lastRead,
      ...(lastReadAt ? { lastReadAt } : {}),
      updatedAt: ts,
    };
  }

  markRoomRead(input: { roomId: string; tenantId: string; userId: string; seq?: number; messageIds?: string[]; source?: string }): RoomUserState {
    const latest = this.latestConversationEventSeq(input.roomId);
    const current = this.getRoomUserState(input.roomId, input.tenantId, input.userId);
    const messageOnly = input.messageIds !== undefined && input.seq === undefined;
    const requested = input.seq !== undefined ? Math.max(0, Math.floor(input.seq)) : latest;
    const seq = messageOnly ? current.lastReadSeq : Math.min(requested, latest);
    const state = this.upsertRoomUserState({
      roomId: input.roomId,
      tenantId: input.tenantId,
      userId: input.userId,
      ...(messageOnly ? {} : { lastReadSeq: seq }),
    });
    if (input.messageIds?.length) {
      this.markMessagesRead({
        tenantId: input.tenantId,
        userId: input.userId,
        roomId: input.roomId,
        messageIds: input.messageIds,
        source: input.source ?? "room_open",
      });
    }
    if (!messageOnly) this.markNotificationsReadForRoom(input.tenantId, input.userId, input.roomId, seq);
    if (!messageOnly && state.lastReadSeq !== current.lastReadSeq) {
      this.appendConversationEvent(input.roomId, "room.read.updated", {
        roomId: input.roomId,
        userId: input.userId,
        lastReadSeq: state.lastReadSeq,
        source: input.source ?? "room_open",
      });
    }
    return state;
  }

  markMessagesRead(input: {
    tenantId: string;
    userId: string;
    roomId: string;
    messageIds: string[];
    source?: string;
  }): number {
    const ids = [...new Set(input.messageIds.filter((id) => typeof id === "string" && id.length > 0))].slice(0, 2000);
    if (ids.length === 0) return 0;
    const placeholders = ids.map(() => "?").join(",");
    const rows = this.db
      .prepare(
        `SELECT id FROM messages
         WHERE conversation_id = ? AND deleted_at IS NULL AND id IN (${placeholders})`,
      )
      .all(input.roomId, ...ids) as Array<{ id: string }>;
    const valid = rows.map((row) => row.id);
    if (valid.length === 0) return 0;
    const ts = this.nowIso;
    const insert = this.db.prepare(
      `INSERT OR IGNORE INTO message_reads (tenant_id, conversation_id, user_id, message_id, read_at, source)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    let inserted = 0;
    this.runInTransaction(() => {
      this.upsertRoomUserState({ roomId: input.roomId, tenantId: input.tenantId, userId: input.userId });
      for (const messageId of valid) {
        inserted += insert.run(input.tenantId, input.roomId, input.userId, messageId, ts, input.source ?? "viewport").changes;
      }
    });
    this.markNotificationsReadForMessages(input.tenantId, input.userId, valid);
    return inserted;
  }

  markNotificationsReadForMessages(tenantId: string, userId: string, messageIds: string[]): number {
    const ids = [...new Set(messageIds.filter((id) => typeof id === "string" && id.length > 0))];
    if (ids.length === 0) return 0;
    const rows = this.db
      .prepare(`SELECT id, payload_json, message_id FROM notifications WHERE tenant_id = ? AND user_id = ? AND read_at IS NULL`)
      .all(tenantId, userId) as Array<{ id: string; payload_json: string; message_id?: string | null }>;
    const wanted = new Set(ids);
    const matched = rows
      .filter((row) => {
        if (row.message_id && wanted.has(row.message_id)) return true;
        const payload = parseJson<{ data?: Record<string, unknown> }>(row.payload_json, {});
        const messageId = payload.data?.messageId;
        return typeof messageId === "string" && wanted.has(messageId);
      })
      .map((row) => row.id);
    if (matched.length === 0) return 0;
    const ts = this.nowIso;
    const update = this.db.prepare(
      `UPDATE notifications
       SET read_at = ?, next_reminder_at = NULL,
           status = CASE WHEN status IN ('pending', 'sending') THEN 'cancelled' ELSE status END
       WHERE id = ? AND tenant_id = ? AND user_id = ? AND read_at IS NULL`,
    );
    return this.runInTransaction(() => {
      let changed = 0;
      for (const id of matched) changed += update.run(ts, id, tenantId, userId).changes;
      return changed;
    });
  }

  markAllIncomingRead(tenantId: string, userId: string): { rooms: number; messages: number; notifications: number } {
    const rooms = this.listAccessibleRoomIds(tenantId, userId);
    let roomUpdates = 0;
    let messages = 0;
    let notifications = 0;
    this.runInTransaction(() => {
      for (const roomId of rooms) {
        const before = this.getRoomUserState(roomId, tenantId, userId);
        const latest = this.latestConversationEventSeq(roomId);
        const after = this.upsertRoomUserState({ roomId, tenantId, userId, lastReadSeq: latest });
        if (after.lastReadSeq !== before.lastReadSeq) {
          roomUpdates += 1;
          messages += this.countUnreadRoomEvents(roomId, before.lastReadSeq);
          this.appendConversationEvent(roomId, "room.read.updated", {
            roomId,
            userId,
            lastReadSeq: after.lastReadSeq,
            source: "read_all",
          });
        }
        notifications += this.markNotificationsReadForRoom(tenantId, userId, roomId);
      }
      notifications += this.markAllNotificationsRead(tenantId, userId);
    });
    return { rooms: roomUpdates, messages, notifications };
  }

  private listAccessibleRoomIds(tenantId: string, userId: string): string[] {
    const access = this.conversationAccessSql("c", userId);
    const rows = this.db
      .prepare(`SELECT c.id FROM conversations c WHERE c.tenant_id = ? AND c.kind = 'group' AND ${access.sql}`)
      .all(tenantId, ...access.params) as Array<{ id?: string }>;
    return rows.map((row) => String(row.id ?? "")).filter(Boolean);
  }

  getNotificationSummary(tenantId: string, userId: string): {
    badgeCount: number;
    unreadMessages: number;
    unreadOtherNotifications: number;
    rooms: Array<{ roomId: string; unreadCount: number }>;
  } {
    const access = this.conversationAccessSql("c", userId);
    const rows = this.db
      .prepare(
        `SELECT c.id AS room_id, COUNT(*) AS unread_count
         FROM conversations c
         JOIN conversation_events e ON e.conversation_id = c.id AND e.type = 'message.created'
         JOIN messages m ON m.id = e.message_id AND m.deleted_at IS NULL
         LEFT JOIN room_user_state rs ON rs.room_id = c.id AND rs.tenant_id = c.tenant_id AND rs.user_id = ?
         WHERE c.tenant_id = ? AND c.kind = 'group'
           AND ${access.sql}
           AND e.seq > COALESCE(rs.last_read_seq, 0)
           AND (m.author_id IS NULL OR m.author_id <> ?)
           AND NOT EXISTS (
             SELECT 1 FROM message_reads mr
             WHERE mr.tenant_id = c.tenant_id AND mr.user_id = ? AND mr.message_id = m.id
           )
         GROUP BY c.id
         ORDER BY unread_count DESC`,
      )
      .all(userId, tenantId, ...access.params, userId, userId) as Array<{ room_id: string; unread_count: number }>;
    const rooms = rows.map((row) => ({ roomId: String(row.room_id), unreadCount: Number(row.unread_count ?? 0) })).filter((row) => row.unreadCount > 0);
    const unreadMessages = rooms.reduce((sum, room) => sum + room.unreadCount, 0);
    const other = this.db
      .prepare(
        `SELECT COUNT(*) AS c FROM notifications
         WHERE tenant_id = ? AND user_id = ? AND read_at IS NULL
           AND status IN ('pending', 'sending', 'delivered', 'partial')
           AND (kind <> 'chat' OR room_id IS NULL)`,
      )
      .get(tenantId, userId) as { c?: number } | undefined;
    const unreadOtherNotifications = Number(other?.c ?? 0);
    return {
      badgeCount: unreadMessages + unreadOtherNotifications,
      unreadMessages,
      unreadOtherNotifications,
      rooms,
    };
  }

  countUnreadRoomEvents(roomId: string, lastReadSeq: number): number {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS count FROM conversation_events e
         WHERE e.conversation_id = ? AND e.seq > ? AND e.type = 'message.created'
           AND (e.message_id IS NULL OR EXISTS (
             SELECT 1 FROM messages unread_message
             WHERE unread_message.id = e.message_id AND unread_message.deleted_at IS NULL
           ))`,
      )
      .get(roomId, lastReadSeq) as { count?: number };
    return Number(row.count ?? 0);
  }

  createRoomInvite(input: { tenantId: string; spaceId: string; roomId: string; createdBy: string; role: "editor" | "viewer"; ttlMs?: number; maxUses?: number }): RoomInviteCreated {
    const token = randomBytes(24).toString("base64url");
    const id = shortId("rinv");
    const expiresAt = new Date(this.now().getTime() + (input.ttlMs ?? 7 * 86_400_000)).toISOString();
    const maxUses = Math.max(1, Math.floor(input.maxUses ?? 1));
    this.db
      .prepare(
        `INSERT INTO room_invites (id, tenant_id, space_id, room_id, role, token_hash, created_by, expires_at, max_uses, used_count, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
      )
      .run(id, input.tenantId, input.spaceId, input.roomId, input.role, hash(token), input.createdBy, expiresAt, maxUses, this.nowIso);
    this.appendAudit({ tenantId: input.tenantId, userId: input.createdBy, action: "room.invite.create", targetType: "room", targetId: input.roomId, meta: { role: input.role, maxUses } });
    const invite = this.getRoomInviteByTokenHash(hash(token))!;
    return { invite, token, url: `/app/?invite=${encodeURIComponent(token)}` };
  }

  getRoomInviteByTokenHash(tokenHash: string): RoomInvite | null {
    const row = this.db.prepare(`SELECT * FROM room_invites WHERE token_hash = ?`).get(tokenHash) as Record<string, unknown> | undefined;
    return row ? rowToRoomInvite(row) : null;
  }

  listRoomInvites(roomId: string): RoomInvite[] {
    const rows = this.db.prepare(`SELECT * FROM room_invites WHERE room_id = ? ORDER BY created_at DESC LIMIT 200`).all(roomId) as Array<Record<string, unknown>>;
    return rows.map(rowToRoomInvite);
  }

  revokeRoomInvite(input: { roomId: string; inviteId: string; actorId: string }): boolean {
    const ts = this.nowIso;
    const changed = this.db
      .prepare(`UPDATE room_invites SET revoked_at = ? WHERE id = ? AND room_id = ? AND revoked_at IS NULL`)
      .run(ts, input.inviteId, input.roomId).changes > 0;
    if (changed) {
      const row = this.db.prepare(`SELECT tenant_id FROM room_invites WHERE id = ?`).get(input.inviteId) as { tenant_id?: string } | undefined;
      if (row?.tenant_id) this.appendAudit({ tenantId: String(row.tenant_id), userId: input.actorId, action: "room.invite.revoke", targetType: "room", targetId: input.roomId, meta: { inviteId: input.inviteId } });
    }
    return changed;
  }

  redeemRoomInvite(input: { token: string; userId: string; tenantId: string }): { room: Room; alreadyMember: boolean; spaceMembershipCreated: boolean } {
    const tx = this.db.transaction(() => {
      const row = this.db
        .prepare(`SELECT * FROM room_invites WHERE token_hash = ?`)
        .get(hash(input.token)) as Record<string, unknown> | undefined;
      if (!row) throw new Error("room_invite_invalid");
      const invite = rowToRoomInvite(row);
      if (invite.tenantId !== input.tenantId || invite.revokedAt || invite.expiresAt <= this.nowIso || invite.usedCount >= invite.maxUses) {
        throw new Error("room_invite_invalid");
      }
      const room = this.getRoom(invite.roomId, input.tenantId);
      const space = this.getSpace(invite.spaceId, input.tenantId);
      if (!room || room.archivedAt || room.spaceId !== invite.spaceId || !space || space.archivedAt) throw new Error("room_invite_invalid");
      const existing = this.db
        .prepare(`SELECT 1 AS ok FROM conversation_members WHERE conversation_id = ? AND user_id = ?`)
        .get(invite.roomId, input.userId) as { ok?: number } | undefined;
      if (existing) return { room, alreadyMember: true, spaceMembershipCreated: false };
      let spaceMembershipCreated = false;
      const member = this.getSpaceMembership(invite.spaceId, input.userId);
      if (!member) {
        this.db
          .prepare(
            `INSERT INTO space_members (space_id, tenant_id, user_id, role, added_by, created_at)
             VALUES (?, ?, ?, 'guest', ?, ?)`,
          )
          .run(invite.spaceId, input.tenantId, input.userId, invite.createdBy, this.nowIso);
        spaceMembershipCreated = true;
      }
      const effectiveInviteRole = member?.role === "viewer" ? "viewer" : invite.role;
      this.addConversationMember({ conversationId: invite.roomId, tenantId: input.tenantId, userId: input.userId, role: effectiveInviteRole, addedBy: invite.createdBy });
      this.db.prepare(`UPDATE room_invites SET used_count = used_count + 1 WHERE id = ?`).run(invite.id);
      this.appendConversationEvent(invite.roomId, "room.member.added", { roomId: invite.roomId, userId: input.userId, role: effectiveInviteRole, addedBy: invite.createdBy });
      this.appendAudit({ tenantId: input.tenantId, userId: input.userId, action: "room.invite.redeem", targetType: "room", targetId: invite.roomId, meta: { inviteId: invite.id, role: effectiveInviteRole } });
      return { room, alreadyMember: false, spaceMembershipCreated };
    });
    return tx();
  }

  getRoomTelegramBinding(roomId: string, tenantId?: string): RoomTelegramBinding | null {
    const row = (tenantId
      ? this.db.prepare(`SELECT * FROM room_telegram_bindings WHERE room_id = ? AND tenant_id = ?`).get(roomId, tenantId)
      : this.db.prepare(`SELECT * FROM room_telegram_bindings WHERE room_id = ?`).get(roomId)) as Record<string, unknown> | undefined;
    return row ? rowToRoomTelegramBinding(row) : null;
  }

  getRoomTelegramBindingByChat(chatId: string): RoomTelegramBinding | null {
    const row = this.db
      .prepare(`SELECT * FROM room_telegram_bindings WHERE chat_id = ? ORDER BY updated_at DESC LIMIT 1`)
      .get(chatId) as Record<string, unknown> | undefined;
    return row ? rowToRoomTelegramBinding(row) : null;
  }

  upsertRoomTelegramBinding(input: {
    roomId: string;
    tenantId: string;
    chatId: string;
    mode: RoomTelegramSyncMode;
    createdBy: string;
  }): RoomTelegramBinding {
    if (!this.getRoom(input.roomId, input.tenantId)) throw new Error("room_not_found");
    const conflict = this.db
      .prepare(`SELECT room_id FROM room_telegram_bindings WHERE chat_id = ? AND room_id != ?`)
      .get(input.chatId, input.roomId) as { room_id?: string } | undefined;
    if (conflict) throw new Error("telegram_chat_already_bound");
    const ts = this.nowIso;
    this.db
      .prepare(
        `INSERT INTO room_telegram_bindings (room_id, tenant_id, chat_id, mode, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(room_id) DO UPDATE SET
           tenant_id = excluded.tenant_id,
           chat_id = excluded.chat_id,
           mode = excluded.mode,
           updated_at = excluded.updated_at`,
      )
      .run(input.roomId, input.tenantId, input.chatId, input.mode, input.createdBy, ts, ts);
    return this.getRoomTelegramBinding(input.roomId, input.tenantId)!;
  }

  deleteRoomTelegramBinding(roomId: string, tenantId: string): boolean {
    return this.db.prepare(`DELETE FROM room_telegram_bindings WHERE room_id = ? AND tenant_id = ?`).run(roomId, tenantId).changes > 0;
  }

  enqueueRoomTelegramOutbound(input: {
    tenantId: string;
    roomId: string;
    chatId: string;
    messageId: string;
  }): { delivery: RoomTelegramDelivery; created: boolean } {
    const existing = this.db
      .prepare(
        `SELECT * FROM room_telegram_deliveries
         WHERE room_id = ? AND direction = 'outbound' AND message_id = ?`,
      )
      .get(input.roomId, input.messageId) as Record<string, unknown> | undefined;
    if (existing) return { delivery: rowToRoomTelegramDelivery(existing), created: false };
    const id = shortId("rtd");
    const ts = this.nowIso;
    this.db
      .prepare(
        `INSERT INTO room_telegram_deliveries
         (id, tenant_id, room_id, direction, chat_id, message_id, status, attempts, next_attempt_at, created_at, updated_at)
         VALUES (?, ?, ?, 'outbound', ?, ?, 'pending', 0, ?, ?, ?)`,
      )
      .run(id, input.tenantId, input.roomId, input.chatId, input.messageId, ts, ts, ts);
    return { delivery: rowToRoomTelegramDelivery(this.db.prepare(`SELECT * FROM room_telegram_deliveries WHERE id = ?`).get(id) as Record<string, unknown>), created: true };
  }

  claimDueRoomTelegramDeliveries(nowIso: string, limit = 20): RoomTelegramOutboundDelivery[] {
    const rows = this.db
      .prepare(
        `SELECT d.*, m.content AS message_content
         FROM room_telegram_deliveries d
         LEFT JOIN messages m ON m.id = d.message_id
         WHERE d.direction = 'outbound' AND d.status = 'pending'
           AND (d.next_attempt_at IS NULL OR d.next_attempt_at <= ?)
         ORDER BY d.created_at ASC LIMIT ?`,
      )
      .all(nowIso, Math.min(Math.max(limit, 1), 200)) as Array<Record<string, unknown>>;
    if (rows.length === 0) return [];
    const claim = this.db.transaction(() =>
      rows.map((row) => {
        const id = String(row.id);
        this.db
          .prepare(`UPDATE room_telegram_deliveries SET status = 'sending', attempts = attempts + 1, updated_at = ? WHERE id = ? AND status = 'pending'`)
          .run(nowIso, id);
        const delivery = rowToRoomTelegramDelivery({ ...row, status: "sending", attempts: Number(row.attempts ?? 0) + 1, updated_at: nowIso });
        return {
          ...delivery,
          ...(typeof row.message_content === "string" ? { messageContent: row.message_content } : {}),
        };
      }),
    );
    return claim();
  }

  finishRoomTelegramDelivery(
    id: string,
    status: "delivered" | "failed" | "pending",
    options: { error?: string; nextAttemptAt?: string } = {},
  ): void {
    const ts = this.nowIso;
    if (status === "delivered") {
      this.db
        .prepare(`UPDATE room_telegram_deliveries SET status = 'delivered', error = NULL, next_attempt_at = NULL, delivered_at = ?, updated_at = ? WHERE id = ?`)
        .run(ts, ts, id);
      return;
    }
    if (status === "pending") {
      this.db
        .prepare(`UPDATE room_telegram_deliveries SET status = 'pending', error = ?, next_attempt_at = ?, updated_at = ? WHERE id = ?`)
        .run(options.error ?? null, options.nextAttemptAt ?? ts, ts, id);
      return;
    }
    this.db
      .prepare(`UPDATE room_telegram_deliveries SET status = 'failed', error = ?, next_attempt_at = NULL, updated_at = ? WHERE id = ?`)
      .run(options.error ?? null, ts, id);
  }

  recordRoomTelegramInbound(input: {
    tenantId: string;
    roomId: string;
    chatId: string;
    telegramMessageId: string;
    messageId: string;
  }): void {
    const ts = this.nowIso;
    this.db
      .prepare(
        `INSERT OR IGNORE INTO room_telegram_deliveries
         (id, tenant_id, room_id, direction, chat_id, message_id, telegram_message_id, status, attempts, created_at, updated_at, delivered_at)
         VALUES (?, ?, ?, 'inbound', ?, ?, ?, 'delivered', 1, ?, ?, ?)`,
      )
      .run(shortId("rtd"), input.tenantId, input.roomId, input.chatId, input.messageId, input.telegramMessageId, ts, ts, ts);
  }

  listRoomMessages(input: { roomId: string; limit?: number; before?: string; rootOnly?: boolean }): RoomMessage[] {
    const rows = this.listMessages(input.roomId, {
      ...(input.limit !== undefined ? { limit: input.limit } : {}),
      ...(input.before ? { before: input.before } : {}),
      rootOnly: input.rootOnly !== false,
    });
    if (rows.length === 0) return [];
    const ids = rows.map((message) => message.id);
    const placeholders = ids.map(() => "?").join(", ");
    const mentionRows = this.db
      .prepare(`SELECT message_id, user_id FROM message_mentions WHERE message_id IN (${placeholders})`)
      .all(...ids) as Array<{ message_id?: string; user_id?: string }>;
    const mentionsByMessage = new Map<string, string[]>();
    for (const row of mentionRows) {
      const messageId = String(row.message_id ?? "");
      if (!messageId) continue;
      const list = mentionsByMessage.get(messageId) ?? [];
      list.push(String(row.user_id ?? ""));
      mentionsByMessage.set(messageId, list);
    }
    const rootIds = rows.filter((message) => !message.threadRootId).map((message) => message.id);
    const replyCounts = new Map<string, number>();
    if (rootIds.length > 0) {
      const rootPlaceholders = rootIds.map(() => "?").join(", ");
      const replyRows = this.db
        .prepare(`SELECT thread_root_id, COUNT(*) AS count FROM messages WHERE thread_root_id IN (${rootPlaceholders}) GROUP BY thread_root_id`)
        .all(...rootIds) as Array<{ thread_root_id?: string; count?: number }>;
      for (const row of replyRows) {
        const rootId = String(row.thread_root_id ?? "");
        if (rootId) replyCounts.set(rootId, Number(row.count ?? 0));
      }
    }
    return rows.map((message) => {
      const mentionedUserIds = mentionsByMessage.get(message.id) ?? [];
      return {
        ...message,
        authorType: message.authorType ?? "user",
        ...(mentionedUserIds.length ? { mentionedUserIds } : {}),
        ...(!message.threadRootId ? { replyCount: replyCounts.get(message.id) ?? 0 } : {}),
      };
    });
  }

  listThreadRepliesForRoom(rootMessageId: string, limit = 200): RoomMessage[] {
    return this.listThreadReplies(rootMessageId, limit).map((message) => ({
      ...message,
      authorType: message.authorType ?? "user",
    }));
  }

  softDeleteMessage(input: { messageId: string; tenantId: string; actorId: string; reason?: string }): RoomMessage | null {
    const msg = this.getMessage(input.messageId);
    if (!msg) return null;
    const conv = this.getConversation(msg.conversationId);
    if (!conv || conv.tenantId !== input.tenantId) return null;
    const ts = this.nowIso;
    const attachmentRows = this.db
      .prepare(`SELECT path FROM attachments WHERE message_id = ? AND tenant_id = ?`)
      .all(input.messageId, input.tenantId) as Array<{ path?: string }>;
    this.runInTransaction(() => {
      this.db
        .prepare(`UPDATE messages SET deleted_at = ?, deleted_by = ?, content = '', attachments_json = NULL WHERE id = ?`)
        .run(ts, input.actorId, input.messageId);
      this.db
        .prepare(`UPDATE attachments SET status = 'deleted', conversation_id = NULL, message_id = NULL WHERE message_id = ? AND tenant_id = ?`)
        .run(input.messageId, input.tenantId);
      this.db.prepare(`DELETE FROM message_mentions WHERE message_id = ?`).run(input.messageId);
      this.appendConversationEvent(msg.conversationId, "room.message.deleted", { roomId: msg.conversationId, messageId: input.messageId, deletedAt: ts, actorId: input.actorId, ...(input.reason ? { reason: input.reason } : {}) });
      this.appendAudit({ tenantId: input.tenantId, userId: input.actorId, action: "room.message.delete", targetType: "message", targetId: input.messageId, meta: { roomId: msg.conversationId } });
    });
    for (const attachment of attachmentRows) {
      if (!attachment.path) continue;
      try {
        fs.rmSync(attachment.path, { force: true });
        fs.rmSync(`${attachment.path}.thumb.jpg`, { force: true });
        const dir = path.dirname(attachment.path);
        const prefix = `${path.basename(attachment.path)}.page-`;
        for (const name of fs.readdirSync(dir)) {
          if (name.startsWith(prefix)) fs.rmSync(path.join(dir, name), { force: true });
        }
      } catch {
        /* file may already be gone */
      }
    }
    const updated = this.getMessage(input.messageId);
    return updated ? { ...updated, authorType: updated.authorType ?? "user" } : null;
  }

  bindRoomAttachments(input: { tenantId: string; roomId: string; messageId: string; uploaderId: string; attachmentIds: string[] }): AttachmentRecord[] {
    const tx = this.db.transaction(() => {
      const bound: AttachmentRecord[] = [];
      for (const id of input.attachmentIds) {
        const row = this.db.prepare(`SELECT * FROM attachments WHERE id = ? AND tenant_id = ?`).get(id, input.tenantId) as Record<string, unknown> | undefined;
        const record = row ? rowToAttachment(row) : null;
        if (!record || record.userId !== input.uploaderId || record.status === "deleted") throw new Error("attachment_not_found");
        if (record.status === "attached") {
          if (record.conversationId === input.roomId && record.messageId === input.messageId) {
            bound.push(record);
            continue;
          }
          throw new Error("attachment_already_bound");
        }
        if (record.conversationId && record.conversationId !== input.roomId) throw new Error("attachment_already_bound");
        this.db
          .prepare(`UPDATE attachments SET conversation_id = ?, message_id = ?, status = 'attached', expires_at = NULL WHERE id = ? AND tenant_id = ? AND user_id = ?`)
          .run(input.roomId, input.messageId, id, input.tenantId, input.uploaderId);
        bound.push(this.getAttachment(id)!);
      }
      return bound;
    });
    return tx();
  }

  cleanupPendingAttachments(nowIsoValue: string, olderThanMs: number): number {
    const threshold = new Date(Date.parse(nowIsoValue) - olderThanMs).toISOString();
    const rows = this.db
      .prepare(`SELECT * FROM attachments WHERE status IN ('pending', 'deleted') AND conversation_id IS NULL AND created_at < ?`)
      .all(threshold) as Array<Record<string, unknown>>;
    let count = 0;
    for (const row of rows) {
      const id = String(row.id ?? "");
      if (!/^[A-Za-z0-9_-]+$/.test(id)) continue;
      const referenced = this.db
        .prepare(`SELECT 1 AS ok FROM messages WHERE attachments_json LIKE ? LIMIT 1`)
        .get(`%"id":"${id}"%`) as { ok?: number } | undefined;
      if (referenced) continue;
      const filePath = String(row.path ?? "");
      if (filePath) {
        try { if (fs.existsSync(filePath)) fs.unlinkSync(filePath); } catch { /* ignore */ }
      }
      this.db.prepare(`DELETE FROM attachments WHERE id = ?`).run(id);
      count++;
    }
    return count;
  }

  appendMessage(input: {
    conversationId: string;
    turnId?: string;
    role: Message["role"];
    kind?: Message["kind"];
    authorId?: string;
    authorName?: string;
    authorType?: MessageAuthorType;
    content: string;
    addressedToAi?: boolean;
    replyToMessageId?: string;
    threadRootId?: string | null;
    attachments?: Message["attachments"];
    ui?: Message["ui"];
    metadata?: Record<string, unknown>;
    mentionedUserIds?: string[];
    /** R-28: idempotent append (e.g. reminder messages) — a duplicate key returns the existing row. */
    idempotencyKey?: string;
  }): Message {
    return this.runInTransaction(() => {
    if (input.idempotencyKey) {
      const existing = this.db
        .prepare(`SELECT * FROM messages WHERE conversation_id = ? AND idempotency_key = ?`)
        .get(input.conversationId, input.idempotencyKey) as Record<string, unknown> | undefined;
      if (existing) return rowToMessage(existing);
    }
    const parent = input.replyToMessageId ? this.getMessage(input.replyToMessageId) : null;
    if (input.replyToMessageId && (!parent || parent.conversationId !== input.conversationId)) {
      throw new Error("invalid_reply_to_message");
    }
    const turnRootRow = input.turnId
      ? this.db.prepare(`SELECT thread_root_id FROM turns WHERE id = ?`).get(input.turnId) as { thread_root_id?: string } | undefined
      : undefined;
    let threadRootId: string | null;
    if (input.threadRootId === null) {
      threadRootId = null;
    } else if (input.threadRootId !== undefined) {
      if (!input.threadRootId) throw new Error("invalid_thread_root");
      let root = this.getMessage(input.threadRootId);
      let guard = 0;
      while (root?.threadRootId) {
        guard += 1;
        if (guard > 16) throw new Error("invalid_thread_root");
        root = this.getMessage(root.threadRootId);
      }
      if (!root || root.conversationId !== input.conversationId) throw new Error("invalid_thread_root");
      threadRootId = root.id;
    } else {
      threadRootId = parent ? (parent.threadRootId ?? parent.id) : turnRootRow?.thread_root_id ?? null;
    }
    const id = shortId("m");
    const authorType = input.authorType ?? (input.role === "assistant" ? "assistant" : input.role === "system" ? "system" : input.role === "tool" ? "tool" : "user");
    const ts = this.nowIso;
    this.db
      .prepare(
        `INSERT INTO messages (id, conversation_id, turn_id, role, kind, author_id, author_name, author_type, content, addressed_to_ai, reply_to_message_id, thread_root_id, attachments_json, ui_json, metadata_json, idempotency_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.conversationId,
        input.turnId ?? null,
        input.role,
        input.kind ?? "text",
        input.authorId ?? null,
        input.authorName?.trim() || null,
        authorType,
        input.content,
        input.addressedToAi ? 1 : 0,
        input.replyToMessageId ?? null,
        threadRootId,
        input.attachments ? JSON.stringify(input.attachments) : null,
        input.ui === undefined ? null : JSON.stringify(input.ui),
        input.metadata === undefined ? null : JSON.stringify(input.metadata),
        input.idempotencyKey ?? null,
        ts,
      );
    const mentions = [...new Set(input.mentionedUserIds ?? [])];
    for (const userId of mentions) {
      this.db
        .prepare(`INSERT OR IGNORE INTO message_mentions (message_id, conversation_id, user_id, created_at) VALUES (?, ?, ?, ?)`)
        .run(id, input.conversationId, userId, ts);
    }
    for (const attachment of input.attachments ?? []) {
      this.db
        .prepare(`UPDATE attachments SET conversation_id = ?, message_id = ?, status = 'attached', expires_at = NULL WHERE id = ? AND conversation_id IS NULL`)
        .run(input.conversationId, id, attachment.id);
    }
    this.touchConversation(input.conversationId);
    const row = this.db.prepare(`SELECT * FROM messages WHERE id = ?`).get(id) as Record<string, unknown>;
    const message = rowToMessage(row);
    const event = this.appendConversationEvent(input.conversationId, "message.created", {
      messageId: message.id,
      role: message.role,
      kind: message.kind,
      authorType,
      ...(message.authorId ? { authorId: message.authorId } : {}),
      content: message.content,
      ...(message.replyToMessageId ? { replyToMessageId: message.replyToMessageId } : {}),
      ...(message.threadRootId ? { threadRootId: message.threadRootId } : {}),
      ...(mentions.length ? { mentionedUserIds: mentions } : {}),
      ...(message.ui !== undefined ? { ui: message.ui } : {}),
    });
    if (input.role === "user" && input.authorId) {
      const conv = this.getConversation(input.conversationId);
      if (conv?.kind === "group") {
        this.upsertRoomUserState({ roomId: input.conversationId, tenantId: conv.tenantId, userId: input.authorId, lastReadSeq: event.seq });
      }
    }
    return message;
    });
  }

  appendConversationEvent(conversationId: string, type: string, payload: Record<string, unknown>): { id: number; conversationId: string; seq: number; type: string; payload: Record<string, unknown>; createdAt: string } {
    const messageId = typeof payload.messageId === "string" && payload.messageId ? payload.messageId : null;
    const tx = this.db.transaction(() => {
      const row = this.db.prepare(`SELECT COALESCE(MAX(seq), 0) AS seq FROM conversation_events WHERE conversation_id = ?`).get(conversationId) as { seq: number };
      const seq = Number(row.seq) + 1;
      const ts = this.nowIso;
      const info = this.db
        .prepare(`INSERT INTO conversation_events (conversation_id, seq, type, message_id, payload_json, created_at) VALUES (?, ?, ?, ?, ?, ?)`)
        .run(conversationId, seq, type, messageId, JSON.stringify(payload), ts);
      return { id: Number(info.lastInsertRowid), conversationId, seq, type, payload, createdAt: ts };
    });
    // STR-2: MAX(seq)+1 и INSERT — read-then-write; при `this.transactionDepth > 0` это savepoint
    // внутри уже immediate-транзакции, иначе — своя immediate-транзакция.
    const event = tx.immediate();
    if (this.transactionDepth > 0) this.pendingConversationEventIds.add(conversationId);
    else this.notify(this.conversationEventListeners, conversationId);
    return event;
  }

  listConversationEvents(conversationId: string, afterSeq = 0, limit = 100): Array<{ id: number; conversationId: string; seq: number; type: string; payload: Record<string, unknown>; createdAt: string }> {
    const rows = this.db
      .prepare(`SELECT * FROM conversation_events WHERE conversation_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?`)
      .all(conversationId, afterSeq, limit) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: Number(row.id),
      conversationId: String(row.conversation_id),
      seq: Number(row.seq),
      type: String(row.type),
      payload: parseJson(row.payload_json as string, {}),
      createdAt: String(row.created_at),
    }));
  }

  latestConversationEventSeq(conversationId: string): number {
    const row = this.db
      .prepare(`SELECT COALESCE(MAX(seq), 0) AS seq FROM conversation_events WHERE conversation_id = ?`)
      .get(conversationId) as { seq: number };
    return Number(row.seq ?? 0);
  }

  getConversationUsageToday(tenantId: string, conversationId: string): number {
    // Roll over at local midnight of the conversation owner (fallback: GRIHA_TZ).
    const conv = this.getConversation(conversationId);
    const tz = (conv ? this.getUser(conv.userId)?.timezone : undefined) || undefined;
    const dayStart = startOfDayInTimeZone(this.now(), tz);
    // conversation_id is written by every call path (turn, subagent, approval); legacy rows
    // without conversation_id still resolve through their turn/job join.
    const row = this.db
      .prepare(
        `SELECT COALESCE(SUM(u.input_tokens + u.output_tokens), 0) AS total
         FROM provider_usage u LEFT JOIN turns t ON t.id = u.turn_id
         WHERE u.tenant_id = ? AND (u.conversation_id = ? OR t.conversation_id = ?) AND u.created_at >= ?`,
      )
      .get(tenantId, conversationId, conversationId, dayStart.toISOString()) as { total?: number } | undefined;
    return Number(row?.total ?? 0);
  }

  listMessages(conversationId: string, opts: { limit?: number; before?: string; rootOnly?: boolean } = {}): Message[] {
    const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
    const rootClause = opts.rootOnly ? " AND thread_root_id IS NULL" : "";
    const rows = (opts.before
      ? this.db
          .prepare(`SELECT * FROM messages WHERE conversation_id = ? AND created_at < ?${rootClause} ORDER BY created_at DESC LIMIT ?`)
          .all(conversationId, opts.before, limit)
      : this.db
          .prepare(`SELECT * FROM messages WHERE conversation_id = ?${rootClause} ORDER BY created_at DESC LIMIT ?`)
          .all(conversationId, limit)) as Array<Record<string, unknown>>;
    return rows.map(rowToMessage).reverse();
  }

  countThreadReplies(rootMessageId: string): number {
    const row = this.db
      .prepare(`SELECT COUNT(*) AS count FROM messages WHERE thread_root_id = ?`)
      .get(rootMessageId) as { count?: number } | undefined;
    return Number(row?.count ?? 0);
  }

  listThreadReplies(rootMessageId: string, limit = 200): Message[] {
    const rows = this.db
      .prepare(`SELECT * FROM messages WHERE thread_root_id = ? ORDER BY created_at ASC LIMIT ?`)
      .all(rootMessageId, Math.min(Math.max(limit, 1), 500)) as Array<Record<string, unknown>>;
    return rows.map(rowToMessage);
  }

  getMessage(id: string): Message | null {
    const row = this.db.prepare(`SELECT * FROM messages WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
    return row ? rowToMessage(row) : null;
  }

  deleteMessage(id: string): boolean {
    return this.db.prepare(`DELETE FROM messages WHERE id = ?`).run(id).changes > 0;
  }

  getRoomAgentProfile(roomId: string, tenantId: string): RoomAgentProfile | null {
    const row = this.db
      .prepare(`SELECT * FROM room_agent_profiles WHERE room_id = ? AND tenant_id = ?`)
      .get(roomId, tenantId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      roomId: String(row.room_id),
      tenantId: String(row.tenant_id),
      instructions: String(row.instructions ?? ""),
      examples: parseRoomAgentExamples(row.examples_json),
      ...(row.persona_name ? { personaName: String(row.persona_name) } : {}),
      ...(row.persona_avatar ? { personaAvatar: String(row.persona_avatar) } : {}),
      ...(row.persona_color ? { personaColor: String(row.persona_color) } : {}),
      ...(row.persona_icon ? { personaIcon: String(row.persona_icon) } : {}),
      ...(Number(row.persona_public ?? 0) === 1 ? { personaPublic: true } : { personaPublic: false }),
      ...(row.updated_by ? { updatedBy: String(row.updated_by) } : {}),
      updatedAt: String(row.updated_at ?? ""),
    };
  }

  upsertRoomAgentProfile(input: {
    roomId: string;
    tenantId: string;
    instructions: string;
    examples: RoomAgentExample[];
    updatedBy: string;
    personaName?: string;
    personaAvatar?: string;
    personaColor?: string;
    personaIcon?: string;
    personaPublic?: boolean;
  }): RoomAgentProfile {
    const ts = this.nowIso;
    const current = this.getRoomAgentProfile(input.roomId, input.tenantId);
    this.db
      .prepare(
        `INSERT INTO room_agent_profiles (room_id, tenant_id, instructions, examples_json, updated_by, updated_at, persona_name, persona_avatar, persona_color, persona_icon, persona_public)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(room_id) DO UPDATE SET
           instructions = excluded.instructions,
           examples_json = excluded.examples_json,
           updated_by = excluded.updated_by,
           updated_at = excluded.updated_at,
           persona_name = excluded.persona_name,
           persona_avatar = excluded.persona_avatar,
           persona_color = excluded.persona_color,
           persona_icon = excluded.persona_icon,
           persona_public = excluded.persona_public`,
      )
      .run(
        input.roomId,
        input.tenantId,
        input.instructions,
        JSON.stringify(input.examples),
        input.updatedBy,
        ts,
        input.personaName ?? current?.personaName ?? null,
        input.personaAvatar ?? current?.personaAvatar ?? null,
        input.personaColor ?? current?.personaColor ?? null,
        input.personaIcon ?? current?.personaIcon ?? null,
        input.personaPublic === undefined ? (current?.personaPublic ? 1 : 0) : input.personaPublic ? 1 : 0,
      );
    return this.getRoomAgentProfile(input.roomId, input.tenantId)!;
  }

  listTenantPersonaProfiles(tenantId: string): RoomAgentProfile[] {
    const rows = this.db
      .prepare(`SELECT room_id FROM room_agent_profiles WHERE tenant_id = ? AND persona_name IS NOT NULL AND persona_name <> '' ORDER BY updated_at DESC`)
      .all(tenantId) as Array<{ room_id?: string }>;
    return rows
      .map((row) => this.getRoomAgentProfile(String(row.room_id ?? ""), tenantId))
      .filter((profile): profile is RoomAgentProfile => Boolean(profile && profile.personaName));
  }

  /** Keep only the part of an assistant message that was actually spoken before a barge-in. */
  updateAssistantMessageContent(input: { id: string; tenantId: string; content: string }): boolean {
    const result = this.db
      .prepare(
        `UPDATE messages SET content = ?
         WHERE id = ? AND role = 'assistant'
           AND conversation_id IN (SELECT id FROM conversations WHERE tenant_id = ?)`,
      )
      .run(input.content, input.id, input.tenantId);
    return Number(result.changes) > 0;
  }

  searchMessages(tenantId: string, userId: string, query: string, limit = 20): Array<{ id: string; conversationId: string; conversationTitle?: string; role: Message["role"]; content: string; createdAt: string }> {
    const escaped = query.replace(/[\\%_]/g, "\\$&");
    const access = this.conversationAccessSql("c", userId);
    const rows = this.db
      .prepare(
        `SELECT m.id, m.conversation_id, m.role, m.content, m.created_at, c.title
         FROM messages m JOIN conversations c ON c.id = m.conversation_id
         WHERE c.tenant_id = ? AND ${access.sql}
           AND COALESCE(c.archived, 0) = 0 AND COALESCE(c.archived_at, '') = ''
           AND m.deleted_at IS NULL AND m.content LIKE ? ESCAPE '\\'
         ORDER BY m.created_at DESC LIMIT ?`,
      )
      .all(tenantId, ...access.params, `%${escaped}%`, Math.min(Math.max(limit, 1), 50)) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.id),
      conversationId: String(row.conversation_id),
      ...(row.title ? { conversationTitle: String(row.title) } : {}),
      role: row.role as Message["role"],
      content: String(row.content),
      createdAt: String(row.created_at),
    }));
  }

  // ---------- turns/events ----------
  createTurn(input: { conversationId: string; userId: string; tenantId: string; channel: Channel; idempotencyKey: string; sessionId?: string; modelConfigId?: string; mode?: DialogueMode; operationMode?: "plan" | "act"; planId?: string; agentProfileId?: string; threadRootId?: string; contextMode?: Turn["contextMode"] }): { turn: Turn; created: boolean } {
    // STR-2: SELECT по idempotency_key → INSERT. Оборачиваем в runInTransaction()
    // (BEGIN IMMEDIATE), иначе два процесса создают два turn с одним ключом.
    return this.runInTransaction(() => {
      const existing = this.db
        .prepare(`SELECT * FROM turns WHERE conversation_id = ? AND idempotency_key = ?`)
        .get(input.conversationId, input.idempotencyKey) as Record<string, unknown> | undefined;
      if (existing) return { turn: rowToTurn(existing), created: false };
      const id = shortId("t");
      this.db
        .prepare(
          `INSERT INTO turns (id, conversation_id, user_id, tenant_id, channel, session_id, status, idempotency_key, model_config_id, mode, operation_mode, context_mode, plan_id, agent_profile_id, thread_root_id, attempts, created_at)
           VALUES (?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
        )
        .run(id, input.conversationId, input.userId, input.tenantId, input.channel, input.sessionId ?? null, input.idempotencyKey, input.modelConfigId ?? null, input.mode ?? "auto", input.operationMode ?? "act", input.contextMode ?? "default", input.planId ?? null, input.agentProfileId ?? null, input.threadRootId ?? null, this.nowIso);
      return { turn: this.getTurn(id)!, created: true };
    });
  }

  getTurn(id: string): Turn | null {
    const row = this.db.prepare(`SELECT * FROM turns WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
    return row ? rowToTurn(row) : null;
  }

  listTurns(conversationId: string, limit = 20): Turn[] {
    const rows = this.db
      .prepare(`SELECT * FROM turns WHERE conversation_id = ? ORDER BY created_at DESC LIMIT ?`)
      .all(conversationId, limit) as Array<Record<string, unknown>>;
    return rows.map(rowToTurn);
  }

  claimNextTurn(workerId: string, leaseMs = 30_000): Turn | null {
    const ts = this.nowIso;
    const leaseUntil = new Date(this.now().getTime() + leaseMs).toISOString();
    const row = this.db
      .prepare(
        `SELECT * FROM turns WHERE status = 'queued' AND (next_attempt_at IS NULL OR next_attempt_at <= ?)
         ORDER BY created_at ASC LIMIT 1`,
      )
      .get(ts) as Record<string, unknown> | undefined;
    if (!row) return null;
    const info = this.db
      .prepare(
        `UPDATE turns SET status = 'running', started_at = COALESCE(started_at, ?), lease_until = ?, worker_id = ?, attempts = attempts + 1
         WHERE id = ? AND status = 'queued'`,
      )
      .run(ts, leaseUntil, workerId, String(row.id));
    if (info.changes === 0) return null;
    return this.getTurn(String(row.id));
  }

  heartbeatTurn(turnId: string, workerId: string, leaseMs = 30_000): void {
    const leaseUntil = new Date(this.now().getTime() + leaseMs).toISOString();
    this.db
      .prepare(`UPDATE turns SET lease_until = ?, worker_id = ? WHERE id = ? AND worker_id = ? AND status = 'running'`)
      .run(leaseUntil, workerId, turnId, workerId);
  }

  waitTurnForApproval(turnId: string): void {
    this.db
      .prepare(`UPDATE turns SET status = 'waiting_approval', lease_until = NULL, worker_id = NULL WHERE id = ?`)
      .run(turnId);
  }

  resumeTurnAfterApproval(turnId: string): boolean {
    const info = this.db
      .prepare(`UPDATE turns SET status = 'queued', next_attempt_at = NULL WHERE id = ? AND status = 'waiting_approval'`)
      .run(turnId);
    return info.changes > 0;
  }

  savePendingTool(input: {
    turnId: string;
    messages: unknown[];
    remaining: Array<{ id: string; name: string; arguments: string }>;
    approvalId?: string;
  }): void {
    this.db
      .prepare(
        `INSERT INTO turn_pending_tools (turn_id, messages_json, remaining_json, approval_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(turn_id) DO UPDATE SET messages_json = excluded.messages_json, remaining_json = excluded.remaining_json,
           approval_id = excluded.approval_id, updated_at = excluded.updated_at`,
      )
      .run(input.turnId, JSON.stringify(input.messages), JSON.stringify(input.remaining), input.approvalId ?? null, this.nowIso, this.nowIso);
  }

  getPendingTool(turnId: string): { turnId: string; messages: unknown[]; remaining: Array<{ id: string; name: string; arguments: string }>; approvalId?: string } | null {
    const row = this.db.prepare(`SELECT * FROM turn_pending_tools WHERE turn_id = ?`).get(turnId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      turnId,
      messages: parseJson(row.messages_json as string, []) as unknown[],
      remaining: parseJson(row.remaining_json as string, []) as Array<{ id: string; name: string; arguments: string }>,
      ...(row.approval_id ? { approvalId: String(row.approval_id) } : {}),
    };
  }

  clearPendingTool(turnId: string): void {
    this.db.prepare(`DELETE FROM turn_pending_tools WHERE turn_id = ?`).run(turnId);
  }

  // ---------- tool effects (R-14: idempotent side-effects on restart/lease reclaim) ----------
  getToolEffect(turnId: string, toolCallId: string): { toolName: string; result: unknown } | null {
    const row = this.db
      .prepare(`SELECT tool_name, result_json FROM tool_effects WHERE turn_id = ? AND tool_call_id = ?`)
      .get(turnId, toolCallId) as { tool_name?: string; result_json?: string } | undefined;
    if (!row) return null;
    return { toolName: String(row.tool_name ?? ""), result: parseJson(row.result_json, null) };
  }

  recordToolEffect(input: { tenantId: string; turnId: string; toolCallId: string; toolName: string; result: unknown }): void {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO tool_effects (tenant_id, turn_id, tool_call_id, tool_name, result_json, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(input.tenantId, input.turnId, input.toolCallId, input.toolName, JSON.stringify(input.result ?? null), this.nowIso);
  }

  // ---------- budget reservations (R-22: no turn exceeds its daily/chat budget) ----------
  /**
   * Atomically reserve tokens against a daily budget before an LLM iteration.
   * Returns the reservation id, or null when `used + reserved + tokens > budget`.
   * `scope` is "personal" (user daily budget) or "conversation" (chat tokenBudgetDaily).
   */
  reserveBudget(input: {
    tenantId: string;
    userId: string;
    conversationId?: string;
    scope: "personal" | "conversation";
    budget: number;
    tokens: number;
    ttlMs?: number;
  }): { id: string } | null {
    if (!(input.budget > 0)) return null;
    const now = this.now();
    const ts = now.toISOString();
    const expiresAt = new Date(now.getTime() + (input.ttlMs ?? 5 * 60_000)).toISOString();
    const reserve = this.db.transaction((): { id: string } | null => {
      this.db.prepare(`DELETE FROM budget_reservations WHERE expires_at <= ?`).run(ts);
      const used = input.scope === "conversation" && input.conversationId
        ? this.getConversationUsageToday(input.tenantId, input.conversationId)
        : this.getUsageSummary(input.tenantId, input.userId, { personalOnly: true }).today.totalTokens;
      const reservedRow = input.scope === "conversation"
        ? this.db
            .prepare(`SELECT COALESCE(SUM(tokens), 0) AS total FROM budget_reservations WHERE scope = 'conversation' AND tenant_id = ? AND conversation_id = ?`)
            .get(input.tenantId, input.conversationId ?? "") as { total?: number } | undefined
        : this.db
            .prepare(`SELECT COALESCE(SUM(tokens), 0) AS total FROM budget_reservations WHERE scope = 'personal' AND tenant_id = ? AND user_id = ?`)
            .get(input.tenantId, input.userId) as { total?: number } | undefined;
      const reserved = Number(reservedRow?.total ?? 0);
      if (used + reserved + input.tokens > input.budget) return null;
      const id = shortId("br");
      this.db
        .prepare(`INSERT INTO budget_reservations (id, tenant_id, user_id, conversation_id, scope, tokens, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(id, input.tenantId, input.userId, input.conversationId ?? null, input.scope, input.tokens, ts, expiresAt);
      return { id };
    });
    return reserve();
  }

  releaseBudgetReservation(id: string): void {
    this.db.prepare(`DELETE FROM budget_reservations WHERE id = ?`).run(id);
  }

  countToolEffects(turnId: string): number {
    const row = this.db.prepare(`SELECT COUNT(*) AS c FROM tool_effects WHERE turn_id = ?`).get(turnId) as { c?: number } | undefined;
    return Number(row?.c ?? 0);
  }

  finishTurn(turnId: string, status: TurnStatus, error?: string): void {
    const ts = this.nowIso;
    this.db
      .prepare(`UPDATE turns SET status = ?, error = ?, finished_at = ?, lease_until = NULL, worker_id = NULL WHERE id = ?`)
      .run(status, error ?? null, ts, turnId);
    this.clearPendingTool(turnId);
  }

  requeueStaleTurns(maxAttempts = 3): number {
    const ts = this.nowIso;
    const stale = this.db
      .prepare(`SELECT * FROM turns WHERE status = 'running' AND lease_until IS NOT NULL AND lease_until <= ?`)
      .all(ts) as Array<Record<string, unknown>>;
    let count = 0;
    for (const row of stale) {
      const attempts = Number(row.attempts ?? 0);
      const next = new Date(this.now().getTime() + Math.min(60_000, 1000 * 2 ** attempts)).toISOString();
      if (this.countToolEffects(String(row.id)) > 0) {
        // A tool batch already produced side-effects: never replay it (no duplicate
        // tasks/reminders, no second LLM payment). The user repeats the request.
        this.finishTurn(String(row.id), "interrupted", "interrupted_after_tool_effects");
        this.appendEvent(String(row.id), "turn.failed", { error: "interrupted_after_tool_effects" });
        this.appendEvent(String(row.id), "done", { status: "interrupted" });
      } else if (attempts >= maxAttempts) {
        this.finishTurn(String(row.id), "failed", "lease_expired_max_attempts");
      } else {
        this.db
          .prepare(`UPDATE turns SET status = 'queued', next_attempt_at = ?, lease_until = NULL, worker_id = NULL WHERE id = ?`)
          .run(next, String(row.id));
      }
      count++;
    }
    return count;
  }

  cancelTurn(turnId: string): Turn | null {
    const turn = this.getTurn(turnId);
    if (!turn) return null;
    if (turn.status === "completed" || turn.status === "failed" || turn.status === "cancelled") return turn;
    this.finishTurn(turnId, "cancelled", "cancelled_by_user");
    this.appendEvent(turnId, "done", { status: "cancelled" });
    return this.getTurn(turnId);
  }

  addSteering(turnId: string, userId: string, text: string): TurnSteeringRecord {
    const id = shortId("st");
    this.db
      .prepare(`INSERT INTO turn_steering (id, turn_id, user_id, text, status, created_at) VALUES (?, ?, ?, ?, 'pending', ?)`)
      .run(id, turnId, userId, text, this.nowIso);
    return this.getSteering(id)!;
  }

  getSteering(id: string): TurnSteeringRecord | null {
    const row = this.db.prepare(`SELECT * FROM turn_steering WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
    return row ? rowToSteering(row) : null;
  }

  listSteering(turnId: string, status?: "pending" | "consumed"): TurnSteeringRecord[] {
    const rows = (status
      ? this.db.prepare(`SELECT * FROM turn_steering WHERE turn_id = ? AND status = ? ORDER BY created_at ASC`).all(turnId, status)
      : this.db.prepare(`SELECT * FROM turn_steering WHERE turn_id = ? ORDER BY created_at ASC`).all(turnId)) as Array<Record<string, unknown>>;
    return rows.map(rowToSteering);
  }

  consumeSteering(turnId: string): TurnSteeringRecord[] {
    const tx = this.db.transaction(() => {
      const pending = this.listSteering(turnId, "pending");
      const ts = this.nowIso;
      for (const item of pending) {
        this.db.prepare(`UPDATE turn_steering SET status = 'consumed', consumed_at = ? WHERE id = ?`).run(ts, item.id);
      }
      return pending;
    });
    return tx();
  }

  /** R-26: subscribe to new turn events (returns an unsubscribe function). */
  onTurnEvent(turnId: string, listener: () => void): () => void {
    let set = this.turnEventListeners.get(turnId);
    if (!set) {
      set = new Set();
      this.turnEventListeners.set(turnId, set);
    }
    set.add(listener);
    return () => {
      const current = this.turnEventListeners.get(turnId);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) this.turnEventListeners.delete(turnId);
    };
  }

  onConversationEvent(conversationId: string, listener: () => void): () => void {
    let set = this.conversationEventListeners.get(conversationId);
    if (!set) {
      set = new Set();
      this.conversationEventListeners.set(conversationId, set);
    }
    set.add(listener);
    return () => {
      const current = this.conversationEventListeners.get(conversationId);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) this.conversationEventListeners.delete(conversationId);
    };
  }

  private notify(listeners: Map<string, Set<() => void>>, key: string): void {
    const set = listeners.get(key);
    if (!set) return;
    for (const listener of [...set]) {
      try {
        listener();
      } catch {
        /* a broken subscriber must not break writes */
      }
    }
  }

  appendEvent(turnId: string, type: TurnEventType, payload: Record<string, unknown>): TurnEvent {
    const ts = this.nowIso;
    // Single statement: seq is computed inside the INSERT and returned (R-15),
    // instead of a MAX(seq) SELECT + transaction per chunk.
    const row = this.db
      .prepare(
        `INSERT INTO turn_events (turn_id, seq, type, payload_json, created_at)
         VALUES (?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM turn_events WHERE turn_id = ?), ?, ?, ?)
         RETURNING id, seq`,
      )
      .get(turnId, turnId, type, JSON.stringify(payload), ts) as { id?: number; seq?: number } | undefined;
    if (this.transactionDepth > 0) this.pendingTurnEventIds.add(turnId);
    else this.notify(this.turnEventListeners, turnId);
    return {
      id: Number(row?.id ?? 0),
      turnId,
      seq: Number(row?.seq ?? 0),
      type,
      payload,
      createdAt: ts,
    };
  }

  listEvents(turnId: string, afterSeq = 0): TurnEvent[] {
    const rows = this.db
      .prepare(`SELECT * FROM turn_events WHERE turn_id = ? AND seq > ? ORDER BY seq ASC`)
      .all(turnId, afterSeq) as Array<Record<string, unknown>>;
    return rows.map(rowToEvent);
  }

  // ---------- providers ----------
  listProviders(tenantId: string, userId: string): ProviderConfig[] {
    const rows = this.db
      .prepare(`SELECT * FROM provider_configs WHERE tenant_id = ? AND user_id = ? ORDER BY created_at ASC`)
      .all(tenantId, userId) as Array<Record<string, unknown>>;
    return rows.map(rowToProvider);
  }

  listAllProviders(): ProviderConfig[] {
    const rows = this.db.prepare(`SELECT * FROM provider_configs ORDER BY created_at ASC`).all() as Array<Record<string, unknown>>;
    return rows.map(rowToProvider);
  }

  getProvider(id: string): ProviderConfig | null {
    const row = this.db.prepare(`SELECT * FROM provider_configs WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
    return row ? rowToProvider(row) : null;
  }

  createProvider(input: Omit<ProviderConfig, "id" | "createdAt" | "updatedAt">): ProviderConfig {
    const id = shortId("prov");
    const ts = this.nowIso;
    this.db
      .prepare(
        `INSERT INTO provider_configs (id, tenant_id, user_id, kind, label, base_url, models_json, api_key_encrypted, api_key_hint, enabled, limits_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.tenantId,
        input.userId,
        input.kind,
        input.label ?? null,
        input.baseUrl ?? null,
        JSON.stringify(input.models),
        input.apiKeyEncrypted ?? null,
        input.keyHint ?? null,
        input.enabled ? 1 : 0,
        input.limits ? JSON.stringify(input.limits) : null,
        ts,
        ts,
      );
    return this.getProvider(id)!;
  }

  updateProvider(id: string, patch: Partial<Omit<ProviderConfig, "id" | "tenantId" | "userId" | "createdAt" | "updatedAt">>): ProviderConfig | null {
    const cur = this.getProvider(id);
    if (!cur) return null;
    const ts = this.nowIso;
    this.db
      .prepare(
        `UPDATE provider_configs SET kind = ?, label = ?, base_url = ?, models_json = ?, api_key_encrypted = ?, api_key_hint = ?, enabled = ?, limits_json = ?, updated_at = ? WHERE id = ?`,
      )
      .run(
        patch.kind ?? cur.kind,
        patch.label ?? cur.label ?? null,
        patch.baseUrl ?? cur.baseUrl ?? null,
        JSON.stringify(patch.models ?? cur.models),
        patch.apiKeyEncrypted ?? cur.apiKeyEncrypted ?? null,
        patch.keyHint ?? cur.keyHint ?? null,
        (patch.enabled ?? cur.enabled) ? 1 : 0,
        JSON.stringify(patch.limits ?? cur.limits ?? null),
        ts,
        id,
      );
    return this.getProvider(id);
  }

  deleteProvider(id: string, tenantId: string, userId: string): boolean {
    const info = this.db
      .prepare(`DELETE FROM provider_configs WHERE id = ? AND tenant_id = ? AND user_id = ?`)
      .run(id, tenantId, userId);
    return info.changes > 0;
  }

  /**
   * v2: старые задачи — room_id = conversation_id ТОЛЬКО для комнат (kind='group');
   * личный чат остаётся provenance (room_id NULL). Идемпотентно.
   */
  backfillTaskRoomIds(): number {
    return this.db
      .prepare(
        `UPDATE tasks SET room_id = conversation_id
          WHERE room_id IS NULL AND conversation_id IS NOT NULL
            AND conversation_id IN (SELECT id FROM conversations WHERE kind = 'group')`,
      )
      .run().changes;
  }

  // ---------- tasks ----------
  createTask(input: {
    tenantId: string;
    userId: string;
    title: string;
    details?: string;
    priority?: TaskRecord["priority"];
    dueAt?: string;
    timezone?: string;
    source?: string;
    conversationId?: string;
    roomId?: string;
    assigneeUserId?: string;
    assignedByUserId?: string;
    idempotencyKey?: string;
  }): TaskRecord {
    if (input.idempotencyKey) {
      const existing = this.db
        .prepare(`SELECT * FROM tasks WHERE tenant_id = ? AND idempotency_key = ?`)
        .get(input.tenantId, input.idempotencyKey) as Record<string, unknown> | undefined;
      if (existing) return rowToTask(existing);
    }
    const id = shortId("task");
    const ts = this.nowIso;
    this.db
      .prepare(
        `INSERT INTO tasks (id, tenant_id, user_id, title, details, status, priority, due_at, timezone, source, conversation_id,
                            room_id, assignee_user_id, assigned_by_user_id, idempotency_key, version, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      )
      .run(
        id,
        input.tenantId,
        input.userId,
        input.title,
        input.details ?? null,
        input.priority ?? "normal",
        input.dueAt ?? null,
        input.timezone ?? DEFAULT_TIMEZONE,
        input.source ?? "chat",
        input.conversationId ?? null,
        input.roomId ?? null,
        input.assigneeUserId ?? null,
        input.assignedByUserId ?? null,
        input.idempotencyKey ?? null,
        ts,
        ts,
      );
    return this.getTask(id)!;
  }

  getTask(id: string): TaskRecord | null {
    const row = this.db.prepare(`SELECT * FROM tasks WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
    return row ? rowToTask(row) : null;
  }

  // ---------- pending proposals (v2, §4.6) ----------
  createProposal(input: { tenantId: string; userId: string; conversationId: string; roomId?: string; kind: "task" | "event" | "reminder" | "assignment"; payload: Record<string, unknown>; ttlMs?: number }): { id: string; expiresAt: string } {
    const id = shortId("prop");
    const nowMs = new Date(this.nowIso).getTime();
    const expiresAt = new Date(nowMs + (input.ttlMs ?? 3_600_000)).toISOString();
    this.db
      .prepare(`INSERT INTO pending_proposals (id, tenant_id, user_id, conversation_id, room_id, kind, payload_json, status, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`)
      .run(id, input.tenantId, input.userId, input.conversationId, input.roomId ?? null, input.kind, JSON.stringify(input.payload), expiresAt, this.nowIso);
    return { id, expiresAt };
  }

  getProposal(id: string): Record<string, unknown> | null {
    const row = this.db.prepare(`SELECT * FROM pending_proposals WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
    return row ?? null;
  }

  listProposals(tenantId: string, userId: string, conversationId?: string): Array<Record<string, unknown>> {
    const rows = conversationId
      ? this.db.prepare(`SELECT * FROM pending_proposals WHERE tenant_id = ? AND user_id = ? AND conversation_id = ? ORDER BY created_at DESC`).all(tenantId, userId, conversationId)
      : this.db.prepare(`SELECT * FROM pending_proposals WHERE tenant_id = ? AND user_id = ? ORDER BY created_at DESC`).all(tenantId, userId);
    return rows as Array<Record<string, unknown>>;
  }

  /** Одноразовое закрытие предложения. Чужое/несуществующее → not_found, не pending → not_pending, истёкшее → expired. */
  closeProposal(id: string, tenantId: string, userId: string, status: "accepted" | "declined" | "expired"): { ok: true; proposal: Record<string, unknown> } | { ok: false; reason: "not_found" | "not_pending" | "expired" } {
    const row = this.db.prepare(`SELECT * FROM pending_proposals WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
    if (!row || row.tenant_id !== tenantId || row.user_id !== userId) return { ok: false, reason: "not_found" };
    if (row.status !== "pending") return { ok: false, reason: "not_pending" };
    if (String(row.expires_at) <= this.nowIso) {
      this.db.prepare(`UPDATE pending_proposals SET status = 'expired', resolved_at = ? WHERE id = ? AND status = 'pending'`).run(this.nowIso, id);
      return { ok: false, reason: "expired" };
    }
    const res = this.db.prepare(`UPDATE pending_proposals SET status = ?, resolved_at = ? WHERE id = ? AND status = 'pending'`).run(status, this.nowIso, id);
    if (Number(res.changes) !== 1) return { ok: false, reason: "not_pending" };
    return { ok: true, proposal: { ...row, status, resolved_at: this.nowIso } };
  }

  /** Возврат предложения в pending (если исполнение не удалось — предложение не сгорает). */
  reopenProposal(id: string): void {
    this.db.prepare(`UPDATE pending_proposals SET status = 'pending', resolved_at = NULL WHERE id = ?`).run(id);
  }

  expireProposals(nowIso: string): string[] {
    const rows = this.db.prepare(`SELECT id FROM pending_proposals WHERE status = 'pending' AND expires_at <= ?`).all(nowIso) as Array<{ id: string }>;
    for (const row of rows) {
      this.db.prepare(`UPDATE pending_proposals SET status = 'expired', resolved_at = ? WHERE id = ? AND status = 'pending'`).run(nowIso, row.id);
    }
    return rows.map((row) => row.id);
  }

  listTasks(tenantId: string, userId: string, status?: string): TaskRecord[] {
    // STR-3: видимость задачи в комнате определяется доступом к комнате (room_visibility,
    // членство в комнате/пространстве), а не legacy-колонкой conversations.visibility='shared'.
    // Предикат тот же, что у listConversations — один источник правды.
    const access = this.conversationAccessSql("c", userId);
    const params: unknown[] = [tenantId, userId, userId, ...access.params];
    let sql = `SELECT DISTINCT t.* FROM tasks t
      LEFT JOIN conversations c ON c.id = t.conversation_id
      WHERE t.tenant_id = ? AND (t.user_id = ? OR t.assignee_user_id = ? OR (t.conversation_id IS NOT NULL AND ${access.sql}))`;
    if (status) {
      sql += ` AND t.status = ?`;
      params.push(status);
    }
    sql += ` ORDER BY t.created_at DESC`;
    const rows = this.db.prepare(sql).all(...params) as Array<Record<string, unknown>>;
    return rows.map(rowToTask);
  }

  /** v2: фильтры задач по scope/статусам/периоду; видимость — личные только владельцу, комнатные — участникам комнаты. */
  listTasksFiltered(
    tenantId: string,
    userId: string,
    opts: { status?: string[]; scope?: "mine" | "rooms" | "all"; from?: string; to?: string } = {},
  ): TaskRecord[] {
    const rows = this.db.prepare(`SELECT * FROM tasks WHERE tenant_id = ?`).all(tenantId) as Array<Record<string, unknown>>;
    const all = rows.map(rowToTask).filter((task) => this.canSeeTask(task, tenantId, userId));
    const scope = opts.scope ?? "all";
    const statuses = opts.status && opts.status.length > 0 ? new Set(opts.status) : undefined;
    const fromMs = opts.from ? new Date(opts.from).getTime() : undefined;
    const toMs = opts.to ? new Date(opts.to).getTime() : undefined;
    const prio = (p?: string): number => (p === "high" ? 0 : p === "low" ? 2 : 1);
    return all
      .filter((task) => {
        if (statuses && !statuses.has(task.status)) return false;
        if (scope === "mine") {
          if (!(task.userId === userId || task.assigneeUserId === userId)) return false;
        } else if (scope === "rooms") {
          if (!task.roomId) return false;
        }
        if (fromMs !== undefined || toMs !== undefined) {
          if (!task.dueAt) return false;
          const ms = new Date(task.dueAt).getTime();
          if (fromMs !== undefined && ms < fromMs) return false;
          if (toMs !== undefined && ms > toMs) return false;
        }
        return true;
      })
      .sort((x, y) => {
        const xo = x.dueAt ? 0 : 1;
        const yo = y.dueAt ? 0 : 1;
        if (xo !== yo) return xo - yo;
        if (x.dueAt && y.dueAt && x.dueAt !== y.dueAt) return x.dueAt < y.dueAt ? -1 : 1;
        if (prio(x.priority) !== prio(y.priority)) return prio(x.priority) - prio(y.priority);
        return x.createdAt < y.createdAt ? 1 : x.createdAt > y.createdAt ? -1 : 0;
      });
  }

  canEditTask(task: TaskRecord, tenantId: string, userId: string): boolean {
    if (task.tenantId !== tenantId) return false;
    if (task.userId === userId) return true;
    // Комнатная задача: исполнитель, поручивший или owner/editor комнаты.
    if (task.assigneeUserId && task.assigneeUserId === userId) return true;
    if (task.assignedByUserId && task.assignedByUserId === userId) return true;
    const convId = task.roomId ?? task.conversationId;
    if (!convId) return false;
    const role = this.getEffectiveConversationRole(convId, userId);
    return role === "owner" || role === "editor";
  }

  /** Видимость задачи для актора: личная — владельцу/исполнителю, комнатная — участнику комнаты. */
  canSeeTask(task: TaskRecord, tenantId: string, userId: string): boolean {
    if (task.tenantId !== tenantId) return false;
    if (task.userId === userId || task.assigneeUserId === userId) return true;
    if (task.roomId) return this.getEffectiveConversationRole(task.roomId, userId) !== null;
    if (task.conversationId) {
      // Старые общие чаты (не комнаты): доступ по участнику/гранту чата — как в прежнем listTasks.
      return this.getEffectiveConversationRole(task.conversationId, userId) !== null || this.canAccessConversation(task.conversationId, tenantId, userId);
    }
    return false;
  }

  updateTask(
    id: string,
    tenantId: string,
    userId: string,
    patch: Partial<Pick<TaskRecord, "title" | "details" | "status" | "priority" | "dueAt" | "assigneeUserId">> & { version?: number },
  ): TaskRecord | null {
    const res = this.updateTaskActor(id, tenantId, userId, patch);
    return res.ok ? res.task : null;
  }

  /** v2: ACL → version-check → UPDATE (без условия user_id: право уже проверено ACL). */
  updateTaskActor(
    id: string,
    tenantId: string,
    actorUserId: string,
    patch: Partial<Pick<TaskRecord, "title" | "details" | "status" | "priority" | "dueAt" | "assigneeUserId" | "declineReason">> & { version?: number },
  ): { ok: true; task: TaskRecord } | { ok: false; reason: "not_found" | "forbidden" | "version_conflict"; currentVersion?: number } {
    const cur = this.getTask(id);
    if (!cur || cur.tenantId !== tenantId) return { ok: false, reason: "not_found" };
    if (!this.canSeeTask(cur, tenantId, actorUserId)) return { ok: false, reason: "not_found" };
    if (!this.canEditTask(cur, tenantId, actorUserId)) return { ok: false, reason: "forbidden" };
    if (patch.version !== undefined && patch.version !== cur.version) return { ok: false, reason: "version_conflict", currentVersion: cur.version };
    const ts = this.nowIso;
    const status = patch.status ?? cur.status;
    const info = this.db
      .prepare(
        `UPDATE tasks SET title = ?, details = ?, status = ?, priority = ?, due_at = ?, assignee_user_id = ?, decline_reason = ?,
                          updated_at = ?, completed_at = ?, version = version + 1
          WHERE id = ? AND tenant_id = ? AND version = ?`,
      )
      .run(
        patch.title ?? cur.title,
        patch.details ?? cur.details ?? null,
        status,
        patch.priority ?? cur.priority ?? null,
        patch.dueAt ?? cur.dueAt ?? null,
        patch.assigneeUserId ?? cur.assigneeUserId ?? null,
        patch.declineReason ?? cur.declineReason ?? null,
        ts,
        status === "done" ? cur.completedAt ?? ts : cur.completedAt ?? null,
        id,
        tenantId,
        cur.version,
      );
    if (info.changes === 0) {
      const fresh = this.getTask(id);
      if (!fresh) return { ok: false, reason: "not_found" };
      return { ok: false, reason: "version_conflict", currentVersion: fresh.version };
    }
    const task = this.getTask(id)!;
    if (patch.dueAt !== undefined && patch.dueAt !== cur.dueAt) this.recomputeRelativeReminders(task);
    return { ok: true, task };
  }

  /** v2: accept/decline/complete/reopen с ACL по §5 и опциональной version. */
  taskAction(
    id: string,
    tenantId: string,
    actorUserId: string,
    action: "accept" | "decline" | "complete" | "reopen",
    opts: { reason?: string; version?: number } = {},
  ): { ok: true; task: TaskRecord } | { ok: false; reason: "not_found" | "forbidden" | "version_conflict" | "invalid_state"; currentVersion?: number } {
    const cur = this.getTask(id);
    if (!cur || cur.tenantId !== tenantId || !this.canSeeTask(cur, tenantId, actorUserId)) return { ok: false, reason: "not_found" };
    if (opts.version !== undefined && opts.version !== cur.version) return { ok: false, reason: "version_conflict", currentVersion: cur.version };
    const ts = this.nowIso;
    let sql = "";
    const params: unknown[] = [];
    const isAssignee = cur.assigneeUserId === actorUserId;
    const roomRole = cur.roomId ? this.getEffectiveConversationRole(cur.roomId, actorUserId) : null;
    const canManage = cur.userId === actorUserId || cur.assignedByUserId === actorUserId || roomRole === "owner" || roomRole === "editor";
    if (action === "accept") {
      if (cur.assigneeUserId && !isAssignee) return { ok: false, reason: "forbidden" };
      if (!isAssignee && !canManage) return { ok: false, reason: "forbidden" };
      if (cur.status !== "open") return { ok: false, reason: "invalid_state" };
      sql = `UPDATE tasks SET status = 'in_progress', accepted_at = ?, updated_at = ?, version = version + 1 WHERE id = ? AND tenant_id = ? AND version = ?`;
      params.push(ts, ts, id, tenantId, cur.version);
    } else if (action === "decline") {
      if (cur.assigneeUserId ? !isAssignee : !canManage) return { ok: false, reason: "forbidden" };
      if (cur.status === "done" || cur.status === "cancelled") return { ok: false, reason: "invalid_state" };
      sql = `UPDATE tasks SET status = 'cancelled', decline_reason = ?, updated_at = ?, version = version + 1 WHERE id = ? AND tenant_id = ? AND version = ?`;
      params.push(opts.reason ?? null, ts, id, tenantId, cur.version);
    } else if (action === "complete") {
      if (!isAssignee && !canManage) return { ok: false, reason: "forbidden" };
      if (cur.status === "done") return { ok: true, task: cur };
      sql = `UPDATE tasks SET status = 'done', completed_at = ?, updated_at = ?, version = version + 1 WHERE id = ? AND tenant_id = ? AND version = ?`;
      params.push(ts, ts, id, tenantId, cur.version);
    } else {
      if (!canManage && !isAssignee) return { ok: false, reason: "forbidden" };
      sql = `UPDATE tasks SET status = 'open', completed_at = NULL, accepted_at = NULL, updated_at = ?, version = version + 1 WHERE id = ? AND tenant_id = ? AND version = ?`;
      params.push(ts, id, tenantId, cur.version);
    }
    const info = this.db.prepare(sql).run(...params);
    if (info.changes === 0) {
      const fresh = this.getTask(id);
      if (!fresh) return { ok: false, reason: "not_found" };
      return { ok: false, reason: "version_conflict", currentVersion: fresh.version };
    }
    const task = this.getTask(id)!;
    if (task.status === "done" || task.status === "cancelled") this.closeTaskReminders(task.id);
    return { ok: true, task };
  }

  /** Мягкое удаление (v2): status='cancelled', version+1. */
  cancelTask(id: string, tenantId: string, actorUserId: string, opts: { version?: number } = {}): ReturnType<SecretaryStore["taskAction"]> {
    return this.taskAction(id, tenantId, actorUserId, "decline", opts);
  }

  deleteTask(id: string, tenantId: string, userId: string): boolean {
    const cur = this.getTask(id);
    if (!cur || cur.tenantId !== tenantId || !this.canEditTask(cur, tenantId, userId)) return false;
    return this.db.prepare(`DELETE FROM tasks WHERE id = ? AND tenant_id = ?`).run(id, tenantId).changes > 0;
  }

  /** При закрытии задачи связанные напоминания → done, next_run_at/followup_at очищаются. */
  private closeTaskReminders(taskId: string): void {
    this.db
      .prepare(`UPDATE reminders SET status = 'done', next_run_at = NULL, followup_at = NULL, updated_at = ? WHERE task_id = ? AND status NOT IN ('done', 'cancelled')`)
      .run(this.nowIso, taskId);
  }

  /** При переносе срока задачи пересчитать next_run_at относительных напоминаний. */
  private recomputeRelativeReminders(task: TaskRecord): void {
    if (!task.dueAt) return;
    const rows = this.db.prepare(`SELECT * FROM reminders WHERE task_id = ? AND kind = 'relative' AND status = 'active'`).all(task.id) as Array<Record<string, unknown>>;
    for (const row of rows) {
      const r = rowToReminder(row);
      const before = r.before ?? {};
      const ms = new Date(task.dueAt).getTime() - ((before.days ?? 0) * 86_400_000 + (before.hours ?? 0) * 3_600_000 + (before.minutes ?? 0) * 60_000);
      this.db.prepare(`UPDATE reminders SET next_run_at = ?, updated_at = ? WHERE id = ?`).run(new Date(ms).toISOString(), this.nowIso, r.id);
    }
  }

  // ---------- events ----------
  createCalendarEvent(input: {
    tenantId: string;
    userId: string;
    title: string;
    startsAt: string;
    endsAt: string;
    allDay?: boolean;
    timezone?: string;
    details?: string;
    location?: string;
    roomId?: string;
    conversationId?: string;
    source?: string;
    idempotencyKey?: string;
  }): EventRecord {
    if (input.idempotencyKey) {
      const existing = this.db.prepare(`SELECT * FROM events WHERE tenant_id = ? AND idempotency_key = ?`).get(input.tenantId, input.idempotencyKey) as Record<string, unknown> | undefined;
      if (existing) return rowToCalendarEvent(existing);
    }
    const id = shortId("evt");
    const ts = this.nowIso;
    this.db
      .prepare(
        `INSERT INTO events (id, tenant_id, user_id, room_id, conversation_id, title, details, starts_at, ends_at, all_day, timezone, location, status, source, idempotency_key, version, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'scheduled', ?, ?, 1, ?, ?)`,
      )
      .run(
        id,
        input.tenantId,
        input.userId,
        input.roomId ?? null,
        input.conversationId ?? null,
        input.title,
        input.details ?? null,
        input.startsAt,
        input.endsAt,
        input.allDay ? 1 : 0,
        input.timezone ?? DEFAULT_TIMEZONE,
        input.location ?? null,
        input.source ?? "chat",
        input.idempotencyKey ?? null,
        ts,
        ts,
      );
    return this.getEvent(id)!;
  }

  getEvent(id: string): EventRecord | null {
    const row = this.db.prepare(`SELECT * FROM events WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
    return row ? rowToCalendarEvent(row) : null;
  }

  canSeeEvent(event: EventRecord, tenantId: string, userId: string): boolean {
    if (event.tenantId !== tenantId) return false;
    if (event.userId === userId) return true;
    if (event.roomId) return this.getEffectiveConversationRole(event.roomId, userId) !== null;
    return false;
  }

  canEditEvent(event: EventRecord, tenantId: string, userId: string): boolean {
    if (event.tenantId !== tenantId) return false;
    if (event.userId === userId) return true;
    if (event.roomId) {
      const role = this.getEffectiveConversationRole(event.roomId, userId);
      return role === "owner" || role === "editor";
    }
    return false;
  }

  /** События, пересекающие [fromIso, toIso]: видимые актору (свои + комнат, где он участник). */
  listCalendarEvents(tenantId: string, userId: string, fromIso: string, toIso: string): EventRecord[] {
    const rows = this.db
      .prepare(`SELECT * FROM events WHERE tenant_id = ? AND status = 'scheduled' AND starts_at <= ? AND ends_at >= ? ORDER BY starts_at ASC`)
      .all(tenantId, toIso, fromIso) as Array<Record<string, unknown>>;
    return rows.map(rowToCalendarEvent).filter((e) => this.canSeeEvent(e, tenantId, userId));
  }

  updateEventActor(
    id: string,
    tenantId: string,
    actorUserId: string,
    patch: Partial<Pick<EventRecord, "title" | "details" | "startsAt" | "endsAt" | "allDay" | "location" | "status">> & { version?: number },
  ): { ok: true; event: EventRecord } | { ok: false; reason: "not_found" | "forbidden" | "version_conflict" | "invalid_state"; currentVersion?: number } {
    const cur = this.getEvent(id);
    if (!cur || !this.canSeeEvent(cur, tenantId, actorUserId)) return { ok: false, reason: "not_found" };
    if (!this.canEditEvent(cur, tenantId, actorUserId)) return { ok: false, reason: "forbidden" };
    if (patch.version !== undefined && patch.version !== cur.version) return { ok: false, reason: "version_conflict", currentVersion: cur.version };
    const startsAt = patch.startsAt ?? cur.startsAt;
    const endsAt = patch.endsAt ?? cur.endsAt;
    if (new Date(endsAt).getTime() < new Date(startsAt).getTime()) return { ok: false, reason: "invalid_state" };
    const info = this.db
      .prepare(
        `UPDATE events SET title = ?, details = ?, starts_at = ?, ends_at = ?, all_day = ?, location = ?, status = ?, updated_at = ?, version = version + 1
          WHERE id = ? AND tenant_id = ? AND version = ?`,
      )
      .run(
        patch.title ?? cur.title,
        patch.details ?? cur.details ?? null,
        startsAt,
        endsAt,
        (patch.allDay ?? cur.allDay) ? 1 : 0,
        patch.location ?? cur.location ?? null,
        patch.status ?? cur.status,
        this.nowIso,
        id,
        tenantId,
        cur.version,
      );
    if (info.changes === 0) {
      const fresh = this.getEvent(id);
      if (!fresh) return { ok: false, reason: "not_found" };
      return { ok: false, reason: "version_conflict", currentVersion: fresh.version };
    }
    return { ok: true, event: this.getEvent(id)! };
  }

  // ---------- schedule prefs (v2) ----------
  getSchedulePrefs(userId: string): SchedulePrefs {
    const row = this.db.prepare(`SELECT * FROM user_settings WHERE user_id = ?`).get(userId) as Record<string, unknown> | undefined;
    const channel = row?.default_channel;
    return {
      quietStart: String(row?.quiet_start ?? "23:00"),
      quietEnd: String(row?.quiet_end ?? "08:00"),
      digestAt: String(row?.digest_at ?? "08:00"),
      ...(row?.digest_sent_on ? { digestSentOn: String(row.digest_sent_on) } : {}),
      defaultChannel: channel === "telegram" || channel === "webpush" ? channel : "both",
      followupAfterMin: Number(row?.followup_after_min ?? 180),
    };
  }

  updateSchedulePrefs(userId: string, patch: Partial<Omit<SchedulePrefs, "digestSentOn">>): SchedulePrefs {
    const ts = this.nowIso;
    this.db.prepare(`INSERT OR IGNORE INTO user_settings (user_id, updated_at) VALUES (?, ?)`).run(userId, ts);
    const cur = this.getSchedulePrefs(userId);
    this.db
      .prepare(`UPDATE user_settings SET quiet_start = ?, quiet_end = ?, digest_at = ?, default_channel = ?, followup_after_min = ?, updated_at = ? WHERE user_id = ?`)
      .run(
        patch.quietStart ?? cur.quietStart,
        patch.quietEnd ?? cur.quietEnd,
        patch.digestAt ?? cur.digestAt,
        patch.defaultChannel ?? cur.defaultChannel,
        patch.followupAfterMin ?? cur.followupAfterMin,
        ts,
        userId,
      );
    return this.getSchedulePrefs(userId);
  }

  markDigestSent(userId: string, ymd: string): void {
    this.db.prepare(`INSERT OR IGNORE INTO user_settings (user_id, updated_at) VALUES (?, ?)`).run(userId, this.nowIso);
    this.db.prepare(`UPDATE user_settings SET digest_sent_on = ?, updated_at = ? WHERE user_id = ?`).run(ymd, this.nowIso, userId);
  }

  // ---------- reminders ----------
  createReminder(input: {
    tenantId: string;
    userId: string;
    text: string;
    schedule: ReminderSchedule;
    timezone?: string;
    channel?: ReminderRecord["channel"];
    nextRunAt?: string;
    taskId?: string;
    conversationId?: string;
    scope?: "personal" | "chat";
    createdBy?: string;
    kind?: "absolute" | "relative";
    before?: ReminderBefore;
  }): ReminderRecord {
    const id = shortId("rem");
    const ts = this.nowIso;
    const nextRunAt = input.nextRunAt ?? (input.schedule.kind === "once" ? input.schedule.at : input.schedule.kind === "rrule" ? input.schedule.dtstart : undefined);
    this.db
      .prepare(
        `INSERT INTO reminders (id, tenant_id, user_id, task_id, conversation_id, scope, created_by, text, schedule_json, timezone, channel, status, next_run_at, kind, before_json, attempts, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, 0, ?, ?)`,
      )
      .run(
        id,
        input.tenantId,
        input.userId,
        input.taskId ?? null,
        input.conversationId ?? null,
        input.scope ?? (input.conversationId ? "chat" : "personal"),
        input.createdBy ?? input.userId,
        input.text,
        JSON.stringify(input.schedule),
        input.timezone ?? DEFAULT_TIMEZONE,
        input.channel ?? "both",
        nextRunAt ?? null,
        input.kind ?? "absolute",
        input.before ? JSON.stringify(input.before) : null,
        ts,
        ts,
      );
    return this.getReminder(id)!;
  }

  listConversationReminders(tenantId: string, conversationId: string): ReminderRecord[] {
    const rows = this.db
      .prepare(`SELECT * FROM reminders WHERE tenant_id = ? AND conversation_id = ? ORDER BY created_at DESC`)
      .all(tenantId, conversationId) as Array<Record<string, unknown>>;
    return rows.map(rowToReminder);
  }

  getReminder(id: string): ReminderRecord | null {
    const row = this.db.prepare(`SELECT * FROM reminders WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
    return row ? rowToReminder(row) : null;
  }

  listReminders(tenantId: string, userId: string): ReminderRecord[] {
    const rows = this.db
      .prepare(`SELECT * FROM reminders WHERE tenant_id = ? AND user_id = ? ORDER BY created_at DESC`)
      .all(tenantId, userId) as Array<Record<string, unknown>>;
    return rows.map(rowToReminder);
  }

  updateReminder(
    id: string,
    tenantId: string,
    userId: string,
    patch: Partial<Pick<ReminderRecord, "text" | "schedule" | "timezone" | "channel" | "status" | "nextRunAt" | "lastRunAt">>,
  ): ReminderRecord | null {
    const cur = this.getReminder(id);
    if (!cur || cur.tenantId !== tenantId || cur.userId !== userId) return null;
    const ts = this.nowIso;
    this.db
      .prepare(`UPDATE reminders SET text = ?, schedule_json = ?, timezone = ?, channel = ?, status = ?, next_run_at = ?, last_run_at = ?, updated_at = ? WHERE id = ?`)
      .run(
        patch.text ?? cur.text,
        JSON.stringify(patch.schedule ?? cur.schedule),
        patch.timezone ?? cur.timezone,
        patch.channel ?? cur.channel,
        patch.status ?? cur.status,
        patch.nextRunAt ?? cur.nextRunAt ?? null,
        patch.lastRunAt ?? cur.lastRunAt ?? null,
        ts,
        id,
      );
    return this.getReminder(id);
  }

  deleteReminder(id: string, tenantId: string, userId: string): boolean {
    return this.db.prepare(`DELETE FROM reminders WHERE id = ? AND tenant_id = ? AND user_id = ?`).run(id, tenantId, userId).changes > 0;
  }

  dueReminders(now: string, limit = 50): ReminderRecord[] {
    const rows = this.db
      .prepare(`SELECT * FROM reminders WHERE status = 'active' AND next_run_at IS NOT NULL AND next_run_at <= ? ORDER BY next_run_at ASC LIMIT ?`)
      .all(now, limit) as Array<Record<string, unknown>>;
    return rows.map(rowToReminder);
  }

  /** v2: POST /reminders/:id/done — завершить напоминание вручную. */
  completeReminder(id: string, tenantId: string, userId: string): ReminderRecord | null {
    const cur = this.getReminder(id);
    if (!cur || cur.tenantId !== tenantId || cur.userId !== userId) return null;
    this.db
      .prepare(`UPDATE reminders SET status = 'done', next_run_at = NULL, followup_at = NULL, claimed_at = NULL, claim_token = NULL, updated_at = ? WHERE id = ?`)
      .run(this.nowIso, id);
    return this.getReminder(id);
  }

  /** v2: snooze — поднять напоминание через minutes; слот follow-up сбрасывается. */
  snoozeReminder(id: string, tenantId: string, userId: string, minutes: number): ReminderRecord | null {
    const cur = this.getReminder(id);
    if (!cur || cur.tenantId !== tenantId || cur.userId !== userId) return null;
    const nextRunAt = new Date(new Date(this.nowIso).getTime() + minutes * 60_000).toISOString();
    this.db
      .prepare(`UPDATE reminders SET status = 'active', next_run_at = ?, followup_at = NULL, followup_sent_at = NULL, claimed_at = NULL, claim_token = NULL, updated_at = ? WHERE id = ?`)
      .run(nextRunAt, this.nowIso, id);
    return this.getReminder(id);
  }

  /**
   * v2: lease-claim (план §9.2). attempts — число захватов ПОДРЯД без успешной финализации;
   * захват только при attempts < 5; next_run_at НЕ обнуляется (маркер «пора»).
   */
  claimDueReminders(nowIso: string, limit = 50, leaseMs = 60_000): ReminderRecord[] {
    const cutoff = new Date(new Date(nowIso).getTime() - leaseMs).toISOString();
    const rows = this.db
      .prepare(
        `SELECT * FROM reminders
          WHERE status = 'active' AND next_run_at IS NOT NULL AND next_run_at <= ? AND attempts < 5
            AND (claimed_at IS NULL OR claimed_at <= ?)
          ORDER BY next_run_at ASC LIMIT ?`,
      )
      .all(nowIso, cutoff, limit) as Array<Record<string, unknown>>;
    const claimed: ReminderRecord[] = [];
    const stmt = this.db.prepare(
      `UPDATE reminders SET claimed_at = ?, claim_token = ?, attempts = attempts + 1
        WHERE id = ? AND status = 'active' AND next_run_at = ? AND attempts < 5
          AND (claimed_at IS NULL OR claimed_at <= ?)`,
    );
    for (const row of rows) {
      const token = shortId("clm") + randomBytes(4).toString("hex");
      const info = stmt.run(nowIso, token, String(row.id), String(row.next_run_at), cutoff);
      if (info.changes === 1) {
        const fresh = this.getReminder(String(row.id))!;
        claimed.push({ ...fresh, claimToken: token });
      }
    }
    return claimed;
  }

  /** v2: успешная финализация — сбрасывает attempts=0 и снимает claim. */
  finalizeReminder(
    id: string,
    claimToken: string,
    next: { status: "active" | "done"; nextRunAt?: string | null; followupAt?: string | null; followupSentAt?: string | null; lastRunAt: string },
  ): boolean {
    const info = this.db
      .prepare(
        `UPDATE reminders
            SET claimed_at = NULL, claim_token = NULL, last_error = NULL, attempts = 0,
                last_run_at = ?, status = ?, next_run_at = ?, followup_at = ?, followup_sent_at = ?, updated_at = ?
          WHERE id = ? AND claim_token = ?`,
      )
      .run(
        next.lastRunAt,
        next.status,
        next.nextRunAt ?? null,
        next.followupAt ?? null,
        next.followupSentAt ?? null,
        this.nowIso,
        id,
        claimToken,
      );
    return info.changes > 0;
  }

  /** v2: сорванный захват/ошибка — last_error, claim снимается, attempts остаётся (считает сорванную попытку). */
  failReminderClaim(id: string, claimToken: string, error: string): void {
    this.db
      .prepare(`UPDATE reminders SET claimed_at = NULL, claim_token = NULL, last_error = ?, updated_at = ? WHERE id = ? AND claim_token = ?`)
      .run(error.slice(0, 300), this.nowIso, id, claimToken);
  }

  /** v2: requeue «зависших» claim после падения процесса (next_run_at остаётся, дублей не будет). */
  requeueStaleReminderClaims(nowIso: string, leaseMs = 60_000): number {
    const cutoff = new Date(new Date(nowIso).getTime() - leaseMs).toISOString();
    return this.db
      .prepare(`UPDATE reminders SET claimed_at = NULL, claim_token = NULL, updated_at = ? WHERE claimed_at IS NOT NULL AND claimed_at <= ?`)
      .run(nowIso, cutoff).changes;
  }

  /** v2: пауза после 5 сорванных подряд захватов. */
  pauseExhaustedReminders(nowIso: string): ReminderRecord[] {
    const rows = this.db
      .prepare(`SELECT * FROM reminders WHERE status = 'active' AND claimed_at IS NULL AND attempts >= 5 AND next_run_at IS NOT NULL AND next_run_at <= ?`)
      .all(nowIso) as Array<Record<string, unknown>>;
    for (const row of rows) {
      this.db
        .prepare(`UPDATE reminders SET status = 'paused', last_error = 'claim_lease_expired', followup_at = NULL, updated_at = ? WHERE id = ?`)
        .run(this.nowIso, String(row.id));
    }
    return rows.map((row) => rowToReminder(row));
  }

  /** v2: напоминания, у которых наступил follow-up (не зависит от status, кроме cancelled/paused). */
  dueFollowups(nowIso: string, limit = 50): ReminderRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM reminders
          WHERE followup_at IS NOT NULL AND followup_sent_at IS NULL AND followup_at <= ?
            AND status NOT IN ('cancelled', 'paused')
          ORDER BY followup_at ASC LIMIT ?`,
      )
      .all(nowIso, limit) as Array<Record<string, unknown>>;
    return rows.map(rowToReminder);
  }

  markFollowupSent(id: string, nowIso: string): void {
    this.db.prepare(`UPDATE reminders SET followup_sent_at = ?, followup_at = NULL, updated_at = ? WHERE id = ?`).run(nowIso, this.nowIso, id);
  }

  clearFollowup(id: string): void {
    this.db.prepare(`UPDATE reminders SET followup_at = NULL, updated_at = ? WHERE id = ?`).run(this.nowIso, id);
  }

  /** v2: пауза/возврат в работу — сбрасывает attempts и слот follow-up. */
  setReminderStatus(id: string, tenantId: string, userId: string, status: "active" | "paused" | "done" | "cancelled"): ReminderRecord | null {
    const cur = this.getReminder(id);
    if (!cur || cur.tenantId !== tenantId || cur.userId !== userId) return null;
    if (status === "active") {
      this.db
        .prepare(`UPDATE reminders SET status = 'active', attempts = 0, claimed_at = NULL, claim_token = NULL, followup_at = NULL, followup_sent_at = NULL, updated_at = ? WHERE id = ?`)
        .run(this.nowIso, id);
    } else if (status === "paused") {
      this.db.prepare(`UPDATE reminders SET status = 'paused', followup_at = NULL, updated_at = ? WHERE id = ?`).run(this.nowIso, id);
    } else if (status === "done") {
      this.db.prepare(`UPDATE reminders SET status = 'done', next_run_at = NULL, followup_at = NULL, updated_at = ? WHERE id = ?`).run(this.nowIso, id);
    } else {
      this.db.prepare(`UPDATE reminders SET status = 'cancelled', next_run_at = NULL, followup_at = NULL, updated_at = ? WHERE id = ?`).run(this.nowIso, id);
    }
    return this.getReminder(id);
  }

  /** v2: активные remind'еры для задачи (relative) — для пересчёта/проверок. */
  getTaskById(id: string, tenantId: string): TaskRecord | null {
    const t = this.getTask(id);
    return t && t.tenantId === tenantId ? t : null;
  }

  // ---------- notifications/push ----------
  /** Notify every owner (except the new member) that an invite was claimed. */
  notifyInviteClaimed(input: {
    tenantId: string;
    userId: string;
    displayName?: string;
    inviteId?: string;
    spaceId?: string;
    appBaseUrl?: string;
  }): number {
    const owners = this.listUsers(input.tenantId).filter((member) => member.role === "owner" && member.id !== input.userId);
    if (owners.length === 0) return 0;
    const base = (input.appBaseUrl ?? "").trim().replace(/\/+$/, "");
    let url = "/app/?tab=people";
    if (base) {
      if (/\/app$/i.test(base)) url = `${base}/?tab=people`;
      else {
        try {
          const parsed = new URL(base);
          url = parsed.pathname === "" || parsed.pathname === "/" ? `${parsed.origin}/app/?tab=people` : `${base}/?tab=people`;
        } catch {
          url = "/app/?tab=people";
        }
      }
    }
    const requestedSpace = input.spaceId ? this.getSpace(input.spaceId, input.tenantId) : null;
    const defaultSpace = requestedSpace && !requestedSpace.archivedAt
      ? requestedSpace
      : this.ensureDefaultSpaceForTenant(input.tenantId);
    const targetSpaceId = defaultSpace && !defaultSpace.archivedAt ? defaultSpace.id : undefined;
    if (targetSpaceId) url += `&space=${encodeURIComponent(targetSpaceId)}`;
    const memberName = input.displayName?.trim() || "Участник";
    return this.createNotifications(
      owners.map((owner) => ({
        tenantId: input.tenantId,
        userId: owner.id,
        kind: "system" as const,
        channels: ["webpush"] as Array<"webpush">,
        payload: {
          title: "Новый человек в Грише",
          body: `${memberName} присоединился по приглашению`,
          url,
          tag: `invite-claim:${input.inviteId ?? input.userId}`,
          data: { userId: input.userId, ...(input.inviteId ? { inviteId: input.inviteId } : {}), ...(targetSpaceId ? { spaceId: targetSpaceId } : {}) },
        },
        idempotencyKey: `invite-claim:${input.inviteId ?? input.userId}:${owner.id}`,
      })),
    );
  }

  createNotification(input: {
    tenantId: string;
    userId: string;
    kind: NotificationRecord["kind"];
    channels: NotificationRecord["channels"];
    payload: NotificationRecord["payload"];
    idempotencyKey: string;
    nextAttemptAt?: string;
  }): { notification: NotificationRecord; created: boolean } {
    const existing = this.db
      .prepare(`SELECT * FROM notifications WHERE tenant_id = ? AND idempotency_key = ?`)
      .get(input.tenantId, input.idempotencyKey) as Record<string, unknown> | undefined;
    if (existing) return { notification: rowToNotification(existing), created: false };
    const id = shortId("notif");
    const roomId = typeof input.payload.data?.roomId === "string" ? input.payload.data.roomId : null;
    const messageId = typeof input.payload.data?.messageId === "string" ? input.payload.data.messageId : null;
    this.db
      .prepare(
        `INSERT INTO notifications (id, tenant_id, user_id, kind, channels_json, payload_json, status, attempts, idempotency_key, room_id, message_id, next_attempt_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?, ?, ?, ?)`,
      )
      .run(id, input.tenantId, input.userId, input.kind, JSON.stringify(input.channels), JSON.stringify(input.payload), input.idempotencyKey, roomId, messageId, input.nextAttemptAt ?? null, this.nowIso);
    const row = this.db.prepare(`SELECT * FROM notifications WHERE id = ?`).get(id) as Record<string, unknown>;
    return { notification: rowToNotification(row), created: true };
  }

  createNotifications(inputs: Array<{
    tenantId: string;
    userId: string;
    kind: NotificationRecord["kind"];
    channels: NotificationRecord["channels"];
    payload: NotificationRecord["payload"];
    idempotencyKey: string;
  }>): number {
    if (inputs.length === 0) return 0;
    const ts = this.nowIso;
    const insert = this.db.prepare(
      `INSERT OR IGNORE INTO notifications (id, tenant_id, user_id, kind, channels_json, payload_json, status, attempts, idempotency_key, room_id, message_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?, ?, ?)`,
    );
    return this.runInTransaction(() => {
      let created = 0;
      for (const input of inputs) {
        const roomId = typeof input.payload.data?.roomId === "string" ? input.payload.data.roomId : null;
        const messageId = typeof input.payload.data?.messageId === "string" ? input.payload.data.messageId : null;
        const info = insert.run(
          shortId("notif"),
          input.tenantId,
          input.userId,
          input.kind,
          JSON.stringify(input.channels),
          JSON.stringify(input.payload),
          input.idempotencyKey,
          roomId,
          messageId,
          ts,
        );
        if (info.changes > 0) created++;
      }
      return created;
    });
  }

  getNotification(id: string): NotificationRecord | null {
    const row = this.db.prepare(`SELECT * FROM notifications WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
    return row ? rowToNotification(row) : null;
  }

  listNotifications(tenantId: string, userId: string, limit = 50): NotificationRecord[] {
    const rows = this.db
      .prepare(`SELECT * FROM notifications WHERE tenant_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT ?`)
      .all(tenantId, userId, limit) as Array<Record<string, unknown>>;
    return rows.map(rowToNotification);
  }

  markNotification(id: string, status: NotificationRecord["status"], error?: string): void {
    const ts = this.nowIso;
    this.db
      .prepare(`UPDATE notifications SET status = ?, error = ?, delivered_at = CASE WHEN ? = 'delivered' THEN ? ELSE delivered_at END WHERE id = ?`)
      .run(status, error ?? null, status, ts, id);
  }

  claimDueNotifications(nowIso: string, limit = 20): NotificationRecord[] {
    const leaseUntil = new Date(Date.parse(nowIso) + 120_000).toISOString();
    const claim = this.db.transaction((now: string, max: number) => {
      const pendingRows = this.db
        .prepare(
          `SELECT * FROM notifications WHERE status = 'pending' AND read_at IS NULL AND (next_attempt_at IS NULL OR next_attempt_at <= ?) ORDER BY created_at ASC LIMIT ?`,
        )
        .all(now, max) as Array<Record<string, unknown>>;
      for (const row of pendingRows) {
        this.db
          .prepare(`UPDATE notifications SET status = 'sending', attempts = attempts + 1, next_attempt_at = ?, error = NULL WHERE id = ? AND status = 'pending'`)
          .run(leaseUntil, String(row.id));
      }
      const claimed: NotificationRecord[] = pendingRows.map((row) => ({
        ...rowToNotification(row),
        status: "sending" as const,
        attempts: Number(row.attempts ?? 0) + 1,
        nextAttemptAt: leaseUntil,
      }));
      const remaining = max - claimed.length;
      if (remaining <= 0) return claimed;
      const reminderRows = this.db
        .prepare(
          `SELECT * FROM notifications
           WHERE status = 'delivered' AND read_at IS NULL
             AND next_reminder_at IS NOT NULL AND next_reminder_at <= ?
           ORDER BY next_reminder_at ASC LIMIT ?`,
        )
        .all(now, remaining) as Array<Record<string, unknown>>;
      for (const row of reminderRows) {
        this.db
          .prepare(
            `UPDATE notifications
             SET status = 'sending', attempts = attempts + 1, next_attempt_at = ?,
                 next_reminder_at = NULL, reminder_count = reminder_count + 1,
                 delivered_channels_json = NULL, error = NULL
             WHERE id = ? AND status = 'delivered' AND read_at IS NULL`,
          )
          .run(leaseUntil, String(row.id));
      }
      for (const row of reminderRows) {
        claimed.push({
          ...rowToNotification(row),
          status: "sending" as const,
          attempts: Number(row.attempts ?? 0) + 1,
          reminderCount: Number(row.reminder_count ?? 0) + 1,
          nextAttemptAt: leaseUntil,
        });
      }
      return claimed;
    });
    return claim(nowIso, Math.max(1, Math.min(limit, 200)));
  }

  countUnreadNotifications(tenantId: string, userId: string): number {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS c FROM notifications
         WHERE tenant_id = ? AND user_id = ? AND read_at IS NULL
           AND status IN ('delivered', 'partial')`,
      )
      .get(tenantId, userId) as { c?: number } | undefined;
    return Number(row?.c ?? 0);
  }

  listUnreadNotifications(tenantId: string, userId: string, limit = 500): NotificationRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM notifications
         WHERE tenant_id = ? AND user_id = ? AND read_at IS NULL
           AND status IN ('delivered', 'partial')
         ORDER BY created_at DESC LIMIT ?`,
      )
      .all(tenantId, userId, Math.min(1000, Math.max(1, limit))) as Array<Record<string, unknown>>;
    return rows.map(rowToNotification);
  }

  markNotificationRead(id: string, tenantId: string, userId: string): boolean {
    const current = this.db
      .prepare(`SELECT * FROM notifications WHERE id = ? AND tenant_id = ? AND user_id = ?`)
      .get(id, tenantId, userId) as Record<string, unknown> | undefined;
    if (!current) return false;
    const ts = this.nowIso;
    const info = this.db
      .prepare(
        `UPDATE notifications
         SET read_at = ?, next_reminder_at = NULL,
             status = CASE WHEN status IN ('pending', 'sending') THEN 'cancelled' ELSE status END
         WHERE id = ? AND tenant_id = ? AND user_id = ? AND read_at IS NULL`,
      )
      .run(ts, id, tenantId, userId);
    if (info.changes > 0) {
      const payload = parseJson<{ data?: Record<string, unknown> }>(String(current.payload_json ?? "{}"), {});
      const roomId = typeof current.room_id === "string" ? current.room_id : typeof payload.data?.roomId === "string" ? payload.data.roomId : null;
      const messageId = typeof current.message_id === "string" ? current.message_id : typeof payload.data?.messageId === "string" ? payload.data.messageId : null;
      if (roomId && messageId) {
        this.markMessagesRead({ tenantId, userId, roomId, messageIds: [messageId], source: "push_click" });
      }
    }
    return info.changes > 0;
  }

  markAllNotificationsRead(tenantId: string, userId: string): number {
    const ts = this.nowIso;
    return this.db
      .prepare(
        `UPDATE notifications
         SET read_at = ?, next_reminder_at = NULL,
             status = CASE WHEN status = 'pending' THEN 'cancelled' ELSE status END
         WHERE tenant_id = ? AND user_id = ? AND read_at IS NULL`,
      )
      .run(ts, tenantId, userId).changes;
  }

  /**
   * Marks unread chat notifications that belong to one conversation as read.
   * Covers room notifications (room_id) and personal assistant messages
   * (data.conversationId / data.messageId or the legacy `assistant:<messageId>` tag).
   */
  markChatNotificationsRead(tenantId: string, userId: string, conversationId: string): number {
    const rows = this.db
      .prepare(
        `SELECT id, payload_json, room_id, message_id FROM notifications
         WHERE tenant_id = ? AND user_id = ? AND read_at IS NULL AND kind = 'chat'`,
      )
      .all(tenantId, userId) as Array<{ id: string; payload_json: string; room_id?: string | null; message_id?: string | null }>;
    const ids: string[] = [];
    for (const row of rows) {
      if (row.room_id && row.room_id === conversationId) {
        ids.push(row.id);
        continue;
      }
      const payload = parseJson<{ data?: Record<string, unknown>; tag?: string }>(row.payload_json, {});
      const data = payload.data ?? {};
      let targetConversation = typeof data.conversationId === "string" ? data.conversationId : "";
      if (!targetConversation) {
        let messageId = typeof row.message_id === "string" && row.message_id
          ? row.message_id
          : typeof data.messageId === "string"
            ? data.messageId
            : "";
        if (!messageId && typeof payload.tag === "string") {
          const match = /^(?:assistant|chat|room-message):(.+)$/.exec(payload.tag);
          if (match) messageId = match[1] ?? "";
        }
        if (messageId) targetConversation = this.getMessage(messageId)?.conversationId ?? "";
      }
      if (targetConversation === conversationId) ids.push(row.id);
    }
    if (ids.length === 0) return 0;
    const ts = this.nowIso;
    const update = this.db.prepare(
      `UPDATE notifications
       SET read_at = ?, next_reminder_at = NULL,
           status = CASE WHEN status IN ('pending', 'sending') THEN 'cancelled' ELSE status END
       WHERE id = ? AND tenant_id = ? AND user_id = ? AND read_at IS NULL`,
    );
    return this.runInTransaction(() => {
      let changed = 0;
      for (const id of ids) changed += update.run(ts, id, tenantId, userId).changes;
      return changed;
    });
  }

  markNotificationsReadForRoom(tenantId: string, userId: string, roomId: string, upToSeq?: number): number {
    const rows = this.db
      .prepare(`SELECT id, payload_json, room_id, message_id FROM notifications WHERE tenant_id = ? AND user_id = ? AND read_at IS NULL`)
      .all(tenantId, userId) as Array<{ id: string; payload_json: string; room_id?: string | null; message_id?: string | null }>;
    const latestSeq = upToSeq !== undefined ? this.latestConversationEventSeq(roomId) : 0;
    const eventSeqStmt = this.db.prepare(
      `SELECT MAX(seq) AS seq FROM conversation_events WHERE conversation_id = ? AND message_id = ?`,
    );
    const ids = rows
      .filter((row) => {
        const payload = parseJson<{ data?: Record<string, unknown> }>(row.payload_json, {});
        const rowRoomId = typeof row.room_id === "string" ? row.room_id : typeof payload.data?.roomId === "string" ? payload.data.roomId : null;
        if (rowRoomId !== roomId) return false;
        if (upToSeq === undefined) return true;
        const messageId = typeof row.message_id === "string" ? row.message_id : typeof payload.data?.messageId === "string" ? payload.data.messageId : null;
        if (!messageId) return upToSeq >= latestSeq;
        const event = eventSeqStmt.get(roomId, messageId) as { seq?: number | null } | undefined;
        const seq = Number(event?.seq ?? 0);
        return seq > 0 && seq <= upToSeq;
      })
      .map((row) => row.id);
    if (ids.length === 0) return 0;
    const ts = this.nowIso;
    const update = this.db.prepare(
      `UPDATE notifications
       SET read_at = ?, next_reminder_at = NULL,
           status = CASE WHEN status IN ('pending', 'sending') THEN 'cancelled' ELSE status END
       WHERE id = ? AND tenant_id = ? AND user_id = ? AND read_at IS NULL`,
    );
    return this.runInTransaction(() => {
      let changed = 0;
      for (const id of ids) changed += update.run(ts, id, tenantId, userId).changes;
      return changed;
    });
  }

  scheduleNotificationReminder(id: string, nextReminderAt: string | null): void {
    this.db.prepare(`UPDATE notifications SET next_reminder_at = ? WHERE id = ? AND read_at IS NULL`).run(nextReminderAt, id);
  }

  clearNotificationRemindersForRoom(tenantId: string, userId: string, roomId: string, exceptId: string): void {
    this.db
      .prepare(
        `UPDATE notifications
         SET next_reminder_at = NULL
         WHERE tenant_id = ? AND user_id = ? AND room_id = ? AND id <> ? AND read_at IS NULL`,
      )
      .run(tenantId, userId, roomId, exceptId);
  }

  /** R-28: channels already delivered for a notification (per-channel retry of partial deliveries). */
  getNotificationDeliveredChannels(id: string): string[] {
    const row = this.db.prepare(`SELECT delivered_channels_json FROM notifications WHERE id = ?`).get(id) as { delivered_channels_json?: string | null } | undefined;
    const parsed = parseJson<unknown>(row?.delivered_channels_json ?? null, []);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  }

  setNotificationDeliveredChannels(id: string, channels: string[]): void {
    this.db.prepare(`UPDATE notifications SET delivered_channels_json = ? WHERE id = ?`).run(JSON.stringify([...new Set(channels)]), id);
  }

  finishNotification(id: string, status: NotificationRecord["status"], error?: string, nextAttemptAt?: string): void {
    const ts = this.nowIso;
    this.db
      .prepare(
        `UPDATE notifications
         SET status = ?, error = ?, next_attempt_at = ?,
             next_reminder_at = CASE WHEN ? = 'delivered' THEN next_reminder_at ELSE NULL END,
             delivered_at = CASE WHEN ? = 'delivered' THEN ? ELSE delivered_at END
         WHERE id = ?`,
      )
      .run(status, error ?? null, nextAttemptAt ?? null, status, status, ts, id);
  }

  requeueStaleNotifications(nowIso: string): void {
    this.db
      .prepare(`UPDATE notifications SET status = 'pending', next_attempt_at = NULL WHERE status = 'sending' AND read_at IS NULL AND next_attempt_at IS NOT NULL AND next_attempt_at <= ?`)
      .run(nowIso);
  }

  addPushSubscription(input: Omit<PushSubscriptionRecord, "id" | "createdAt">): PushSubscriptionRecord {
    const existing = this.db
      .prepare(`SELECT * FROM push_subscriptions WHERE user_id = ? AND endpoint = ?`)
      .get(input.userId, input.endpoint) as Record<string, unknown> | undefined;
    if (existing) {
      this.db
        .prepare(`UPDATE push_subscriptions SET p256dh = ?, auth = ?, user_agent = ? WHERE id = ?`)
        .run(input.p256dh, input.auth, input.userAgent ?? null, String(existing.id));
      return this.mapPush(this.db.prepare(`SELECT * FROM push_subscriptions WHERE id = ?`).get(String(existing.id)) as Record<string, unknown>);
    }
    const id = shortId("push");
    this.db
      .prepare(`INSERT INTO push_subscriptions (id, tenant_id, user_id, endpoint, p256dh, auth, user_agent, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, input.tenantId, input.userId, input.endpoint, input.p256dh, input.auth, input.userAgent ?? null, this.nowIso);
    return this.mapPush(this.db.prepare(`SELECT * FROM push_subscriptions WHERE id = ?`).get(id) as Record<string, unknown>);
  }

  getPushVapidKeys(): { publicKey: string; privateKey: string; subject?: string; createdAt: string } | null {
    const row = this.db.prepare(`SELECT * FROM push_vapid_keys WHERE id = 1`).get() as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      publicKey: String(row.public_key),
      privateKey: String(row.private_key),
      ...(row.subject ? { subject: String(row.subject) } : {}),
      createdAt: String(row.created_at),
    };
  }

  insertPushVapidKeysIfAbsent(input: { publicKey: string; privateKey: string; subject?: string }): void {
    this.db
      .prepare(`INSERT OR IGNORE INTO push_vapid_keys (id, public_key, private_key, subject, created_at, updated_at) VALUES (1, ?, ?, ?, ?, ?)`)
      .run(input.publicKey, input.privateKey, input.subject ?? null, this.nowIso, this.nowIso);
  }

  consumePushActionNonce(nonce: string, expiresAtMs: number): boolean {
    this.db.prepare("DELETE FROM push_action_nonces WHERE expires_at <= ?").run(Date.now());
    const res = this.db.prepare("INSERT OR IGNORE INTO push_action_nonces (nonce, expires_at, created_at) VALUES (?, ?, ?)").run(nonce, expiresAtMs, this.nowIso);
    return res.changes > 0;
  }

  private mapPush(row: Record<string, unknown>): PushSubscriptionRecord {
    return {
      id: String(row.id),
      tenantId: String(row.tenant_id),
      userId: String(row.user_id),
      endpoint: String(row.endpoint),
      p256dh: String(row.p256dh),
      auth: String(row.auth),
      ...(row.user_agent ? { userAgent: String(row.user_agent) } : {}),
      createdAt: String(row.created_at),
    };
  }

  listPushSubscriptions(userId: string): PushSubscriptionRecord[] {
    const rows = this.db.prepare(`SELECT * FROM push_subscriptions WHERE user_id = ?`).all(userId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapPush(r));
  }

  deletePushSubscription(id: string, userId: string): boolean {
    return this.db.prepare(`DELETE FROM push_subscriptions WHERE id = ? AND user_id = ?`).run(id, userId).changes > 0;
  }

  getNotificationPreferences(userId: string): NotificationPreferences {
    const row = this.db
      .prepare(`SELECT notify_room_mode, notify_personal_messages, notify_reminders, notify_approvals, notify_tasks, notify_digests, notify_invites, notify_system, notify_repeat_important FROM user_settings WHERE user_id = ?`)
      .get(userId) as Record<string, unknown> | undefined;
    const roomMode = row?.notify_room_mode === "mentions" || row?.notify_room_mode === "muted" ? row.notify_room_mode : "all";
    return {
      roomMessages: roomMode,
      personalMessages: Number(row?.notify_personal_messages ?? 0) !== 0,
      reminders: Number(row?.notify_reminders ?? 1) !== 0,
      approvals: Number(row?.notify_approvals ?? 1) !== 0,
      tasks: Number(row?.notify_tasks ?? 1) !== 0,
      digests: Number(row?.notify_digests ?? 1) !== 0,
      invites: Number(row?.notify_invites ?? 1) !== 0,
      system: Number(row?.notify_system ?? 1) !== 0,
      repeatImportant: Number(row?.notify_repeat_important ?? 1) !== 0,
    };
  }

  setNotificationPreferences(userId: string, patch: Partial<NotificationPreferences>): NotificationPreferences {
    const current = this.getNotificationPreferences(userId);
    const next: NotificationPreferences = {
      roomMessages:
        patch.roomMessages === "all" || patch.roomMessages === "mentions" || patch.roomMessages === "muted"
          ? patch.roomMessages
          : current.roomMessages,
      personalMessages: patch.personalMessages ?? current.personalMessages,
      reminders: patch.reminders ?? current.reminders,
      approvals: patch.approvals ?? current.approvals,
      tasks: patch.tasks ?? current.tasks,
      digests: patch.digests ?? current.digests,
      invites: patch.invites ?? current.invites,
      system: patch.system ?? current.system,
      repeatImportant: patch.repeatImportant ?? current.repeatImportant,
    };
    this.db
      .prepare(
        `INSERT INTO user_settings (
           user_id, permission_mode, notify_room_mode, notify_personal_messages, notify_reminders,
           notify_approvals, notify_tasks, notify_digests, notify_invites, notify_system, notify_repeat_important, updated_at
         ) VALUES (?, 'default', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           notify_room_mode = excluded.notify_room_mode,
           notify_personal_messages = excluded.notify_personal_messages,
           notify_reminders = excluded.notify_reminders,
           notify_approvals = excluded.notify_approvals,
           notify_tasks = excluded.notify_tasks,
           notify_digests = excluded.notify_digests,
           notify_invites = excluded.notify_invites,
           notify_system = excluded.notify_system,
           notify_repeat_important = excluded.notify_repeat_important,
           updated_at = excluded.updated_at`,
      )
      .run(
        userId,
        next.roomMessages,
        next.personalMessages ? 1 : 0,
        next.reminders ? 1 : 0,
        next.approvals ? 1 : 0,
        next.tasks ? 1 : 0,
        next.digests ? 1 : 0,
        next.invites ? 1 : 0,
        next.system ? 1 : 0,
        next.repeatImportant ? 1 : 0,
        this.nowIso,
      );
    return next;
  }

  // ---------- secretary cross-room context (owner opt-in, read-only) ----------
  getSecretaryCrossRoomAccess(userId: string): boolean {
    const row = this.db
      .prepare(`SELECT secretary_cross_room_access FROM user_settings WHERE user_id = ?`)
      .get(userId) as { secretary_cross_room_access?: number | null } | undefined;
    return Number(row?.secretary_cross_room_access ?? 0) === 1;
  }

  setSecretaryCrossRoomAccess(userId: string, enabled: boolean): void {
    this.db
      .prepare(
        `INSERT INTO user_settings (user_id, permission_mode, secretary_cross_room_access, updated_at)
         VALUES (?, 'default', ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           secretary_cross_room_access = excluded.secretary_cross_room_access,
           updated_at = excluded.updated_at`,
      )
      .run(userId, enabled ? 1 : 0, this.nowIso);
  }

  listSecretaryRooms(input: { tenantId: string; limit?: number; includeArchived?: boolean }): Array<{
    room: Room;
    spaceName?: string;
    archived: boolean;
    messageCount: number;
  }> {
    const limit = Math.min(Math.max(Math.floor(input.limit ?? 100), 1), 200);
    const includeArchived = input.includeArchived !== false;
    const rows = this.db
      .prepare(
        `SELECT c.*,
           s.name AS joined_space_name,
           s.archived_at AS joined_space_archived_at,
           (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id AND m.deleted_at IS NULL) AS message_count
         FROM conversations c
         LEFT JOIN spaces s ON s.id = c.space_id AND s.tenant_id = c.tenant_id
         WHERE c.tenant_id = ? AND c.kind = 'group' AND c.space_id IS NOT NULL AND c.deleted_at IS NULL
           ${includeArchived ? "" : "AND COALESCE(c.archived, 0) = 0 AND COALESCE(c.archived_at, '') = '' AND COALESCE(s.archived_at, '') = ''"}
         ORDER BY c.updated_at DESC LIMIT ?`,
      )
      .all(input.tenantId, limit) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      room: rowToRoom(row),
      ...(row.joined_space_name ? { spaceName: String(row.joined_space_name) } : {}),
      archived: Boolean(row.archived_at) || Boolean(row.joined_space_archived_at) || Number(row.archived ?? 0) !== 0,
      messageCount: Number(row.message_count ?? 0),
    }));
  }

  getSecretaryRoom(roomId: string, tenantId: string): { room: Room; spaceName?: string; archived: boolean; messageCount: number } | null {
    const row = this.db
      .prepare(
        `SELECT c.*,
           s.name AS joined_space_name,
           s.archived_at AS joined_space_archived_at,
           (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id AND m.deleted_at IS NULL) AS message_count
         FROM conversations c
         LEFT JOIN spaces s ON s.id = c.space_id AND s.tenant_id = c.tenant_id
         WHERE c.id = ? AND c.tenant_id = ? AND c.kind = 'group' AND c.space_id IS NOT NULL AND c.deleted_at IS NULL`,
      )
      .get(roomId, tenantId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      room: rowToRoom(row),
      ...(row.joined_space_name ? { spaceName: String(row.joined_space_name) } : {}),
      archived: Boolean(row.archived_at) || Boolean(row.joined_space_archived_at) || Number(row.archived ?? 0) !== 0,
      messageCount: Number(row.message_count ?? 0),
    };
  }

  listMessageAttachments(messageId: string, tenantId: string): AttachmentRecord[] {
    const rows = this.db
      .prepare(`SELECT * FROM attachments WHERE message_id = ? AND tenant_id = ? AND status <> 'deleted' ORDER BY created_at ASC, id ASC`)
      .all(messageId, tenantId) as Array<Record<string, unknown>>;
    return rows.map(rowToAttachment);
  }

  listSecretaryRoomMessages(input: {
    roomId: string;
    tenantId: string;
    from?: string;
    to?: string;
    before?: string;
    /** Tie-breaker for `before` when multiple messages share the same created_at. */
    beforeId?: string;
    limit?: number;
  }): { messages: Message[]; hasMore: boolean } {
    const limit = Math.min(Math.max(Math.floor(input.limit ?? 50), 1), 200);
    // Tenant/room predicates live in the query itself so callers cannot read
    // messages from another tenant or a non-room conversation by mistake.
    const where = [
      "m.conversation_id = ?",
      "c.tenant_id = ?",
      "c.kind = 'group'",
      "c.space_id IS NOT NULL",
      "c.deleted_at IS NULL",
      "m.deleted_at IS NULL",
    ];
    const params: unknown[] = [input.roomId, input.tenantId];
    if (input.from) {
      where.push("m.created_at >= ?");
      params.push(input.from);
    }
    if (input.to) {
      where.push("m.created_at <= ?");
      params.push(input.to);
    }
    if (input.before) {
      if (input.beforeId) {
        where.push("(m.created_at < ? OR (m.created_at = ? AND m.id < ?))");
        params.push(input.before, input.before, input.beforeId);
      } else {
        where.push("m.created_at < ?");
        params.push(input.before);
      }
    }
    const rows = this.db
      .prepare(
        `SELECT m.* FROM messages m JOIN conversations c ON c.id = m.conversation_id
         WHERE ${where.join(" AND ")} ORDER BY m.created_at DESC, m.id DESC LIMIT ?`,
      )
      .all(...params, limit + 1) as Array<Record<string, unknown>>;
    const hasMore = rows.length > limit;
    const selected = (hasMore ? rows.slice(0, limit) : rows).reverse();
    return { messages: selected.map(rowToMessage), hasMore };
  }

  searchSecretaryRoomMessages(input: {
    tenantId: string;
    query: string;
    roomId?: string;
    from?: string;
    to?: string;
    limit?: number;
  }): Array<{ message: Message; attachments: AttachmentRecord[]; matchedIn: "text" | "attachment" | "both" }> {
    const limit = Math.min(Math.max(Math.floor(input.limit ?? 20), 1), 50);
    const lower = input.query.toLowerCase();
    const scanLimit = 5000;
    const where = ["c.tenant_id = ?", "c.kind = 'group'", "c.space_id IS NOT NULL", "c.deleted_at IS NULL", "m.deleted_at IS NULL"];
    const params: unknown[] = [input.tenantId];
    if (input.roomId) {
      where.push("c.id = ?");
      params.push(input.roomId);
    }
    if (input.from) {
      where.push("m.created_at >= ?");
      params.push(input.from);
    }
    if (input.to) {
      where.push("m.created_at <= ?");
      params.push(input.to);
    }
    const matched = new Map<string, { message: Message; text: boolean; attachment: boolean }>();
    const messageRows = this.db
      .prepare(
        `SELECT m.* FROM messages m JOIN conversations c ON c.id = m.conversation_id
         WHERE ${where.join(" AND ")} ORDER BY m.created_at DESC, m.id DESC LIMIT ?`,
      )
      .all(...params, scanLimit) as Array<Record<string, unknown>>;
    for (const row of messageRows) {
      const message = rowToMessage(row);
      if (!message.content.toLowerCase().includes(lower)) continue;
      matched.set(message.id, { message, text: true, attachment: false });
    }
    const attachmentRows = this.db
      .prepare(
        `SELECT a.* FROM attachments a
         JOIN messages m ON m.id = a.message_id
         JOIN conversations c ON c.id = m.conversation_id
         WHERE ${where.join(" AND ")} AND a.status <> 'deleted'
           AND (a.text_content IS NOT NULL OR a.transcript IS NOT NULL)
         ORDER BY m.created_at DESC, a.id DESC LIMIT ?`,
      )
      .all(...params, scanLimit) as Array<Record<string, unknown>>;
    for (const row of attachmentRows) {
      const haystack = `${String(row.text_content ?? "")}\n${String(row.transcript ?? "")}`.toLowerCase();
      if (!haystack.includes(lower)) continue;
      const messageId = String(row.message_id ?? "");
      if (!messageId) continue;
      const existing = matched.get(messageId);
      if (existing) {
        existing.attachment = true;
        continue;
      }
      const message = this.getMessage(messageId);
      if (!message || message.deletedAt) continue;
      matched.set(messageId, { message, text: false, attachment: true });
    }
    return [...matched.values()]
      .sort((a, b) => b.message.createdAt.localeCompare(a.message.createdAt) || b.message.id.localeCompare(a.message.id))
      .slice(0, limit)
      .map((entry) => ({
        message: entry.message,
        attachments: this.listMessageAttachments(entry.message.id, input.tenantId),
        matchedIn: entry.text && entry.attachment ? "both" : entry.attachment ? "attachment" : "text",
      }));
  }


  // ---------- finance ----------
  addFinanceExpense(input: {
    tenantId: string;
    userId: string;
    conversationId?: string;
    scope?: FinanceExpenseRecord["scope"];
    date: string;
    vendor: string;
    amount: number;
    currency: string;
    category?: string;
    paymentMethod?: string;
    source?: string;
    sourceKey?: string;
    confidence?: number;
  }): FinanceExpenseRecord {
    if (!Number.isFinite(input.amount) || input.amount <= 0) throw new Error("Finance amount must be a positive finite number.");
    const amountMinor = Math.round(input.amount * 100);
    if (!Number.isFinite(amountMinor) || amountMinor <= 0) throw new Error("Finance amount must be at least 0.01.");
    const vendor = input.vendor.trim();
    if (!vendor) throw new Error("Finance vendor is required.");
    const currency = normalizeFinanceCurrency(input.currency);
    const date = financeDate(input.date, "date", true)!;
    const scope = input.scope ?? "personal";
    if (scope !== "personal" && !input.conversationId) {
      throw new Error("Finance conversationId is required for chat/workspace scope.");
    }
    const sourceKey = input.sourceKey?.trim() || null;
    if (sourceKey) {
      const existing = this.db
        .prepare(`SELECT * FROM finance_expenses WHERE tenant_id = ? AND user_id = ? AND source_key = ?`)
        .get(input.tenantId, input.userId, sourceKey) as Record<string, unknown> | undefined;
      if (existing) return rowToFinanceExpense(existing);
    }
    const id = shortId("fexp");
    const ts = this.nowIso;
    try {
      this.db
        .prepare(
          `INSERT INTO finance_expenses (id, tenant_id, user_id, conversation_id, scope, date, vendor, amount_minor, currency, category, payment_method, source, source_key, confidence, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(id, input.tenantId, input.userId, input.conversationId ?? null, scope, date, vendor, amountMinor, currency, input.category?.trim() || null, input.paymentMethod?.trim() || null, input.source ?? "pwa", sourceKey, input.confidence ?? 1, ts, ts);
    } catch (error) {
      const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
      if (sourceKey && code.startsWith("SQLITE_CONSTRAINT")) {
        const existing = this.db
          .prepare(`SELECT * FROM finance_expenses WHERE tenant_id = ? AND user_id = ? AND source_key = ?`)
          .get(input.tenantId, input.userId, sourceKey) as Record<string, unknown> | undefined;
        if (existing) {
          const sameAmount = Number(existing.amount_minor) === amountMinor;
          const sameCurrency = String(existing.currency) === currency;
          const sameDate = String(existing.date) === date;
          const sameVendor = String(existing.vendor) === vendor;
          if (!sameAmount || !sameCurrency || !sameDate || !sameVendor) {
            throw new Error("Finance idempotency conflict for sourceKey.");
          }
          return rowToFinanceExpense(existing);
        }
      }
      throw error;
    }
    const row = this.db.prepare(`SELECT * FROM finance_expenses WHERE id = ?`).get(id) as Record<string, unknown>;
    return rowToFinanceExpense(row);
  }

  getFinanceExpense(id: string, tenantId: string, userId: string): FinanceExpenseRecord | null {
    const row = this.db.prepare(`SELECT * FROM finance_expenses WHERE id = ? AND tenant_id = ? AND user_id = ?`).get(id, tenantId, userId) as Record<string, unknown> | undefined;
    return row ? rowToFinanceExpense(row) : null;
  }

  listFinanceExpenses(
    tenantId: string,
    userId: string,
    options: { from?: string; to?: string; category?: string; conversationId?: string; scope?: FinanceExpenseRecord["scope"] } = {},
  ): FinanceExpenseRecord[] {
    const scope = options.scope ?? "personal";
    if (scope !== "personal" && !options.conversationId) {
      throw new Error("Finance conversationId is required for chat/workspace scope.");
    }
    const where = ["tenant_id = ?", "user_id = ?", "scope = ?"];
    const params: unknown[] = [tenantId, userId, scope];
    if (options.from) { where.push("substr(date, 1, 10) >= ?"); params.push(financeDate(options.from, "from", true)!); }
    if (options.to) { where.push("substr(date, 1, 10) <= ?"); params.push(financeDate(options.to, "to", true)!); }
    if (options.category) { where.push("category = ?"); params.push(options.category); }
    if (scope !== "personal" && options.conversationId) { where.push("conversation_id = ?"); params.push(options.conversationId); }
    const rows = this.db.prepare(`SELECT * FROM finance_expenses WHERE ${where.join(" AND ")} ORDER BY date ASC, created_at ASC`).all(...params) as Array<Record<string, unknown>>;
    return rows.map(rowToFinanceExpense);
  }

  summarizeFinanceExpenses(
    tenantId: string,
    userId: string,
    options: { from?: string; to?: string; category?: string; conversationId?: string; scope?: FinanceExpenseRecord["scope"] } = {},
  ): Array<{ currency: string; total: number; totalMinor: number; count: number; byCategory: Record<string, number> }> {
    const items = this.listFinanceExpenses(tenantId, userId, options);
    const buckets = new Map<string, { totalMinor: number; count: number; byCategory: Record<string, number> }>();
    for (const item of items) {
      const bucket = buckets.get(item.currency) ?? { totalMinor: 0, count: 0, byCategory: {} };
      bucket.totalMinor += item.amountMinor;
      bucket.count += 1;
      const category = item.category ?? "uncategorized";
      bucket.byCategory[category] = (bucket.byCategory[category] ?? 0) + item.amountMinor;
      buckets.set(item.currency, bucket);
    }
    return [...buckets.entries()].map(([currency, bucket]) => ({
      currency,
      total: bucket.totalMinor / 100,
      totalMinor: bucket.totalMinor,
      count: bucket.count,
      byCategory: Object.fromEntries(Object.entries(bucket.byCategory).map(([key, value]) => [key, value / 100])),
    }));
  }

  addFinanceInvoice(input: {
    tenantId: string;
    userId: string;
    conversationId?: string;
    scope?: FinanceInvoiceRecord["scope"];
    number: string;
    vendor?: string;
    amount: number;
    currency: string;
    dueDate?: string;
  }): FinanceInvoiceRecord {
    if (!Number.isFinite(input.amount) || input.amount <= 0) throw new Error("Finance amount must be a positive finite number.");
    const amountMinor = Math.round(input.amount * 100);
    if (!Number.isFinite(amountMinor) || amountMinor <= 0) throw new Error("Finance amount must be at least 0.01.");
    const number = input.number.trim();
    if (!number) throw new Error("Finance invoice number is required.");
    const currency = normalizeFinanceCurrency(input.currency);
    const dueDate = financeDate(input.dueDate ?? "", "dueDate", false);
    const scope = input.scope ?? "personal";
    if (scope !== "personal" && !input.conversationId) {
      throw new Error("Finance conversationId is required for chat/workspace scope.");
    }
    const now = this.now();
    const ts = this.nowIso;
    const status: FinanceInvoiceRecord["status"] = dueDate ? (new Date(dueDate).getTime() <= now.getTime() ? "overdue" : "sent") : "draft";
    const id = shortId("finv");
    this.db
      .prepare(
        `INSERT INTO finance_invoices (id, tenant_id, user_id, conversation_id, scope, number, vendor, amount_minor, currency, due_date, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
        .run(id, input.tenantId, input.userId, input.conversationId ?? null, scope, number, input.vendor?.trim() || null, amountMinor, currency, dueDate ?? null, status, ts, ts);
    const row = this.db.prepare(`SELECT * FROM finance_invoices WHERE id = ?`).get(id) as Record<string, unknown>;
    return rowToFinanceInvoice(row);
  }

  getFinanceInvoice(id: string, tenantId: string, userId: string): FinanceInvoiceRecord | null {
    const row = this.db.prepare(`SELECT * FROM finance_invoices WHERE id = ? AND tenant_id = ? AND user_id = ?`).get(id, tenantId, userId) as Record<string, unknown> | undefined;
    return row ? rowToFinanceInvoice(row) : null;
  }

  listFinanceInvoices(
    tenantId: string,
    userId: string,
    status?: FinanceInvoiceRecord["status"],
    options: { scope?: FinanceInvoiceRecord["scope"]; conversationId?: string; allScopes?: boolean } = {},
  ): FinanceInvoiceRecord[] {
    const where = ["tenant_id = ?", "user_id = ?"];
    const params: unknown[] = [tenantId, userId];
    if (status) {
      where.push("status = ?");
      params.push(status);
    }
    if (!options.allScopes) {
      const scope = options.scope ?? "personal";
      if (scope !== "personal" && !options.conversationId) throw new Error("Finance conversationId is required for chat/workspace scope.");
      where.push("scope = ?");
      params.push(scope);
      if (scope !== "personal") {
        where.push("conversation_id = ?");
        params.push(options.conversationId);
      }
    }
    const rows = this.db
      .prepare(`SELECT * FROM finance_invoices WHERE ${where.join(" AND ")} ORDER BY created_at ASC`)
      .all(...params) as Array<Record<string, unknown>>;
    return rows.map(rowToFinanceInvoice);
  }

  setFinanceInvoiceStatus(id: string, tenantId: string, userId: string, status: FinanceInvoiceRecord["status"]): FinanceInvoiceRecord | null {
    const current = this.getFinanceInvoice(id, tenantId, userId);
    if (!current) return null;
    const transitions: Record<FinanceInvoiceRecord["status"], readonly FinanceInvoiceRecord["status"][]> = {
      draft: ["sent", "cancelled"],
      sent: ["due", "overdue", "paid", "cancelled"],
      due: ["sent", "overdue", "paid", "cancelled"],
      overdue: ["sent", "due", "paid", "cancelled"],
      paid: [],
      cancelled: [],
    };
    if (current.status !== status && !transitions[current.status].includes(status)) throw new Error(`Cannot change invoice from ${current.status} to ${status}.`);
    this.db.prepare(`UPDATE finance_invoices SET status = ?, updated_at = ? WHERE id = ? AND tenant_id = ? AND user_id = ?`).run(status, this.nowIso, id, tenantId, userId);
    return this.getFinanceInvoice(id, tenantId, userId);
  }

  refreshFinanceInvoiceStatuses(tenantId: string, userId: string, now = this.now()): number {
    const rows = this.listFinanceInvoices(tenantId, userId, undefined, { allScopes: true });
    let changed = 0;
    for (const invoice of rows) {
      const next = nextFinanceInvoiceStatus(invoice.status, invoice.dueDate, now);
      if (next !== invoice.status) {
        this.db.prepare(`UPDATE finance_invoices SET status = ?, updated_at = ? WHERE id = ? AND tenant_id = ? AND user_id = ?`).run(next, this.nowIso, invoice.id, tenantId, userId);
        changed += 1;
      }
    }
    return changed;
  }

  // ---------- memory ----------
  addMemory(input: {
    tenantId: string;
    userId: string;
    kind: MemoryKind;
    text: string;
    status?: MemoryItem["status"];
    confidence?: number;
    importance?: number;
    sourceChannel?: Channel;
    sourceConversationId?: string;
    sourceMessageId?: string;
    key?: string;
    supersededBy?: string;
    trust?: MemoryItem["trust"];
    trustReason?: string;
  }): MemoryItem {
    const normalized = input.text.trim();
    if (!normalized) throw new Error("memory_text_required");
    const normalizedKey = input.key?.trim().toLowerCase().replace(/\s+/g, " ") || undefined;
    const existing = this.db
      .prepare(
        `SELECT * FROM memory_items
         WHERE tenant_id = ? AND user_id = ? AND status != 'superseded'
           AND LOWER(TRIM(text)) = LOWER(TRIM(?))
         ORDER BY importance DESC, updated_at DESC LIMIT 1`,
      )
      .get(input.tenantId, input.userId, normalized) as Record<string, unknown> | undefined;
    if (existing) {
      const current = rowToMemory(existing);
      this.db
        .prepare(
          `UPDATE memory_items SET importance = ?, confidence = ?,
             source_channel = COALESCE(?, source_channel),
             source_conversation_id = COALESCE(?, source_conversation_id),
             source_message_id = COALESCE(?, source_message_id),
             updated_at = ? WHERE id = ?`,
        )
        .run(
          Math.max(current.importance, input.importance ?? 0.5),
          Math.max(current.confidence, input.confidence ?? 1),
          input.sourceChannel ?? null,
          input.sourceConversationId ?? null,
          input.sourceMessageId ?? null,
          this.nowIso,
          current.id,
        );
      return this.getMemory(current.id)!;
    }
    const id = shortId("mem");
    const ts = this.nowIso;
    const trust = input.trust ?? "trusted";
    const trustReason = input.trustReason ?? "direct";
    this.db
      .prepare(
        `INSERT INTO memory_items (id, tenant_id, user_id, kind, text, status, confidence, importance, source_channel, source_conversation_id, source_message_id, memory_key, superseded_by, trust, trust_reason, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.tenantId,
        input.userId,
        input.kind,
        normalized,
        input.status ?? "active",
        input.confidence ?? 1,
        input.importance ?? 0.5,
        input.sourceChannel ?? null,
        input.sourceConversationId ?? null,
        input.sourceMessageId ?? null,
        normalizedKey ?? null,
        input.supersededBy ?? null,
        trust,
        trustReason,
        ts,
        ts,
      );
    if (this.ftsEnabled) {
      try {
        this.db.prepare(`INSERT INTO memory_fts(memory_id, text) VALUES (?, ?)`).run(id, input.text);
      } catch {
        // FTS is an optimization; lexical fallback remains available.
      }
    }
    const created = this.getMemory(id)!;
    this.saveMemoryItemRevision(created);
    if (input.kind === "directive" && normalizedKey) {
      const previous = this.db
        .prepare(
          `SELECT * FROM memory_items
           WHERE tenant_id = ? AND user_id = ? AND memory_key = ? AND status = 'active' AND id != ?`,
        )
        .all(input.tenantId, input.userId, normalizedKey, id) as Array<Record<string, unknown>>;
      for (const row of previous) {
        this.db
          .prepare(`UPDATE memory_items SET status = 'superseded', superseded_by = ?, updated_at = ? WHERE id = ?`)
          .run(id, this.nowIso, String(row.id));
        const superseded = this.getMemory(String(row.id));
        if (superseded) this.saveMemoryItemRevision(superseded);
      }
      if (previous.length > 0) this.invalidatePromptContextsForUser(input.userId, input.tenantId);
    }
    return this.getMemory(id)!;
  }

  saveMemoryItemRevision(item: MemoryItem, createdBy?: string): void {
    const maxRow = this.db
      .prepare(`SELECT COALESCE(MAX(version), 0) AS v FROM memory_item_revisions WHERE memory_id = ?`)
      .get(item.id) as { v?: number } | undefined;
    const version = Number(maxRow?.v ?? 0) + 1;
    this.db
      .prepare(
        `INSERT INTO memory_item_revisions (id, memory_id, tenant_id, version, kind, text, status, confidence, importance, memory_key, trust, source_channel, source_conversation_id, source_message_id, created_at, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        shortId("mrev"),
        item.id,
        item.tenantId,
        version,
        item.kind,
        item.text,
        item.status,
        item.confidence,
        item.importance,
        item.key ?? null,
        item.trust ?? "trusted",
        item.sourceChannel ?? null,
        item.sourceConversationId ?? null,
        item.sourceMessageId ?? null,
        this.nowIso,
        createdBy ?? null,
      );
  }

  listMemoryItemRevisions(memoryId: string, tenantId: string): Array<{
    id: string;
    memoryId: string;
    version: number;
    kind: MemoryKind;
    text: string;
    status: string;
    confidence: number;
    importance: number;
    key?: string;
    trust?: string;
    sourceChannel?: string;
    sourceConversationId?: string;
    sourceMessageId?: string;
    createdAt: string;
    createdBy?: string;
  }> {
    const rows = this.db
      .prepare(`SELECT * FROM memory_item_revisions WHERE memory_id = ? AND tenant_id = ? ORDER BY version ASC`)
      .all(memoryId, tenantId) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.id),
      memoryId: String(row.memory_id),
      version: Number(row.version),
      kind: row.kind as MemoryKind,
      text: String(row.text),
      status: String(row.status),
      confidence: Number(row.confidence ?? 1),
      importance: Number(row.importance ?? 0.5),
      ...(row.memory_key ? { key: String(row.memory_key) } : {}),
      ...(row.trust ? { trust: String(row.trust) } : {}),
      ...(row.source_channel ? { sourceChannel: String(row.source_channel) } : {}),
      ...(row.source_conversation_id ? { sourceConversationId: String(row.source_conversation_id) } : {}),
      ...(row.source_message_id ? { sourceMessageId: String(row.source_message_id) } : {}),
      createdAt: String(row.created_at),
      ...(row.created_by ? { createdBy: String(row.created_by) } : {}),
    }));
  }

  restoreMemoryItemRevision(id: string, version: number, tenantId: string, userId: string, createdBy?: string): MemoryItem | null {
    const cur = this.getMemory(id);
    if (!cur || cur.tenantId !== tenantId || cur.userId !== userId) return null;
    const rev = this.db
      .prepare(`SELECT * FROM memory_item_revisions WHERE memory_id = ? AND tenant_id = ? AND version = ?`)
      .get(id, tenantId, version) as Record<string, unknown> | undefined;
    if (!rev) return null;
    this.db
      .prepare(
        `UPDATE memory_items SET kind = ?, text = ?, status = ?, confidence = ?, importance = ?, memory_key = ?, trust = ?, source_channel = ?, source_conversation_id = ?, source_message_id = ?, superseded_by = NULL, updated_at = ? WHERE id = ? AND tenant_id = ? AND user_id = ?`,
      )
      .run(
        String(rev.kind),
        String(rev.text),
        String(rev.status),
        Number(rev.confidence ?? 1),
        Number(rev.importance ?? 0.5),
        rev.memory_key === null || rev.memory_key === undefined ? null : String(rev.memory_key),
        rev.trust === null || rev.trust === undefined ? "trusted" : String(rev.trust),
        rev.source_channel === null || rev.source_channel === undefined ? null : String(rev.source_channel),
        rev.source_conversation_id === null || rev.source_conversation_id === undefined ? null : String(rev.source_conversation_id),
        rev.source_message_id === null || rev.source_message_id === undefined ? null : String(rev.source_message_id),
        this.nowIso,
        id,
        tenantId,
        userId,
      );
    if (this.ftsEnabled) {
      try {
        this.db.prepare(`DELETE FROM memory_fts WHERE memory_id = ?`).run(id);
        this.db.prepare(`INSERT INTO memory_fts(memory_id, text) VALUES (?, ?)`).run(id, String(rev.text));
      } catch {
        // ignore FTS sync failures
      }
    }
    const restored = this.getMemory(id)!;
    this.saveMemoryItemRevision(restored, createdBy);
    this.invalidatePromptContextsForUser(userId, tenantId);
    return restored;
  }

  listAllMemory(tenantId: string, userId: string): MemoryItem[] {
    const rows = this.db
      .prepare(`SELECT * FROM memory_items WHERE tenant_id = ? AND user_id = ? ORDER BY updated_at DESC`)
      .all(tenantId, userId) as Array<Record<string, unknown>>;
    return rows.map(rowToMemory);
  }

  createMemoryDreamRun(input: { tenantId: string; userId: string; status: string; plan: unknown }): Record<string, unknown> {
    const id = shortId("mdream");
    const ts = this.nowIso;
    this.db
      .prepare(`INSERT INTO memory_dream_runs (id, tenant_id, user_id, status, plan_json, created_at) VALUES (?, ?, ?, ?, ?, ?)`)
      .run(id, input.tenantId, input.userId, input.status, JSON.stringify(input.plan ?? []), ts);
    return this.getMemoryDreamRun(id, input.tenantId, input.userId)!;
  }

  getMemoryDreamRun(id: string, tenantId: string, userId: string): Record<string, unknown> | null {
    const row = this.db
      .prepare(`SELECT * FROM memory_dream_runs WHERE id = ? AND tenant_id = ? AND user_id = ?`)
      .get(id, tenantId, userId) as Record<string, unknown> | undefined;
    return row ?? null;
  }

  completeMemoryDreamRun(id: string, tenantId: string, patch: { status: string; applied?: unknown; error?: string }): void {
    this.db
      .prepare(`UPDATE memory_dream_runs SET status = ?, applied_json = ?, error = ?, finished_at = ? WHERE id = ? AND tenant_id = ?`)
      .run(
        patch.status,
        patch.applied === undefined ? null : JSON.stringify(patch.applied),
        patch.error ?? null,
        this.nowIso,
        id,
        tenantId,
      );
  }

  listMemoryDreamRuns(tenantId: string, userId: string, limit = 20): Array<Record<string, unknown>> {
    return this.db
      .prepare(`SELECT * FROM memory_dream_runs WHERE tenant_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT ?`)
      .all(tenantId, userId, Math.min(100, Math.max(1, limit))) as Array<Record<string, unknown>>;
  }

  createEventIntent(input: { tenantId: string; userId: string; conversationId?: string; triggerKeyword: string; actionText: string; ttlHours?: number }): Record<string, unknown> {
    const id = shortId("eint");
    const ttlHours = input.ttlHours ?? 168;
    const ts = this.nowIso;
    const expiresAt = new Date(this.now().getTime() + ttlHours * 60 * 60 * 1000).toISOString();
    this.db
      .prepare(`INSERT INTO event_intents (id, tenant_id, user_id, conversation_id, trigger_keyword, action_text, status, ttl_hours, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)`)
      .run(id, input.tenantId, input.userId, input.conversationId ?? null, input.triggerKeyword, input.actionText, ttlHours, expiresAt, ts);
    return this.getEventIntent(id, input.tenantId, input.userId)!;
  }

  private rowToEventIntent(row: Record<string, unknown>): Record<string, unknown> {
    return {
      id: String(row.id),
      tenantId: String(row.tenant_id),
      userId: String(row.user_id),
      ...(row.conversation_id ? { conversationId: String(row.conversation_id) } : {}),
      triggerKeyword: String(row.trigger_keyword),
      actionText: String(row.action_text),
      status: String(row.status),
      ttlHours: row.ttl_hours === null || row.ttl_hours === undefined ? null : Number(row.ttl_hours),
      ...(row.expires_at ? { expiresAt: String(row.expires_at) } : {}),
      ...(row.fired_at ? { firedAt: String(row.fired_at) } : {}),
      createdAt: String(row.created_at),
    };
  }

  getEventIntent(id: string, tenantId: string, userId: string): Record<string, unknown> | null {
    const row = this.db.prepare(`SELECT * FROM event_intents WHERE id = ? AND tenant_id = ? AND user_id = ?`).get(id, tenantId, userId) as Record<string, unknown> | undefined;
    return row ? this.rowToEventIntent(row) : null;
  }

  listEventIntents(tenantId: string, userId: string, conversationId?: string): Array<Record<string, unknown>> {
    const rows = (conversationId
      ? this.db.prepare(`SELECT * FROM event_intents WHERE tenant_id = ? AND user_id = ? AND (conversation_id = ? OR conversation_id IS NULL) ORDER BY created_at DESC LIMIT 100`).all(tenantId, userId, conversationId)
      : this.db.prepare(`SELECT * FROM event_intents WHERE tenant_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT 100`).all(tenantId, userId)) as Array<Record<string, unknown>>;
    return rows.map((row) => this.rowToEventIntent(row));
  }

  listActiveEventIntents(tenantId: string, userId: string, nowIso: string): Array<Record<string, unknown>> {
    const rows = this.db
      .prepare(`SELECT * FROM event_intents WHERE tenant_id = ? AND user_id = ? AND status = 'active' AND (expires_at IS NULL OR expires_at > ?) ORDER BY created_at ASC LIMIT 100`)
      .all(tenantId, userId, nowIso) as Array<Record<string, unknown>>;
    return rows.map((row) => this.rowToEventIntent(row));
  }

  markEventIntentFired(id: string, tenantId: string, userId: string): boolean {
    return this.db
      .prepare(`UPDATE event_intents SET status = 'fired', fired_at = ? WHERE id = ? AND tenant_id = ? AND user_id = ? AND status = 'active'`)
      .run(this.nowIso, id, tenantId, userId).changes > 0;
  }

  cancelEventIntent(id: string, tenantId: string, userId: string): boolean {
    return this.db
      .prepare(`UPDATE event_intents SET status = 'cancelled' WHERE id = ? AND tenant_id = ? AND user_id = ? AND status = 'active'`)
      .run(id, tenantId, userId).changes > 0;
  }

  listStandingOrders(tenantId: string, userId: string, onlyEnabled = false): Array<Record<string, unknown>> {
    const rows = (onlyEnabled
      ? this.db.prepare(`SELECT * FROM standing_orders WHERE tenant_id = ? AND user_id = ? AND enabled = 1 ORDER BY created_at ASC`).all(tenantId, userId)
      : this.db.prepare(`SELECT * FROM standing_orders WHERE tenant_id = ? AND user_id = ? ORDER BY created_at ASC`).all(tenantId, userId)) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.id),
      tenantId: String(row.tenant_id),
      userId: String(row.user_id),
      name: String(row.name),
      scope: String(row.scope),
      triggers: parseJson<unknown[]>(String(row.triggers_json ?? "[]"), []),
      approvalGates: parseJson<unknown[]>(String(row.approval_gates_json ?? "[]"), []),
      escalationRules: row.escalation_rules ? String(row.escalation_rules) : undefined,
      enabled: Number(row.enabled ?? 1) === 1,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    }));
  }

  getStandingOrder(id: string, tenantId: string, userId: string): Record<string, unknown> | null {
    return this.listStandingOrders(tenantId, userId).find((item) => item.id === id) ?? null;
  }

  createStandingOrder(input: { tenantId: string; userId: string; name: string; scope: string; triggers?: unknown[]; approvalGates?: unknown[]; escalationRules?: string; enabled?: boolean }): Record<string, unknown> {
    const id = shortId("sorder");
    const ts = this.nowIso;
    this.db
      .prepare(`INSERT INTO standing_orders (id, tenant_id, user_id, name, scope, triggers_json, approval_gates_json, escalation_rules, enabled, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, input.tenantId, input.userId, input.name, input.scope, JSON.stringify(input.triggers ?? []), JSON.stringify(input.approvalGates ?? []), input.escalationRules ?? null, input.enabled === false ? 0 : 1, ts, ts);
    return this.getStandingOrder(id, input.tenantId, input.userId)!;
  }

  updateStandingOrder(id: string, tenantId: string, userId: string, patch: { name?: string; scope?: string; triggers?: unknown[]; approvalGates?: unknown[]; escalationRules?: string; enabled?: boolean }): Record<string, unknown> | null {
    const cur = this.getStandingOrder(id, tenantId, userId);
    if (!cur) return null;
    this.db
      .prepare(`UPDATE standing_orders SET name = ?, scope = ?, triggers_json = ?, approval_gates_json = ?, escalation_rules = ?, enabled = ?, updated_at = ? WHERE id = ? AND tenant_id = ? AND user_id = ?`)
      .run(
        patch.name ?? String(cur.name),
        patch.scope ?? String(cur.scope),
        JSON.stringify(patch.triggers ?? cur.triggers ?? []),
        JSON.stringify(patch.approvalGates ?? cur.approvalGates ?? []),
        patch.escalationRules ?? (cur.escalationRules === undefined ? null : String(cur.escalationRules)),
        patch.enabled === undefined ? (cur.enabled ? 1 : 0) : patch.enabled ? 1 : 0,
        this.nowIso,
        id,
        tenantId,
        userId,
      );
    return this.getStandingOrder(id, tenantId, userId);
  }

  deleteStandingOrder(id: string, tenantId: string, userId: string): boolean {
    return this.db.prepare(`DELETE FROM standing_orders WHERE id = ? AND tenant_id = ? AND user_id = ?`).run(id, tenantId, userId).changes > 0;
  }

  getMemory(id: string): MemoryItem | null {
    const row = this.db.prepare(`SELECT * FROM memory_items WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
    return row ? rowToMemory(row) : null;
  }

  listMemory(tenantId: string, userId: string, query?: string, kind?: MemoryKind): MemoryItem[] {
    const q = (query ?? "").trim();
    let rows: Array<Record<string, unknown>>;
    if (q) {
      const ftsQuery = this.ftsEnabled ? buildFtsQuery(q) : null;
      if (ftsQuery) {
        try {
          rows = (kind
            ? this.db
                .prepare(`SELECT m.* FROM memory_items m JOIN memory_fts f ON f.memory_id = m.id WHERE m.tenant_id = ? AND m.user_id = ? AND m.status != 'superseded' AND m.kind = ? AND memory_fts MATCH ? ORDER BY m.importance DESC, m.updated_at DESC LIMIT 50`)
                .all(tenantId, userId, kind, ftsQuery)
            : this.db
                .prepare(`SELECT m.* FROM memory_items m JOIN memory_fts f ON f.memory_id = m.id WHERE m.tenant_id = ? AND m.user_id = ? AND m.status != 'superseded' AND memory_fts MATCH ? ORDER BY m.importance DESC, m.updated_at DESC LIMIT 50`)
                .all(tenantId, userId, ftsQuery)) as Array<Record<string, unknown>>;
          if (rows.length > 0) return rows.map(rowToMemory);
        } catch {
          // fall through to LIKE
        }
      }
      const like = `%${q.replace(/[%_]/g, (m) => `\\${m}`)}%`;
      rows = (kind
        ? this.db
            .prepare(`SELECT * FROM memory_items WHERE tenant_id = ? AND user_id = ? AND status != 'superseded' AND kind = ? AND text LIKE ? ESCAPE '\\' ORDER BY importance DESC, updated_at DESC LIMIT 50`)
            .all(tenantId, userId, kind, like)
        : this.db
            .prepare(`SELECT * FROM memory_items WHERE tenant_id = ? AND user_id = ? AND status != 'superseded' AND text LIKE ? ESCAPE '\\' ORDER BY importance DESC, updated_at DESC LIMIT 50`)
            .all(tenantId, userId, like)) as Array<Record<string, unknown>>;
    } else {
      rows = (kind
        ? this.db
            .prepare(`SELECT * FROM memory_items WHERE tenant_id = ? AND user_id = ? AND status != 'superseded' AND kind = ? ORDER BY updated_at DESC LIMIT 100`)
            .all(tenantId, userId, kind)
        : this.db
            .prepare(`SELECT * FROM memory_items WHERE tenant_id = ? AND user_id = ? AND status != 'superseded' ORDER BY updated_at DESC LIMIT 100`)
            .all(tenantId, userId)) as Array<Record<string, unknown>>;
    }
    return rows.map(rowToMemory);
  }

  /**
   * R-25: one SQL query for all context words (OR over LIKE) instead of one query per word.
   * Returns the best matches by importance/recency; callers fall back to listMemory when empty.
   */
  searchMemoryByWords(input: { tenantId: string; userId: string; words: string[]; limit?: number; kind?: MemoryKind }): MemoryItem[] {
    const words = input.words.map((w) => w.trim()).filter((w) => w.length >= 2).slice(0, 8);
    if (words.length === 0) return [];
    const limit = Math.min(50, Math.max(1, Math.floor(input.limit ?? 10)));
    const ftsQuery = this.ftsEnabled ? words.map((word) => `"${word.replace(/"/g, '""')}"`).join(" OR ") : null;
    if (ftsQuery) {
      try {
        const ftsParams: unknown[] = [input.tenantId, input.userId];
        if (input.kind) ftsParams.push(input.kind);
        ftsParams.push(ftsQuery, limit);
        const ftsRows = this.db
          .prepare(
            `SELECT m.* FROM memory_items m JOIN memory_fts f ON f.memory_id = m.id
             WHERE m.tenant_id = ? AND m.user_id = ? AND m.status != 'superseded'${input.kind ? " AND m.kind = ?" : ""}
               AND memory_fts MATCH ? ORDER BY m.importance DESC, m.updated_at DESC LIMIT ?`,
          )
          .all(...ftsParams) as Array<Record<string, unknown>>;
        if (ftsRows.length > 0) return ftsRows.map(rowToMemory);
      } catch {
        // fall through to LIKE
      }
    }
    const params: unknown[] = [input.tenantId, input.userId];
    if (input.kind) params.push(input.kind);
    const clauses = words.map((word) => {
      params.push(`%${word.replace(/[%_\\]/g, (m) => `\\${m}`)}%`);
      return `text LIKE ? ESCAPE '\\'`;
    });
    params.push(limit);
    const rows = this.db
      .prepare(
        `SELECT * FROM memory_items
         WHERE tenant_id = ? AND user_id = ? AND status != 'superseded'${input.kind ? " AND kind = ?" : ""}
           AND (${clauses.join(" OR ")})
         ORDER BY importance DESC, updated_at DESC LIMIT ?`,
      )
      .all(...params) as Array<Record<string, unknown>>;
    return rows.map(rowToMemory);
  }

  /** R-25: how many messages exist after a given message (for cheap summarize gating). */
  countMessagesAfter(conversationId: string, afterMessageId?: string): number {
    if (!afterMessageId) {
      const row = this.db.prepare(`SELECT COUNT(*) AS c FROM messages WHERE conversation_id = ?`).get(conversationId) as { c?: number } | undefined;
      return Number(row?.c ?? 0);
    }
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS c FROM messages
         WHERE conversation_id = ? AND created_at > COALESCE((SELECT created_at FROM messages WHERE id = ? AND conversation_id = ?), '')`,
      )
      .get(conversationId, afterMessageId, conversationId) as { c?: number } | undefined;
    return Number(row?.c ?? 0);
  }

  updateMemory(id: string, tenantId: string, userId: string, patch: Partial<Pick<MemoryItem, "text" | "status" | "kind" | "importance" | "confidence" | "trust" | "trustReason" | "key" | "supersededBy">>): MemoryItem | null {
    const cur = this.getMemory(id);
    if (!cur || cur.tenantId !== tenantId || cur.userId !== userId) return null;
    if (patch.status === "active" && cur.status === "superseded") throw new Error("memory_superseded_conflict");
    const nextText = patch.text ?? cur.text;
    const nextStatus = patch.status ?? cur.status;
    const nextKind = patch.kind ?? cur.kind;
    const nextTrust = patch.trust ?? cur.trust;
    const nextTrustReason = patch.trustReason ?? cur.trustReason;
    const nextKey = patch.key === undefined ? cur.key : patch.key?.trim().toLowerCase().replace(/\s+/g, " ") || undefined;
    const nextSupersededBy = patch.supersededBy === undefined ? cur.supersededBy : patch.supersededBy;
    this.db
      .prepare(`UPDATE memory_items SET text = ?, status = ?, kind = ?, importance = ?, confidence = ?, trust = ?, trust_reason = ?, memory_key = ?, superseded_by = ?, updated_at = ? WHERE id = ?`)
      .run(
        nextText,
        nextStatus,
        nextKind,
        patch.importance ?? cur.importance,
        patch.confidence ?? cur.confidence,
        nextTrust,
        nextTrustReason ?? null,
        nextKey ?? null,
        nextSupersededBy ?? null,
        this.nowIso,
        id,
      );
    if (this.ftsEnabled) {
      try {
        this.db.prepare(`DELETE FROM memory_fts WHERE memory_id = ?`).run(id);
        this.db.prepare(`INSERT INTO memory_fts(memory_id, text) VALUES (?, ?)`).run(id, nextText);
      } catch {
        // ignore FTS sync failures
      }
    }
    const updated = this.getMemory(id)!;
    this.saveMemoryItemRevision(updated);
    this.invalidatePromptContextsForUser(userId, tenantId);
    return updated;
  }

  /** Drop replayable volatile prompt contexts after user-scoped data changes. */
  invalidatePromptContextsForUser(userId: string, tenantId?: string): number {
    if (tenantId) {
      return this.db
        .prepare(
          `DELETE FROM turn_prompt_contexts
           WHERE tenant_id = ? AND turn_id IN (SELECT id FROM turns WHERE user_id = ?)`,
        )
        .run(tenantId, userId).changes;
    }
    return this.db.prepare(`DELETE FROM turn_prompt_contexts WHERE turn_id IN (SELECT id FROM turns WHERE user_id = ?)`).run(userId).changes;
  }

  invalidatePromptContextsForSpace(spaceId: string): number {
    return this.db
      .prepare(
        `DELETE FROM turn_prompt_contexts
         WHERE conversation_id IN (SELECT id FROM conversations WHERE space_id = ?)`,
      )
      .run(spaceId).changes;
  }

  invalidatePromptContextsForRoom(roomId: string): number {
    return this.db
      .prepare(
        `DELETE FROM turn_prompt_contexts
         WHERE conversation_id = ? OR conversation_id IN (SELECT id FROM conversations WHERE room_key = ?)`,
      )
      .run(roomId, roomId).changes;
  }

  deleteMemory(id: string, tenantId: string, userId: string): boolean {
    const deleted = this.db.prepare(`DELETE FROM memory_items WHERE id = ? AND tenant_id = ? AND user_id = ?`).run(id, tenantId, userId).changes > 0;
    if (deleted) this.invalidatePromptContextsForUser(userId, tenantId);
    if (deleted && this.ftsEnabled) {
      try {
        this.db.prepare(`DELETE FROM memory_fts WHERE memory_id = ?`).run(id);
      } catch {
        // ignore FTS sync failures
      }
    }
    return deleted;
  }

  // ---------- knowledge documents ----------
  saveKnowledge(input: {
    tenantId: string;
    userId: string;
    name: string;
    description?: string;
    tags?: string[];
    content: string;
    source?: string;
  }): KnowledgeDocument {
    const existing = this.db
      .prepare(`SELECT * FROM knowledge_documents WHERE tenant_id = ? AND user_id = ? AND name = ?`)
      .get(input.tenantId, input.userId, input.name) as Record<string, unknown> | undefined;
    const ts = this.nowIso;
    const tags = JSON.stringify(input.tags ?? []);
    if (existing) {
      this.db
        .prepare(
          `UPDATE knowledge_documents SET description = ?, tags_json = ?, content = ?, source = ?, updated_at = ? WHERE id = ?`,
        )
        .run(input.description ?? null, tags, input.content, input.source ?? null, ts, String(existing.id));
      if (this.ftsEnabled) {
        try {
          this.db.prepare(`DELETE FROM knowledge_fts WHERE knowledge_id = ?`).run(String(existing.id));
          this.db.prepare(`INSERT INTO knowledge_fts(knowledge_id, name, description, tags, content) VALUES (?, ?, ?, ?, ?)`).run(String(existing.id), input.name, input.description ?? "", tags, input.content);
        } catch {
          // FTS is an optimization.
        }
      }
      return rowToKnowledge(
        this.db.prepare(`SELECT * FROM knowledge_documents WHERE id = ?`).get(String(existing.id)) as Record<string, unknown>,
      );
    }
    const id = shortId("kn");
    this.db
      .prepare(
        `INSERT INTO knowledge_documents (id, tenant_id, user_id, name, description, tags_json, content, source, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, input.tenantId, input.userId, input.name, input.description ?? null, tags, input.content, input.source ?? null, ts, ts);
    if (this.ftsEnabled) {
      try {
        this.db.prepare(`INSERT INTO knowledge_fts(knowledge_id, name, description, tags, content) VALUES (?, ?, ?, ?, ?)`).run(id, input.name, input.description ?? "", tags, input.content);
      } catch {
        // FTS is an optimization.
      }
    }
    return rowToKnowledge(
      this.db.prepare(`SELECT * FROM knowledge_documents WHERE id = ?`).get(id) as Record<string, unknown>,
    );
  }

  getKnowledge(id: string, tenantId: string, userId: string): KnowledgeDocument | null {
    const row = this.db
      .prepare(`SELECT * FROM knowledge_documents WHERE id = ? AND tenant_id = ? AND user_id = ?`)
      .get(id, tenantId, userId) as Record<string, unknown> | undefined;
    return row ? rowToKnowledge(row) : null;
  }

  listKnowledge(tenantId: string, userId: string): KnowledgeDocument[] {
    const rows = this.db
      .prepare(`SELECT * FROM knowledge_documents WHERE tenant_id = ? AND user_id = ? ORDER BY updated_at DESC`)
      .all(tenantId, userId) as Array<Record<string, unknown>>;
    return rows.map(rowToKnowledge);
  }

  searchKnowledge(tenantId: string, userId: string, query: string, limit = 20): KnowledgeDocument[] {
    const q = query.trim();
    if (!q) return this.listKnowledge(tenantId, userId).slice(0, Math.max(1, Math.min(50, limit)));
    const ftsQuery = this.ftsEnabled ? buildFtsQuery(q) : null;
    if (ftsQuery) {
      try {
        const ftsRows = this.db
          .prepare(
            `SELECT k.* FROM knowledge_documents k JOIN knowledge_fts f ON f.knowledge_id = k.id
             WHERE k.tenant_id = ? AND k.user_id = ? AND knowledge_fts MATCH ?
             ORDER BY k.updated_at DESC LIMIT ?`,
          )
          .all(tenantId, userId, ftsQuery, Math.max(1, Math.min(50, limit))) as Array<Record<string, unknown>>;
        if (ftsRows.length > 0) return ftsRows.map(rowToKnowledge);
      } catch {
        // fall through to LIKE
      }
    }
    const escaped = q.replace(/[%_\\]/g, (m) => `\\${m}`);
    const like = `%${escaped}%`;
    const rows = this.db
      .prepare(
        `SELECT * FROM knowledge_documents
         WHERE tenant_id = ? AND user_id = ? AND (name LIKE ? ESCAPE '\\' OR description LIKE ? ESCAPE '\\' OR tags_json LIKE ? ESCAPE '\\' OR content LIKE ? ESCAPE '\\')
         ORDER BY updated_at DESC LIMIT ?`,
      )
      .all(tenantId, userId, like, like, like, like, Math.max(1, Math.min(50, limit))) as Array<Record<string, unknown>>;
    return rows.map(rowToKnowledge);
  }

  deleteKnowledge(id: string, tenantId: string, userId: string): boolean {
    const deleted =
      this.db
        .prepare(`DELETE FROM knowledge_documents WHERE id = ? AND tenant_id = ? AND user_id = ?`)
        .run(id, tenantId, userId).changes > 0;
    if (deleted && this.ftsEnabled) {
      try {
        this.db.prepare(`DELETE FROM knowledge_fts WHERE knowledge_id = ?`).run(id);
      } catch {
        // ignore FTS sync failures
      }
    }
    return deleted;
  }

  // ---------- connectors / oauth ----------
  createOAuthState(input: {
    state: string;
    tenantId: string;
    userId: string;
    provider: string;
    scopes: string[];
    expiresAt: string;
  }): OAuthStateRecord {
    const ts = this.nowIso;
    this.db
      .prepare(
        `INSERT INTO oauth_states (state, tenant_id, user_id, provider, scopes_json, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(input.state, input.tenantId, input.userId, input.provider, JSON.stringify(input.scopes), input.expiresAt, ts);
    return {
      state: input.state,
      tenantId: input.tenantId,
      userId: input.userId,
      provider: input.provider,
      scopes: input.scopes,
      expiresAt: input.expiresAt,
      createdAt: ts,
    };
  }

  consumeOAuthState(state: string): OAuthStateRecord | null {
    const row = this.db.prepare(`SELECT * FROM oauth_states WHERE state = ?`).get(state) as Record<string, unknown> | undefined;
    if (!row) return null;
    this.db.prepare(`DELETE FROM oauth_states WHERE state = ?`).run(state);
    const record: OAuthStateRecord = {
      state: String(row.state),
      tenantId: String(row.tenant_id),
      userId: String(row.user_id),
      provider: String(row.provider),
      scopes: parseJson(row.scopes_json as string, []),
      expiresAt: String(row.expires_at),
      createdAt: String(row.created_at),
    };
    return record.expiresAt > this.nowIso ? record : null;
  }

  upsertConnector(input: {
    id?: string;
    tenantId: string;
    userId: string;
    provider: string;
    status?: ConnectorRecord["status"];
    scopes: string[];
    accessTokenEncrypted?: string;
    refreshTokenEncrypted?: string;
    tokenExpiresAt?: string;
    accountLabel?: string;
  }): ConnectorRecord {
    const existing = this.getConnector(input.tenantId, input.userId, input.provider);
    const id = existing?.id ?? input.id ?? shortId("cn");
    const ts = this.nowIso;
    this.db
      .prepare(
        `INSERT INTO connectors (id, tenant_id, user_id, provider, status, scopes_json, access_token_encrypted, refresh_token_encrypted, token_expires_at, account_label, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, provider) DO UPDATE SET
           status = excluded.status,
           scopes_json = excluded.scopes_json,
           access_token_encrypted = excluded.access_token_encrypted,
           refresh_token_encrypted = excluded.refresh_token_encrypted,
           token_expires_at = excluded.token_expires_at,
           account_label = excluded.account_label,
           updated_at = excluded.updated_at`,
      )
      .run(
        id,
        input.tenantId,
        input.userId,
        input.provider,
        input.status ?? "connected",
        JSON.stringify(input.scopes),
        input.accessTokenEncrypted ?? null,
        input.refreshTokenEncrypted ?? null,
        input.tokenExpiresAt ?? null,
        input.accountLabel ?? null,
        existing?.createdAt ?? ts,
        ts,
      );
    return this.getConnector(input.tenantId, input.userId, input.provider)!;
  }

  getConnector(tenantId: string, userId: string, provider: string): ConnectorRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM connectors WHERE tenant_id = ? AND user_id = ? AND provider = ?`)
      .get(tenantId, userId, provider) as Record<string, unknown> | undefined;
    return row ? rowToConnector(row) : null;
  }

  listConnectors(tenantId: string, userId: string): ConnectorRecord[] {
    const rows = this.db
      .prepare(`SELECT * FROM connectors WHERE tenant_id = ? AND user_id = ? ORDER BY provider`)
      .all(tenantId, userId) as Array<Record<string, unknown>>;
    return rows.map(rowToConnector);
  }

  listAllConnectors(): ConnectorRecord[] {
    const rows = this.db.prepare(`SELECT * FROM connectors ORDER BY created_at ASC`).all() as Array<Record<string, unknown>>;
    return rows.map(rowToConnector);
  }

  deleteConnector(tenantId: string, userId: string, provider: string): boolean {
    return this.db
      .prepare(`DELETE FROM connectors WHERE tenant_id = ? AND user_id = ? AND provider = ?`)
      .run(tenantId, userId, provider).changes > 0;
  }

  // ---------- capabilities overrides ----------
 listCapabilityOverrides(userId: string): UserCapabilityOverride[] {
  const rows = this.db.prepare(`SELECT * FROM user_capabilities WHERE user_id = ? ORDER BY capability`).all(userId) as Array<Record<string, unknown>>;
  return rows.map((row) => ({
   userId: String(row.user_id),
   capability: String(row.capability),
   effect: row.effect === "allow" ? "allow" : "deny",
   createdAt: String(row.created_at),
  }));
 }

 replaceCapabilityOverrides(userId: string, overrides: Array<{ capability: string; effect: "allow" | "deny" }>): void {
  const tx = this.db.transaction(() => {
   this.db.prepare(`DELETE FROM user_capabilities WHERE user_id = ?`).run(userId);
   const stmt = this.db.prepare(`INSERT INTO user_capabilities (user_id, capability, effect, created_at) VALUES (?, ?, ?, ?)`);
   for (const override of overrides) stmt.run(userId, override.capability, override.effect, this.nowIso);
  });
  tx();
 }

 /**
  * Точечно меняет один персональный оверрайд capability, не трогая остальные.
  * effect === null — удаляет оверрайд (capability возвращается к ролевому дефолту).
  */
 setCapabilityOverride(userId: string, capability: string, effect: "allow" | "deny" | null): void {
  const tx = this.db.transaction(() => {
   if (effect === null) {
    this.db.prepare(`DELETE FROM user_capabilities WHERE user_id = ? AND capability = ?`).run(userId, capability);
    return;
   }
   this.db.prepare(`DELETE FROM user_capabilities WHERE user_id = ? AND capability = ?`).run(userId, capability);
   this.db.prepare(`INSERT INTO user_capabilities (user_id, capability, effect, created_at) VALUES (?, ?, ?, ?)`).run(userId, capability, effect, this.nowIso);
  });
  tx();
 }

 /** R-32: effective capabilities = role capabilities + per-user allow/deny overrides. */
 effectiveCapabilities(user: User): string[] {
   if (user.role === "owner") return ["*"];
   const base = new Set<string>(ROLE_CAPABILITIES[user.role] ?? []);
   for (const override of this.listCapabilityOverrides(user.id)) {
     if (override.effect === "allow") base.add(override.capability);
     else base.delete(override.capability);
   }
   return [...base].sort();
 }

 hasUserCapability(user: User, capability: string): boolean {
  const override = this.db.prepare(`SELECT effect FROM user_capabilities WHERE user_id = ? AND capability = ?`).get(user.id, capability) as { effect?: string } | undefined;
  if (override?.effect === "deny") return false;
  if (override?.effect === "allow") return true;
  return hasCapability(user.role, capability);
 }

 // ---------- assignments ----------
 createAssignment(input: {
  tenantId: string;
  createdBy: string;
  assigneeUserId: string;
  title: string;
  instructions: string;
  allowedTools?: string[];
  scope?: Record<string, unknown>;
  dueAt?: string;
 }): AssignmentRecord {
  const id = shortId("asg");
  const ts = this.nowIso;
  this.db.prepare(
   `INSERT INTO assignments (id, tenant_id, created_by, assignee_user_id, title, instructions, status, allowed_tools_json, scope_json, due_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?)`,
  ).run(id, input.tenantId, input.createdBy, input.assigneeUserId, input.title, input.instructions, JSON.stringify(input.allowedTools ?? []), JSON.stringify(input.scope ?? {}), input.dueAt ?? null, ts, ts);
  return this.getAssignment(id)!;
 }

 getAssignment(id: string): AssignmentRecord | null {
  const row = this.db.prepare(`SELECT * FROM assignments WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
  return row ? rowToAssignment(row) : null;
 }

 listAssignments(tenantId: string, assigneeUserId?: string): AssignmentRecord[] {
  const rows = (assigneeUserId
   ? this.db.prepare(`SELECT * FROM assignments WHERE tenant_id = ? AND assignee_user_id = ? ORDER BY created_at DESC`).all(tenantId, assigneeUserId)
   : this.db.prepare(`SELECT * FROM assignments WHERE tenant_id = ? ORDER BY created_at DESC`).all(tenantId)) as Array<Record<string, unknown>>;
  return rows.map(rowToAssignment);
 }

 listAssignmentsForUser(tenantId: string, userId: string, status?: AssignmentRecord["status"]): AssignmentRecord[] {
  const rows = (status
   ? this.db.prepare(`SELECT * FROM assignments WHERE tenant_id = ? AND assignee_user_id = ? AND status = ? ORDER BY created_at DESC`).all(tenantId, userId, status)
   : this.db.prepare(`SELECT * FROM assignments WHERE tenant_id = ? AND assignee_user_id = ? ORDER BY created_at DESC`).all(tenantId, userId)) as Array<Record<string, unknown>>;
  return rows.map(rowToAssignment);
 }

 updateAssignment(id: string, tenantId: string, patch: Partial<Pick<AssignmentRecord, "title" | "instructions" | "status" | "allowedTools" | "scope" | "dueAt" | "assigneeUserId">>): AssignmentRecord | null {
  const cur = this.getAssignment(id);
  if (!cur || cur.tenantId !== tenantId) return null;
  const ts = this.nowIso;
  this.db.prepare(
   `UPDATE assignments SET title = ?, instructions = ?, status = ?, allowed_tools_json = ?, scope_json = ?, due_at = ?, assignee_user_id = ?, updated_at = ? WHERE id = ?`,
  ).run(
   patch.title ?? cur.title,
   patch.instructions ?? cur.instructions,
   patch.status ?? cur.status,
   JSON.stringify(patch.allowedTools ?? cur.allowedTools),
   JSON.stringify(patch.scope ?? cur.scope),
   patch.dueAt ?? cur.dueAt ?? null,
   patch.assigneeUserId ?? cur.assigneeUserId,
   ts,
   id,
  );
  return this.getAssignment(id);
 }

 appendAssignmentEvent(assignmentId: string, actorUserId: string, type: string, payload: Record<string, unknown> = {}): AssignmentEventRecord {
  const ts = this.nowIso;
  const result = this.db.prepare(`INSERT INTO assignment_events (assignment_id, actor_user_id, type, payload_json, created_at) VALUES (?, ?, ?, ?, ?)`).run(assignmentId, actorUserId, type, JSON.stringify(payload), ts);
  return { id: Number(result.lastInsertRowid), assignmentId, actorUserId, type, payload, createdAt: ts };
 }

 listAssignmentEvents(assignmentId: string, limit = 100): AssignmentEventRecord[] {
  const rows = this.db.prepare(`SELECT * FROM assignment_events WHERE assignment_id = ? ORDER BY id DESC LIMIT ?`).all(assignmentId, limit) as Array<Record<string, unknown>>;
  return rows.map(rowToAssignmentEvent).reverse();
 }

 // ---------- attachments ----------
  createAttachment(input: Omit<AttachmentRecord, "id" | "createdAt"> & { id?: string }): AttachmentRecord {
 const id = input.id ?? shortId("att");
 this.db
 .prepare(
     `INSERT INTO attachments (id, tenant_id, user_id, name, mime, kind, size_bytes, width, height, page_count, path, text_content, conversation_id, message_id, status, created_at, expires_at, note_type, duration_ms, waveform_json, processing_status, processing_error, transcript_status, transcript, original_mime)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
  .run(
    id,
    input.tenantId,
    input.userId,
    input.name,
    input.mime,
    input.kind,
    input.sizeBytes,
    input.width ?? null,
    input.height ?? null,
    input.pageCount ?? null,
    input.path,
 input.textContent ?? null,
 input.conversationId ?? null,
 input.messageId ?? null,
 input.status ?? "pending",
 this.nowIso,
 input.expiresAt ?? null,
 input.noteType ?? null,
 input.durationMs ?? null,
 input.waveform ? JSON.stringify(input.waveform) : null,
 input.processingStatus ?? "ready",
 input.processingError ?? null,
 input.transcriptStatus ?? "none",
 input.transcript ?? null,
 input.originalMime ?? null,
 );
 return this.getAttachment(id)!;
 }

  updateAttachment(id: string, patch: {
    path?: string;
    mime?: string;
    sizeBytes?: number;
    width?: number | null;
    height?: number | null;
    durationMs?: number | null;
    waveform?: number[] | null;
    processingStatus?: MediaProcessingStatus;
    processingError?: string | null;
    transcriptStatus?: TranscriptStatus;
    transcript?: string | null;
  }): AttachmentRecord | null {
    const sets: string[] = [];
    const values: unknown[] = [];
    const push = (column: string, value: unknown): void => {
      sets.push(`${column} = ?`);
      values.push(value);
    };
    if (patch.path !== undefined) push("path", patch.path);
    if (patch.mime !== undefined) push("mime", patch.mime);
    if (patch.sizeBytes !== undefined) push("size_bytes", patch.sizeBytes);
    if (patch.width !== undefined) push("width", patch.width);
    if (patch.height !== undefined) push("height", patch.height);
    if (patch.durationMs !== undefined) push("duration_ms", patch.durationMs);
    if (patch.waveform !== undefined) push("waveform_json", patch.waveform ? JSON.stringify(patch.waveform) : null);
    if (patch.processingStatus !== undefined) push("processing_status", patch.processingStatus);
    if (patch.processingError !== undefined) push("processing_error", patch.processingError);
    if (patch.transcriptStatus !== undefined) push("transcript_status", patch.transcriptStatus);
    if (patch.transcript !== undefined) push("transcript", patch.transcript);
    if (sets.length === 0) return this.getAttachment(id);
    this.db.prepare(`UPDATE attachments SET ${sets.join(", ")} WHERE id = ?`).run(...values, id);
    const updated = this.getAttachment(id);
    if (updated?.messageId) this.syncMessageAttachments(updated.messageId);
    return updated;
  }

  syncMessageAttachments(messageId: string): void {
    const row = this.db.prepare(`SELECT attachments_json FROM messages WHERE id = ?`).get(messageId) as { attachments_json?: string } | undefined;
    if (!row?.attachments_json) return;
    const current = parseJson<Array<Record<string, unknown>>>(row.attachments_json, []);
    if (!Array.isArray(current)) return;
    const updated = current.map((item) => {
      const attachmentId = typeof item.id === "string" ? item.id : "";
      const record = attachmentId ? this.getAttachment(attachmentId) : null;
      if (!record) return item;
      const next: Record<string, unknown> = {
        ...item,
        kind: record.kind,
        mime: record.mime,
        name: record.name,
        sizeBytes: record.sizeBytes,
      };
      if (record.width) next.width = record.width;
      if (record.height) next.height = record.height;
      if (record.pageCount) next.pageCount = record.pageCount;
      if (record.noteType) {
        next.noteType = record.noteType;
        next.processingStatus = record.processingStatus ?? "ready";
        if (record.durationMs) next.durationMs = record.durationMs;
        if (record.waveform) next.waveform = record.waveform;
        if (record.transcriptStatus) next.transcriptStatus = record.transcriptStatus;
        if (record.transcript) {
          next.transcript = record.transcript;
          next.hasTranscript = true;
        }
        if (record.noteType === "video_note") next.thumbnailUrl = `/api/app/attachments/${encodeURIComponent(record.id)}?variant=thumb`;
      }
      return next;
    });
    this.db.prepare(`UPDATE messages SET attachments_json = ? WHERE id = ?`).run(JSON.stringify(updated), messageId);
  }

  listPendingMediaNotes(limit = 50): AttachmentRecord[] {
    const rows = this.db
      .prepare(`SELECT * FROM attachments WHERE note_type IS NOT NULL AND processing_status IN ('pending', 'processing') AND status != 'deleted' ORDER BY created_at ASC LIMIT ?`)
      .all(limit) as Array<Record<string, unknown>>;
    return rows.map(rowToAttachment);
  }

  getAttachment(id: string): AttachmentRecord | null {
    const row = this.db.prepare(`SELECT * FROM attachments WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
    return row ? rowToAttachment(row) : null;
  }

  sumAttachmentBytesForUser(tenantId: string, userId: string): number {
    const row = this.db
      .prepare(`SELECT COALESCE(SUM(size_bytes), 0) AS total FROM attachments WHERE tenant_id = ? AND user_id = ? AND status != 'deleted'`)
      .get(tenantId, userId) as { total?: number } | undefined;
    return Number(row?.total ?? 0);
  }

 deleteAttachment(id: string, tenantId: string, userId: string): boolean {
 return this.db.prepare(`DELETE FROM attachments WHERE id = ? AND tenant_id = ? AND user_id = ?`).run(id, tenantId, userId).changes > 0;
 }

 // ---------- voice assets ----------
  createVoiceAsset(input: Omit<VoiceAsset, "id" | "createdAt"> & { id?: string }): VoiceAsset {
    const id = input.id ?? shortId("va");
    this.db
      .prepare(
        `INSERT INTO voice_assets (id, tenant_id, user_id, conversation_id, turn_id, kind, mime, path, duration_ms, size_bytes, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.tenantId,
        input.userId,
        input.conversationId ?? null,
        input.turnId ?? null,
        input.kind,
        input.mime,
        input.path,
        input.durationMs ?? null,
        input.sizeBytes ?? null,
        input.expiresAt ?? null,
        this.nowIso,
      );
    return this.getVoiceAsset(id)!;
  }

  getVoiceAsset(id: string): VoiceAsset | null {
    const row = this.db.prepare(`SELECT * FROM voice_assets WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      id: String(row.id),
      tenantId: String(row.tenant_id),
      userId: String(row.user_id),
      ...(row.conversation_id ? { conversationId: String(row.conversation_id) } : {}),
      ...(row.turn_id ? { turnId: String(row.turn_id) } : {}),
      kind: row.kind as VoiceAsset["kind"],
      mime: String(row.mime),
      path: String(row.path),
      ...(row.duration_ms !== null && row.duration_ms !== undefined ? { durationMs: Number(row.duration_ms) } : {}),
      ...(row.size_bytes !== null && row.size_bytes !== undefined ? { sizeBytes: Number(row.size_bytes) } : {}),
      ...(row.expires_at ? { expiresAt: String(row.expires_at) } : {}),
      createdAt: String(row.created_at),
    };
  }

  deleteVoiceAsset(id: string): boolean {
    return this.db.prepare(`DELETE FROM voice_assets WHERE id = ?`).run(id).changes > 0;
  }

  listVoiceAssetPaths(): string[] {
    const rows = this.db.prepare(`SELECT path FROM voice_assets WHERE path IS NOT NULL AND path != ''`).all() as Array<{ path?: string }>;
    return rows.map((row) => String(row.path ?? "")).filter(Boolean);
  }

  // ---------- provider cooldown (R-27) ----------
  setProviderCooldown(providerConfigId: string, untilIso: string, reason?: string): void {
    this.db
      .prepare(
        `INSERT INTO provider_cooldowns (provider_config_id, until, reason, created_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(provider_config_id) DO UPDATE SET until = excluded.until, reason = excluded.reason, created_at = excluded.created_at`,
      )
      .run(providerConfigId, untilIso, reason ?? null, this.nowIso);
  }

  recordProviderRpmHit(providerConfigId: string, hitAtIso: string): void {
    this.db
      .prepare(`INSERT INTO provider_rpm_hits (provider_config_id, hit_at) VALUES (?, ?)`)
      .run(providerConfigId, hitAtIso);
  }

  countProviderRpmHits(providerConfigId: string, sinceIso: string): number {
    const row = this.db
      .prepare(`SELECT COUNT(*) AS c FROM provider_rpm_hits WHERE provider_config_id = ? AND hit_at >= ?`)
      .get(providerConfigId, sinceIso) as { c?: number } | undefined;
    return Number(row?.c ?? 0);
  }

  /**
   * V4-15: атомарно проверить окно RPM и занять слот в одной IMMEDIATE-транзакции.
   * Возвращает rowid слота, чтобы освобождать именно свой слот при сбое вызова.
   */
  acquireProviderRpmSlot(providerConfigId: string, rpm: number, now: Date = this.now()): { ok: true; slotId: number } | { ok: false } {
    const limit = Math.max(1, Math.floor(rpm));
    const nowMs = now.getTime();
    const nowIso = now.toISOString();
    const sinceIso = new Date(nowMs - 60_000).toISOString();
    const acquire = this.db.transaction(() => {
      const row = this.db
        .prepare(`SELECT COUNT(*) AS c FROM provider_rpm_hits WHERE provider_config_id = ? AND hit_at >= ?`)
        .get(providerConfigId, sinceIso) as { c?: number } | undefined;
      if (Number(row?.c ?? 0) >= limit) return { ok: false as const };
      const info = this.db
        .prepare(`INSERT INTO provider_rpm_hits (provider_config_id, hit_at) VALUES (?, ?)`)
        .run(providerConfigId, nowIso);
      return { ok: true as const, slotId: Number(info.lastInsertRowid) };
    });
    return acquire.immediate();
  }

  /** V4-15: освободить только конкретный слот (rowid), занятый этим вызовом. */
  releaseProviderRpmHit(slotId: number): boolean {
    return this.db.prepare(`DELETE FROM provider_rpm_hits WHERE rowid = ?`).run(slotId).changes > 0;
  }

  getProviderCooldown(providerConfigId: string): { until: string; reason?: string } | null {
    const row = this.db
      .prepare(`SELECT until, reason FROM provider_cooldowns WHERE provider_config_id = ?`)
      .get(providerConfigId) as { until?: string; reason?: string } | undefined;
    if (!row?.until) return null;
    if (Date.parse(String(row.until)) <= this.now().getTime()) return null;
    return { until: String(row.until), ...(row.reason ? { reason: String(row.reason) } : {}) };
  }

  clearProviderCooldown(providerConfigId: string): void {
    this.db.prepare(`DELETE FROM provider_cooldowns WHERE provider_config_id = ?`).run(providerConfigId);
  }

  /** R-34: queue depth and lag for /ready and /metrics. */
  queueStats(): { queuedTurns: number; runningTurns: number; waitingApprovals: number; queuedJobs: number; oldestQueuedTurnAt?: string } {
    const count = (sql: string, ...params: unknown[]): number => {
      const row = this.db.prepare(sql).get(...params) as { c?: number } | undefined;
      return Number(row?.c ?? 0);
    };
    const oldest = this.db
      .prepare(`SELECT MIN(created_at) AS oldest FROM turns WHERE status = 'queued'`)
      .get() as { oldest?: string | null } | undefined;
    return {
      queuedTurns: count(`SELECT COUNT(*) AS c FROM turns WHERE status = 'queued'`),
      runningTurns: count(`SELECT COUNT(*) AS c FROM turns WHERE status = 'running'`),
      waitingApprovals: count(`SELECT COUNT(*) AS c FROM turns WHERE status = 'waiting_approval'`),
      queuedJobs: count(`SELECT COUNT(*) AS c FROM background_jobs WHERE status = 'queued'`),
      ...(oldest?.oldest ? { oldestQueuedTurnAt: String(oldest.oldest) } : {}),
    };
  }

  /** Operational counters for readiness/metrics: current DB state, not process-local history. */
  operationalStats(): {
    turnsCompleted: number;
    turnsFailed: number;
    turnsCancelled: number;
    stalledTurns: number;
    notificationsPending: number;
    notificationsSending: number;
    notificationsDelivered: number;
    notificationsPartial: number;
    notificationsFailed: number;
    notificationAttempts: number;
    notificationsRetrying: number;
  } {
    const turnRows = this.db
      .prepare(`SELECT status, COUNT(*) AS c FROM turns GROUP BY status`)
      .all() as Array<{ status: string; c: number }>;
    const turns = Object.fromEntries(turnRows.map((row) => [String(row.status), Number(row.c)]));
    const notificationRows = this.db
      .prepare(`SELECT status, COUNT(*) AS c FROM notifications GROUP BY status`)
      .all() as Array<{ status: string; c: number }>;
    const notifications = Object.fromEntries(notificationRows.map((row) => [String(row.status), Number(row.c)]));
    const stalled = this.db
      .prepare(`SELECT COUNT(*) AS c FROM turns WHERE status = 'running' AND lease_until IS NOT NULL AND lease_until <= ?`)
      .get(this.nowIso) as { c?: number } | undefined;
    const notificationAttempts = this.db
      .prepare(`SELECT COALESCE(SUM(attempts), 0) AS c FROM notifications`)
      .get() as { c?: number } | undefined;
    const notificationsRetrying = this.db
      .prepare(`SELECT COUNT(*) AS c FROM notifications WHERE status = 'pending' AND attempts > 0`)
      .get() as { c?: number } | undefined;
    return {
      turnsCompleted: turns.completed ?? 0,
      turnsFailed: turns.failed ?? 0,
      turnsCancelled: turns.cancelled ?? 0,
      stalledTurns: Number(stalled?.c ?? 0),
      notificationsPending: notifications.pending ?? 0,
      notificationsSending: notifications.sending ?? 0,
      notificationsDelivered: notifications.delivered ?? 0,
      notificationsPartial: notifications.partial ?? 0,
      notificationsFailed: notifications.failed ?? 0,
      notificationAttempts: Number(notificationAttempts?.c ?? 0),
      notificationsRetrying: Number(notificationsRetrying?.c ?? 0),
    };
  }

  // ---------- TTS accounting (R-23) ----------
  recordTtsChars(tenantId: string, userId: string, chars: number): void {
    if (!Number.isFinite(chars) || chars <= 0) return;
    this.db.prepare(`INSERT INTO tts_usage (tenant_id, user_id, chars, created_at) VALUES (?, ?, ?, ?)`).run(tenantId, userId, Math.floor(chars), this.nowIso);
  }

  ttsCharsToday(tenantId: string, userId: string): number {
    const tz = this.getUser(userId)?.timezone || undefined;
    const dayStart = startOfDayInTimeZone(this.now(), tz);
    const row = this.db
      .prepare(`SELECT COALESCE(SUM(chars), 0) AS total FROM tts_usage WHERE tenant_id = ? AND user_id = ? AND created_at >= ?`)
      .get(tenantId, userId, dayStart.toISOString()) as { total?: number } | undefined;
    return Number(row?.total ?? 0);
  }

  voiceBytesSince(tenantId: string, userId: string, sinceIso: string): number {
    const row = this.db
      .prepare(`SELECT COALESCE(SUM(size_bytes), 0) AS total FROM voice_assets WHERE tenant_id = ? AND user_id = ? AND created_at >= ?`)
      .get(tenantId, userId, sinceIso) as { total?: number } | undefined;
    return Number(row?.total ?? 0);
  }

  // ---------- permission mode / approvals ----------
  getPermissionMode(userId: string): "readonly" | "strict" | "default" | "auto_safe" {
    const row = this.db.prepare(`SELECT permission_mode FROM user_settings WHERE user_id = ?`).get(userId) as { permission_mode?: string } | undefined;
    const mode = row?.permission_mode;
    return mode === "readonly" || mode === "strict" || mode === "auto_safe" ? mode : "default";
  }

  setPermissionMode(userId: string, mode: "readonly" | "strict" | "default" | "auto_safe"): void {
    this.db
      .prepare(`INSERT INTO user_settings (user_id, permission_mode, updated_at) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET permission_mode = excluded.permission_mode, updated_at = excluded.updated_at`)
      .run(userId, mode, this.nowIso);
  }

  getHttpSkillEnabled(userId: string): boolean {
    const row = this.db.prepare(`SELECT http_skill_enabled FROM user_settings WHERE user_id = ?`).get(userId) as { http_skill_enabled?: number | null } | undefined;
    return row?.http_skill_enabled === undefined || row.http_skill_enabled === null ? true : Number(row.http_skill_enabled) !== 0;
  }

  setHttpSkillEnabled(userId: string, enabled: boolean): void {
    this.db
      .prepare(
        `INSERT INTO user_settings (user_id, http_skill_enabled, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET http_skill_enabled = excluded.http_skill_enabled, updated_at = excluded.updated_at`,
      )
      .run(userId, enabled ? 1 : 0, this.nowIso);
  }

  getUserRerankSettings(userId: string): { endpoint?: string; model?: string } {
    const row = this.db.prepare(`SELECT rerank_endpoint, rerank_model FROM user_settings WHERE user_id = ?`).get(userId) as { rerank_endpoint?: string | null; rerank_model?: string | null } | undefined;
    return {
      ...(row?.rerank_endpoint ? { endpoint: String(row.rerank_endpoint) } : {}),
      ...(row?.rerank_model ? { model: String(row.rerank_model) } : {}),
    };
  }

  setUserRerankSettings(userId: string, input: { endpoint?: string | null; model?: string | null }): { endpoint?: string; model?: string } {
    const cur = this.getUserRerankSettings(userId);
    const endpoint = input.endpoint === null ? undefined : input.endpoint ?? cur.endpoint;
    const model = input.model === null ? undefined : input.model ?? cur.model;
    this.db
      .prepare(`INSERT INTO user_settings (user_id, rerank_endpoint, rerank_model, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET rerank_endpoint = excluded.rerank_endpoint, rerank_model = excluded.rerank_model, updated_at = excluded.updated_at`)
      .run(userId, endpoint ?? null, model ?? null, this.nowIso);
    return { ...(endpoint ? { endpoint } : {}), ...(model ? { model } : {}) };
  }

  listSpaceSkillSettings(spaceId: string): Record<string, boolean> {
    const rows = this.db
      .prepare(`SELECT skill_name, enabled FROM space_skill_settings WHERE space_id = ?`)
      .all(spaceId) as Array<{ skill_name: string; enabled: number }>;
    const out: Record<string, boolean> = {};
    for (const row of rows) out[row.skill_name] = Number(row.enabled) !== 0;
    return out;
  }

  setSpaceSkillEnabled(spaceId: string, skillName: string, enabled: boolean, updatedBy?: string): void {
    this.db
      .prepare(
        `INSERT INTO space_skill_settings (space_id, skill_name, enabled, updated_by, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(space_id, skill_name) DO UPDATE SET
           enabled = excluded.enabled,
           updated_by = excluded.updated_by,
           updated_at = excluded.updated_at`,
      )
      .run(spaceId, skillName, enabled ? 1 : 0, updatedBy ?? null, this.nowIso);
    this.invalidatePromptContextsForSpace(spaceId);
  }

  listRoomSkillSettings(roomId: string): Record<string, boolean> {
    const rows = this.db
      .prepare(`SELECT skill_name, enabled FROM room_skill_settings WHERE room_id = ?`)
      .all(roomId) as Array<{ skill_name: string; enabled: number }>;
    const out: Record<string, boolean> = {};
    for (const row of rows) out[row.skill_name] = Number(row.enabled) !== 0;
    return out;
  }

  setSpaceSkillsEnabled(spaceId: string, skills: ReadonlyArray<{ name: string; enabled: boolean }>, updatedBy?: string): void {
    this.runInTransaction(() => {
      for (const skill of skills) this.setSpaceSkillEnabled(spaceId, skill.name, skill.enabled, updatedBy);
    });
  }

  setRoomSkillEnabled(roomId: string, skillName: string, enabled: boolean, updatedBy?: string): void {
    this.db
      .prepare(
        `INSERT INTO room_skill_settings (room_id, skill_name, enabled, updated_by, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(room_id, skill_name) DO UPDATE SET
           enabled = excluded.enabled,
           updated_by = excluded.updated_by,
           updated_at = excluded.updated_at`,
      )
      .run(roomId, skillName, enabled ? 1 : 0, updatedBy ?? null, this.nowIso);
    this.invalidatePromptContextsForRoom(roomId);
  }

  listSkillSettings(userId: string): Record<string, boolean> {
    const rows = this.db.prepare(`SELECT skill_name, enabled FROM user_skill_settings WHERE user_id = ?`).all(userId) as Array<{ skill_name: string; enabled: number }>;
    const out: Record<string, boolean> = {};
    for (const row of rows) out[row.skill_name] = Number(row.enabled) !== 0;
    if (Object.keys(out).length === 0 || !("http-client" in out)) out["http-client"] = this.getHttpSkillEnabled(userId);
    return out;
  }

  setSkillEnabled(userId: string, skillName: string, enabled: boolean): void {
    this.db
      .prepare(
        `INSERT INTO user_skill_settings (user_id, skill_name, enabled, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(user_id, skill_name) DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at`,
      )
      .run(userId, skillName, enabled ? 1 : 0, this.nowIso);
    this.invalidatePromptContextsForUser(userId);
    if (skillName === "http-client") this.setHttpSkillEnabled(userId, enabled);
  }

  // ---------- user-scoped API secrets (encrypted at rest) ----------
  private appSecretMetadata(row: Record<string, unknown>): AppSecretMetadata {
    const usageMode: SecretUsageMode = row.usage_mode === "single_use" ? "single_use" : "reusable";
    return {
      id: String(row.id),
      tenantId: String(row.tenant_id),
      userId: String(row.user_id),
      name: String(row.name),
      ...(row.host ? { host: String(row.host) } : {}),
      ...(row.hint ? { hint: String(row.hint) } : {}),
      usageMode,
      ...(row.used_at ? { usedAt: String(row.used_at) } : {}),
      ...(row.revoked_at ? { revokedAt: String(row.revoked_at) } : {}),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  upsertAppSecret(input: {
    tenantId: string;
    userId: string;
    name: string;
    ciphertext: string;
    host?: string;
    hint?: string;
    usageMode?: SecretUsageMode;
  }): AppSecretMetadata {
    const ts = this.nowIso;
    const usageMode: SecretUsageMode = input.usageMode === "single_use" ? "single_use" : "reusable";
    const existing = this.db
      .prepare(`SELECT id FROM app_secrets WHERE tenant_id = ? AND user_id = ? AND name = ?`)
      .get(input.tenantId, input.userId, input.name) as { id?: string } | undefined;
    if (existing) {
      this.db
        .prepare(
          `UPDATE app_secrets
           SET ciphertext = ?, host = COALESCE(?, host), hint = COALESCE(?, hint),
               usage_mode = ?, used_at = NULL, revoked_at = NULL, updated_at = ?
           WHERE tenant_id = ? AND user_id = ? AND name = ?`,
        )
        .run(
          input.ciphertext,
          input.host ?? null,
          input.hint ?? null,
          usageMode,
          ts,
          input.tenantId,
          input.userId,
          input.name,
        );
    } else {
      this.db
        .prepare(
          `INSERT INTO app_secrets (id, tenant_id, user_id, name, ciphertext, host, hint, usage_mode, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          `sec_${randomBytes(8).toString("hex")}`,
          input.tenantId,
          input.userId,
          input.name,
          input.ciphertext,
          input.host ?? null,
          input.hint ?? null,
          usageMode,
          ts,
          ts,
        );
    }
    this.invalidatePromptContextsForUser(input.userId, input.tenantId);
    const meta = this.getAppSecretMetadata(input.tenantId, input.userId, input.name);
    if (!meta) throw new Error("app_secret_not_found");
    return meta;
  }

  getAppSecretRecord(tenantId: string, userId: string, name: string): AppSecretRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM app_secrets WHERE tenant_id = ? AND user_id = ? AND name = ?`)
      .get(tenantId, userId, name) as Record<string, unknown> | undefined;
    if (!row) return null;
    return { ...this.appSecretMetadata(row), ciphertext: String(row.ciphertext) };
  }

  /** Метаданные секрета БЕЗ ciphertext — единственный допустимый ответ наружу. */
  getAppSecretMetadata(tenantId: string, userId: string, name: string): AppSecretMetadata | null {
    const row = this.db
      .prepare(`SELECT id, tenant_id, user_id, name, host, hint, usage_mode, used_at, revoked_at, created_at, updated_at FROM app_secrets WHERE tenant_id = ? AND user_id = ? AND name = ?`)
      .get(tenantId, userId, name) as Record<string, unknown> | undefined;
    if (!row) return null;
    return this.appSecretMetadata(row);
  }

  listAppSecrets(tenantId: string, userId: string): AppSecretMetadata[] {
    const rows = this.db
      .prepare(
        `SELECT id, tenant_id, user_id, name, host, hint, usage_mode, used_at, revoked_at, created_at, updated_at
         FROM app_secrets WHERE tenant_id = ? AND user_id = ? ORDER BY updated_at DESC, name ASC`,
      )
      .all(tenantId, userId) as Array<Record<string, unknown>>;
    return rows.map((row) => this.appSecretMetadata(row));
  }

  claimAppSecret(tenantId: string, userId: string, name: string): AppSecretRecord | null {
    const claim = this.db.transaction((tenant: string, owner: string, secretName: string): AppSecretRecord | null => {
      const row = this.db
        .prepare(`SELECT * FROM app_secrets WHERE tenant_id = ? AND user_id = ? AND name = ?`)
        .get(tenant, owner, secretName) as Record<string, unknown> | undefined;
      if (!row || row.revoked_at) return null;
      if (row.usage_mode === "single_use") {
        if (row.used_at) return null;
        const result = this.db
          .prepare(`UPDATE app_secrets SET used_at = ? WHERE tenant_id = ? AND user_id = ? AND name = ? AND used_at IS NULL`)
          .run(this.nowIso, tenant, owner, secretName);
        if (result.changes === 0) return null;
      }
      return this.getAppSecretRecord(tenant, owner, secretName);
    });
    return claim(tenantId, userId, name);
  }

  markAppSecretRevoked(tenantId: string, userId: string, name: string): boolean {
    const revoked =
      this.db
        .prepare(`UPDATE app_secrets SET revoked_at = ?, updated_at = ? WHERE tenant_id = ? AND user_id = ? AND name = ?`)
        .run(this.nowIso, this.nowIso, tenantId, userId, name).changes > 0;
    if (revoked) this.invalidatePromptContextsForUser(userId, tenantId);
    return revoked;
  }

  deleteAppSecret(tenantId: string, userId: string, name: string): boolean {
    const deleted =
      this.db
        .prepare(`DELETE FROM app_secrets WHERE tenant_id = ? AND user_id = ? AND name = ?`)
        .run(tenantId, userId, name).changes > 0;
    if (deleted) this.invalidatePromptContextsForUser(userId, tenantId);
    return deleted;
  }

  createApproval(input: {
    tenantId: string;
    userId: string;
    conversationId?: string;
    turnId?: string;
    toolCallId?: string;
    toolName: string;
    actionHash: string;
    argsRedacted?: Record<string, unknown>;
    risk: "low" | "medium" | "high";
    expiresAt?: string;
    scope?: "once" | "conversation" | "automation";
    scopeId?: string;
  }): AppApproval {
    const id = shortId("ap");
    this.db
      .prepare(
        `INSERT INTO app_approvals (id, tenant_id, user_id, conversation_id, turn_id, tool_call_id, tool_name, action_hash, args_redacted_json, risk, status, expires_at, created_at, scope, scope_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.tenantId,
        input.userId,
        input.conversationId ?? null,
        input.turnId ?? null,
        input.toolCallId ?? null,
        input.toolName,
        input.actionHash,
        input.argsRedacted ? JSON.stringify(input.argsRedacted) : null,
        input.risk,
        input.expiresAt ?? null,
        this.nowIso,
        input.scope ?? "once",
        input.scopeId ?? input.conversationId ?? null,
      );
    return this.getApproval(id)!;
  }

  getApproval(id: string): AppApproval | null {
    const row = this.db.prepare(`SELECT * FROM app_approvals WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
    return row ? rowToApproval(row) : null;
  }

  listApprovals(tenantId: string, userId: string, status?: AppApproval["status"]): AppApproval[] {
    const rows = (status
      ? this.db.prepare(`SELECT * FROM app_approvals WHERE tenant_id = ? AND user_id = ? AND status = ? ORDER BY created_at DESC LIMIT 100`).all(tenantId, userId, status)
      : this.db.prepare(`SELECT * FROM app_approvals WHERE tenant_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT 100`).all(tenantId, userId)) as Array<Record<string, unknown>>;
    return rows.map(rowToApproval);
  }

  expireApprovals(options: { onExpired?: (approval: { approvalId: string; turnId?: string }) => void } = {}): number {
    const ts = this.nowIso;
    const rows = this.db
      .prepare(`SELECT id, turn_id FROM app_approvals WHERE status = 'pending' AND expires_at IS NOT NULL AND expires_at <= ?`)
      .all(ts) as Array<{ id: string; turn_id?: string | null }>;
    if (!rows.length) return 0;
    const tx = this.db.transaction(() => {
      const update = this.db.prepare(`UPDATE app_approvals SET status = 'expired', decided_at = ?, reason = COALESCE(reason, 'expired') WHERE id = ?`);
      for (const row of rows) {
        update.run(ts, row.id);
        if (!row.turn_id) continue;
        // R-10: the worker finishes expired turns itself; other callers keep the
        // legacy resume behaviour.
        if (options.onExpired) options.onExpired({ approvalId: String(row.id), turnId: String(row.turn_id) });
        else this.resumeTurnAfterApproval(row.turn_id);
      }
    });
    tx();
    return rows.length;
  }

  hasApprovalGrant(input: { tenantId: string; userId: string; scopeType: "conversation" | "automation"; scopeId: string; toolName: string; actionHash: string }): boolean {
    const row = this.db.prepare(`SELECT id, expires_at FROM approval_grants WHERE tenant_id = ? AND user_id = ? AND scope_type = ? AND scope_id = ? AND tool_name = ? AND action_hash = ?`).get(input.tenantId, input.userId, input.scopeType, input.scopeId, input.toolName, input.actionHash) as { id?: string; expires_at?: string | null } | undefined;
    if (!row?.id) return false;
    if (row.expires_at && row.expires_at <= this.nowIso) {
      this.db.prepare(`DELETE FROM approval_grants WHERE id = ?`).run(row.id);
      return false;
    }
    return true;
  }

  createApprovalGrant(input: { tenantId: string; userId: string; scopeType: "conversation" | "automation"; scopeId: string; toolName: string; actionHash: string; expiresAt?: string }): void {
    this.db.prepare(`INSERT OR REPLACE INTO approval_grants (id, tenant_id, user_id, scope_type, scope_id, tool_name, action_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(shortId("apg"), input.tenantId, input.userId, input.scopeType, input.scopeId, input.toolName, input.actionHash, this.nowIso, input.expiresAt ?? null);
  }

  decideApproval(id: string, tenantId: string, userId: string, decision: "approve" | "reject", reason?: string, decidedBy?: string, options: { allowAnyUser?: boolean } = {}): AppApproval | null {
    this.expireApprovals();
    const current = this.getApproval(id);
    if (!current || current.tenantId !== tenantId || (current.userId !== userId && options.allowAnyUser !== true)) return null;
    if (current.status !== "pending") return current;
    const status = decision === "approve" ? "approved" : "rejected";
    this.db
      .prepare(`UPDATE app_approvals SET status = ?, decided_at = ?, decided_by = ?, reason = ? WHERE id = ? AND status = 'pending'`)
      .run(status, this.nowIso, decidedBy ?? "owner", reason ?? null, id);
    if (current.turnId) this.resumeTurnAfterApproval(current.turnId);
    return this.getApproval(id);
  }

  consumeApproval(id: string, actionHash?: string): boolean {
    const current = this.getApproval(id);
    if (!current || current.status !== "approved") return false;
    if (actionHash && current.actionHash !== actionHash) return false;
    const info = this.db
      .prepare(`UPDATE app_approvals SET status = 'consumed' WHERE id = ? AND status = 'approved'`)
      .run(id);
    return info.changes > 0;
  }

  // ---------- background jobs ----------
  createJob(input: { tenantId: string; userId: string; kind: BackgroundJob["kind"]; input?: Record<string, unknown>; availableAt?: string; parentJobId?: string }): BackgroundJob {
    const id = shortId("job");
    const ts = this.nowIso;
    this.db
      .prepare(
        `INSERT INTO background_jobs (id, tenant_id, user_id, kind, input_json, status, available_at, parent_job_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?)`,
      )
      .run(id, input.tenantId, input.userId, input.kind, JSON.stringify(input.input ?? {}), input.availableAt ?? ts, input.parentJobId ?? null, ts, ts);
    return this.getJob(id)!;
  }

  getJob(id: string): BackgroundJob | null {
    const row = this.db.prepare(`SELECT * FROM background_jobs WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
    return row ? rowToJob(row) : null;
  }

  listJobs(tenantId: string, userId: string, limit = 50): BackgroundJob[] {
    const rows = this.db
      .prepare(`SELECT * FROM background_jobs WHERE tenant_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT ?`)
      .all(tenantId, userId, Math.min(Math.max(limit, 1), 200)) as Array<Record<string, unknown>>;
    return rows.map(rowToJob);
  }

  claimNextJob(workerId: string, leaseMs = 60_000): BackgroundJob | null {
    const ts = this.nowIso;
    const leaseUntil = new Date(this.now().getTime() + leaseMs).toISOString();
    const row = this.db
      .prepare(
        `SELECT * FROM background_jobs WHERE status = 'queued' AND available_at <= ? ORDER BY created_at ASC LIMIT 1`,
      )
      .get(ts) as Record<string, unknown> | undefined;
    if (!row) return null;
    const info = this.db
      .prepare(`UPDATE background_jobs SET status = 'running', worker_id = ?, lease_until = ?, attempts = attempts + 1, updated_at = ? WHERE id = ? AND status = 'queued'`)
      .run(workerId, leaseUntil, ts, row.id);
    if (info.changes === 0) return null;
    return this.getJob(String(row.id));
  }

  heartbeatJob(jobId: string, workerId: string, leaseMs = 60_000): void {
    const leaseUntil = new Date(this.now().getTime() + leaseMs).toISOString();
    this.db
      .prepare(`UPDATE background_jobs SET lease_until = ?, updated_at = ? WHERE id = ? AND worker_id = ? AND status = 'running'`)
      .run(leaseUntil, this.nowIso, jobId, workerId);
  }

  finishJob(id: string, status: "completed" | "failed" | "cancelled", output: { result?: unknown; error?: string } = {}): BackgroundJob | null {
    const ts = this.nowIso;
    this.db
      .prepare(`UPDATE background_jobs SET status = ?, result_json = ?, error = ?, finished_at = ?, updated_at = ?, lease_until = NULL WHERE id = ?`)
      .run(status, output.result === undefined ? null : JSON.stringify(output.result), output.error ?? null, ts, ts, id);
    return this.getJob(id);
  }

  cancelJob(id: string, tenantId: string, userId: string): BackgroundJob | null {
    const job = this.getJob(id);
    if (!job || job.tenantId !== tenantId || job.userId !== userId) return null;
    if (job.status !== "queued" && job.status !== "running") return job;
    if (job.status === "running") {
      // Worker checks status on next heartbeat; mark cancelled now.
      this.db.prepare(`UPDATE background_jobs SET status = 'cancelled', finished_at = ?, updated_at = ? WHERE id = ?`).run(this.nowIso, this.nowIso, id);
      return this.getJob(id);
    }
    this.db.prepare(`UPDATE background_jobs SET status = 'cancelled', finished_at = ?, updated_at = ? WHERE id = ?`).run(this.nowIso, this.nowIso, id);
    return this.getJob(id);
  }

  requeueStaleJobs(leaseMs = 60_000): number {
    const cutoff = new Date(this.now().getTime() - leaseMs).toISOString();
    const info = this.db
      .prepare(`UPDATE background_jobs SET status = 'queued', worker_id = NULL, lease_until = NULL, updated_at = ? WHERE status = 'running' AND lease_until IS NOT NULL AND lease_until < ?`)
      .run(this.nowIso, cutoff);
    return info.changes;
  }

  // ---------- audit/usage ----------
  appendAudit(event: Omit<AuditEvent, "id" | "createdAt">): void {
    const createdAt = this.nowIso;
    const metaJson = event.meta ? JSON.stringify(event.meta) : null;
    const payload = {
      tenantId: event.tenantId ?? null,
      userId: event.userId ?? null,
      action: event.action,
      targetType: event.targetType ?? null,
      targetId: event.targetId ?? null,
      meta: event.meta ?? null,
      createdAt,
    };
    const tx = this.db.transaction(() => {
      const tail = this.db
        .prepare(`SELECT row_hash FROM audit_events WHERE row_hash IS NOT NULL AND row_hash != '' ORDER BY id DESC LIMIT 1`)
        .get() as { row_hash?: string } | undefined;
      const prevHash = tail?.row_hash ?? "";
      const rowHash = hash(`${prevHash}|${canonicalJson(payload)}`);
      const inserted = this.db
        .prepare(`INSERT INTO audit_events (tenant_id, user_id, action, target_type, target_id, meta_json, created_at, prev_hash, row_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(
          event.tenantId ?? null,
          event.userId ?? null,
          event.action,
          event.targetType ?? null,
          event.targetId ?? null,
          metaJson,
          createdAt,
          prevHash,
          rowHash,
        );
      this.setAuditChainHead({
        id: Number(inserted.lastInsertRowid),
        rowHash,
        tenantId: event.tenantId ?? null,
      });
    });
    tx();
  }

  /** EVR-01: hash of the last audit row removed by retention (empty = chain was never trimmed). */
  private getAuditChainAnchor(): string {
    const row = this.db
      .prepare(`SELECT value FROM schema_meta WHERE key = 'audit.chain.anchor'`)
      .get() as { value?: string } | undefined;
    return row?.value ?? "";
  }

  private setAuditChainAnchor(value: string): void {
    this.db
      .prepare(
        `INSERT INTO schema_meta (key, value, updated_at) VALUES ('audit.chain.anchor', ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .run(value, this.nowIso);
  }

  /** EVR-04: id+hash of the last appended audit row (the chain tail anchor). */
  private getAuditChainHead(): { id: number; rowHash: string; tenantId: string | null } | null {
    const row = this.db
      .prepare(`SELECT value FROM schema_meta WHERE key = 'audit.chain.head'`)
      .get() as { value?: string } | undefined;
    if (!row?.value) return null;
    const parsed = parseJson(row.value, null) as { id?: unknown; rowHash?: unknown; tenantId?: unknown } | null;
    if (!parsed || typeof parsed.id !== "number" || typeof parsed.rowHash !== "string") return null;
    return { id: parsed.id, rowHash: parsed.rowHash, tenantId: typeof parsed.tenantId === "string" ? parsed.tenantId : null };
  }

  private setAuditChainHead(head: { id: number; rowHash: string; tenantId: string | null }): void {
    this.db
      .prepare(
        `INSERT INTO schema_meta (key, value, updated_at) VALUES ('audit.chain.head', ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .run(JSON.stringify(head), this.nowIso);
  }

  verifyAuditChain(options: { tenantId?: string; allowLegacy?: boolean } = {}): {
    ok: boolean;
    checked: number;
    brokenAt: number | null;
    legacyRows: number;
    trimmedFromId: number | null;
    headVerified: boolean;
    countsScope: "global";
    legacy?: boolean;
    brokenOutsideScope?: boolean;
  } {
    const anchor = this.getAuditChainAnchor();
    const head = this.getAuditChainHead();
    const rows = this.db
      .prepare(`SELECT id, tenant_id, user_id, action, target_type, target_id, meta_json, created_at, prev_hash, row_hash FROM audit_events ORDER BY id ASC`)
      .all() as Array<Record<string, unknown>>;
    let expectedPrev = anchor;
    let checked = 0;
    let legacyRows = 0;
    let trimmedFromId: number | null = null;
    let lastHashedId: number | null = null;
    let lastHashedHash = "";
    const broken = (id: number | null, tenantId: string | null): {
      ok: false;
      checked: number;
      brokenAt: number | null;
      legacyRows: number;
      trimmedFromId: number | null;
      headVerified: boolean;
      countsScope: "global";
      brokenOutsideScope?: boolean;
    } => {
      // EVR-04/STR-1: never disclose an id that belongs to another tenant.
      const outside = tenantId !== null && options.tenantId !== undefined && tenantId !== options.tenantId;
      return {
        ok: false,
        checked,
        brokenAt: outside ? null : id,
        legacyRows,
        trimmedFromId,
        headVerified: false,
        countsScope: "global",
        ...(outside ? { brokenOutsideScope: true } : {}),
      };
    };
    for (const row of rows) {
      const id = Number(row.id);
      const tenantId = row.tenant_id ? String(row.tenant_id) : null;
      const rowHash = row.row_hash ? String(row.row_hash) : "";
      const chainStarted = checked > 0 || anchor !== "";
      if (!rowHash) {
        // Legacy rows before the chain start are fine; a gap after it is tampering.
        if (chainStarted) return broken(id, tenantId);
        legacyRows++;
        continue;
      }
      if (checked === 0 && anchor !== "") {
        // V4-20: не раскрывать id строки чужого тенанта в trimmedFromId.
        trimmedFromId = options.tenantId === undefined || tenantId === options.tenantId ? id : null;
      }
      const storedPrev = row.prev_hash ? String(row.prev_hash) : "";
      if (storedPrev !== expectedPrev) return broken(id, tenantId);
      const payload = {
        tenantId: row.tenant_id ?? null,
        userId: row.user_id ?? null,
        action: String(row.action),
        targetType: row.target_type ?? null,
        targetId: row.target_id ?? null,
        meta: row.meta_json ? parseJson(row.meta_json as string, null) : null,
        createdAt: String(row.created_at),
      };
      const computed = hash(`${storedPrev}|${canonicalJson(payload)}`);
      checked++;
      if (computed !== rowHash) return broken(id, tenantId);
      expectedPrev = rowHash;
      lastHashedId = id;
      lastHashedHash = rowHash;
    }
    const allowLegacy = options.allowLegacy === true || process.env.GRIHA_AUDIT_ALLOW_LEGACY === "1";
    if (legacyRows > 0 && !allowLegacy) {
      return { ok: false, checked, brokenAt: null, legacyRows, trimmedFromId, headVerified: false, countsScope: "global", legacy: true };
    }
    const legacyOnly = checked === 0 && legacyRows > 0;
    if (!legacyOnly && head && (lastHashedId === null || lastHashedId !== head.id || lastHashedHash !== head.rowHash)) {
      // Tail records were deleted or their row_hash was wiped.
      return broken(head.id, head.tenantId ?? null);
    }
    return {
      ok: true,
      checked,
      brokenAt: null,
      legacyRows,
      trimmedFromId,
      headVerified: !legacyOnly && Boolean(head),
      countsScope: "global",
      ...(legacyRows > 0 ? { legacy: true } : {}),
    };
  }

  listAudit(
    filter:
      | number
      | {
          tenantId?: string;
          userId?: string;
          action?: string;
          from?: string;
          to?: string;
          beforeId?: number;
          limit?: number;
        } = 100,
  ): AuditEvent[] {
    const opts = typeof filter === "number" ? { limit: filter } : filter;
    const limit = Math.min(Math.max(Number(opts.limit ?? 100) || 100, 1), 200);
    const where: string[] = [];
    const params: unknown[] = [];
    if (opts.tenantId) {
      where.push("tenant_id = ?");
      params.push(opts.tenantId);
    }
    if (opts.userId) {
      where.push("user_id = ?");
      params.push(opts.userId);
    }
    if (opts.action) {
      where.push("action = ?");
      params.push(opts.action);
    }
    if (opts.from) {
      where.push("created_at >= ?");
      params.push(opts.from);
    }
    if (opts.to) {
      where.push("created_at <= ?");
      params.push(opts.to);
    }
    if (opts.beforeId && Number.isFinite(opts.beforeId)) {
      where.push("id < ?");
      params.push(opts.beforeId);
    }
    const sql = `SELECT * FROM audit_events${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY id DESC LIMIT ?`;
    const rows = this.db.prepare(sql).all(...params, limit) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: Number(r.id),
      ...(r.tenant_id ? { tenantId: String(r.tenant_id) } : {}),
      ...(r.user_id ? { userId: String(r.user_id) } : {}),
      action: String(r.action),
      ...(r.target_type ? { targetType: String(r.target_type) } : {}),
      ...(r.target_id ? { targetId: String(r.target_id) } : {}),
      ...(r.meta_json ? { meta: parseJson(r.meta_json as string, {}) } : {}),
      createdAt: String(r.created_at),
    }));
  }

  recordUsage(input: {
    tenantId: string;
    userId: string;
    providerConfigId?: string;
    model?: string;
    turnId?: string;
    jobId?: string;
    conversationId?: string;
    billingUserId?: string;
    inputTokens?: number;
    outputTokens?: number;
    costUsd?: number;
    mode?: string;
    cacheHitTokens?: number;
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
    cachePolicyVersion?: string;
    cacheEstimated?: boolean;
    contextTokens?: number;
    summaryTokens?: number;
    memoryTokens?: number;
    toolSchemaTokens?: number;
    estimated?: boolean;
    estimateMethod?: string;
    latencyMs?: number;
    ttftMs?: number;
    cacheMissTokens?: number;
    systemHash?: string;
    toolsHash?: string;
    historyHash?: string;
    volatileHash?: string;
    toolCalls?: number;
    toolResultBytes?: number;
    retryCount?: number;
  }): void {
    const inputTokens = input.inputTokens ?? 0;
    const cacheReadTokens = Math.max(0, Math.min(inputTokens, input.cacheReadTokens ?? input.cacheHitTokens ?? 0));
    const cacheWriteTokens = Math.max(0, Math.min(inputTokens - cacheReadTokens, input.cacheWriteTokens ?? 0));
    const cacheHitTokens = Math.max(0, Math.min(inputTokens, input.cacheHitTokens ?? cacheReadTokens));
    const cacheMissTokens = Math.max(0, Math.min(inputTokens, input.cacheMissTokens ?? Math.max(0, inputTokens - cacheHitTokens - cacheWriteTokens)));
    this.db
      .prepare(
        `INSERT INTO provider_usage (tenant_id, user_id, provider_config_id, model, turn_id, input_tokens, output_tokens, cost_usd, mode, cache_hit_tokens, context_tokens, summary_tokens, memory_tokens, tool_schema_tokens, conversation_id, billing_user_id, job_id, estimated, estimate_method, latency_ms, ttft_ms, created_at, cache_miss_tokens, system_hash, tools_hash, history_hash, volatile_hash, tool_calls, tool_result_bytes, retry_count, cache_read_tokens, cache_write_tokens, cache_policy_version, cache_estimated)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.tenantId,
        input.userId,
        input.providerConfigId ?? null,
        input.model ?? null,
        input.turnId ?? null,
        inputTokens,
        input.outputTokens ?? 0,
        input.costUsd ?? 0,
        input.mode ?? null,
        cacheHitTokens,
        input.contextTokens ?? 0,
        input.summaryTokens ?? 0,
        input.memoryTokens ?? 0,
        input.toolSchemaTokens ?? 0,
        input.conversationId ?? null,
        input.billingUserId ?? null,
        input.jobId ?? null,
        input.estimated ? 1 : 0,
        input.estimateMethod ?? null,
        input.latencyMs ?? null,
        input.ttftMs ?? null,
        this.nowIso,
        cacheMissTokens,
        input.systemHash ?? null,
        input.toolsHash ?? null,
        input.historyHash ?? null,
        input.volatileHash ?? null,
        input.toolCalls ?? 0,
        input.toolResultBytes ?? 0,
        input.retryCount ?? 0,
        cacheReadTokens,
        cacheWriteTokens,
        input.cachePolicyVersion ?? null,
        input.cacheEstimated ? 1 : 0,
      );
  }

  getTokenEfficiencyReport(input: {
    tenantId: string;
    userId?: string;
    since?: string;
  }): {
    calls: number;
    inputTokens: number;
    cacheHitTokens: number;
    uncachedInputTokens: number;
    outputTokens: number;
    totalTokens: number;
    costUsd: number;
    cacheHitRate: number;
    avgInputTokens: number;
    avgUncachedInputTokens: number;
    avgOutputTokens: number;
    toolCalls: number;
    toolResultBytes: number;
    retries: number;
    byModel: Array<{ model: string; calls: number; inputTokens: number; uncachedInputTokens: number; outputTokens: number; costUsd: number; cacheHitRate: number }>;
  } {
    const where = ["tenant_id = ?"];
    const params: unknown[] = [input.tenantId];
    if (input.userId) {
      // EVR-06: как в getUsageSummary (store.ts:9911) — учитываем и групповой billing_user_id,
      // иначе efficiency-отчёт занижен относительно /usage.
      where.push("(user_id = ? OR billing_user_id = ?)");
      params.push(input.userId, input.userId);
    }
    if (input.since) {
      where.push("created_at >= ?");
      params.push(input.since);
    }
    const clause = where.join(" AND ");
    const totals = this.db
      .prepare(
        `SELECT COUNT(*) AS calls,
                COALESCE(SUM(input_tokens), 0) AS input_tokens,
                COALESCE(SUM(cache_hit_tokens), 0) AS cache_hit_tokens,
                COALESCE(SUM(cache_miss_tokens), 0) AS cache_miss_tokens,
                COALESCE(SUM(output_tokens), 0) AS output_tokens,
                COALESCE(SUM(cost_usd), 0) AS cost_usd,
                COALESCE(SUM(tool_calls), 0) AS tool_calls,
                COALESCE(SUM(tool_result_bytes), 0) AS tool_result_bytes,
                COALESCE(SUM(retry_count), 0) AS retry_count
         FROM provider_usage WHERE ${clause}`,
      )
      .get(...params) as Record<string, unknown>;
    const modelRows = this.db
      .prepare(
        `SELECT COALESCE(model, 'unknown') AS model, COUNT(*) AS calls,
                COALESCE(SUM(input_tokens), 0) AS input_tokens,
                COALESCE(SUM(cache_hit_tokens), 0) AS cache_hit_tokens,
                COALESCE(SUM(cache_miss_tokens), 0) AS cache_miss_tokens,
                COALESCE(SUM(output_tokens), 0) AS output_tokens,
                COALESCE(SUM(cost_usd), 0) AS cost_usd
         FROM provider_usage WHERE ${clause}
         GROUP BY COALESCE(model, 'unknown') ORDER BY cost_usd DESC`,
      )
      .all(...params) as Array<Record<string, unknown>>;
    const calls = Number(totals.calls ?? 0);
    const inputTokens = Number(totals.input_tokens ?? 0);
    const cacheHitTokens = Number(totals.cache_hit_tokens ?? 0);
    const uncachedInputTokens = Number(totals.cache_miss_tokens ?? 0) || Math.max(0, inputTokens - cacheHitTokens);
    const outputTokens = Number(totals.output_tokens ?? 0);
    return {
      calls,
      inputTokens,
      cacheHitTokens,
      uncachedInputTokens,
      outputTokens,
      totalTokens: inputTokens + outputTokens,
      costUsd: Number(totals.cost_usd ?? 0),
      cacheHitRate: inputTokens > 0 ? cacheHitTokens / inputTokens : 0,
      avgInputTokens: calls > 0 ? Math.round(inputTokens / calls) : 0,
      avgUncachedInputTokens: calls > 0 ? Math.round(uncachedInputTokens / calls) : 0,
      avgOutputTokens: calls > 0 ? Math.round(outputTokens / calls) : 0,
      toolCalls: Number(totals.tool_calls ?? 0),
      toolResultBytes: Number(totals.tool_result_bytes ?? 0),
      retries: Number(totals.retry_count ?? 0),
      byModel: modelRows.map((row) => {
        const modelInput = Number(row.input_tokens ?? 0);
        const modelHit = Number(row.cache_hit_tokens ?? 0);
        return {
          model: String(row.model),
          calls: Number(row.calls ?? 0),
          inputTokens: modelInput,
          uncachedInputTokens: Number(row.cache_miss_tokens ?? 0) || Math.max(0, modelInput - modelHit),
          outputTokens: Number(row.output_tokens ?? 0),
          costUsd: Number(row.cost_usd ?? 0),
          cacheHitRate: modelInput > 0 ? modelHit / modelInput : 0,
        };
      }),
    };
  }

  getVoiceSettings(userId: string): VoiceSettingsRecord {
    const row = this.db.prepare(`SELECT tts_voice, tts_speed FROM user_settings WHERE user_id = ?`).get(userId) as { tts_voice?: string | null; tts_speed?: number | null } | undefined;
    return {
      ...(row?.tts_voice ? { voice: String(row.tts_voice) } : {}),
      ...(row?.tts_speed !== undefined && row?.tts_speed !== null ? { speed: Number(row.tts_speed) } : {}),
    };
  }

  setVoiceSettings(userId: string, patch: VoiceSettingsRecord): VoiceSettingsRecord {
    const current = this.getVoiceSettings(userId);
    const next: VoiceSettingsRecord = {
      ...(patch.voice !== undefined ? (patch.voice.trim() ? { voice: patch.voice.trim() } : {}) : current.voice ? { voice: current.voice } : {}),
      ...(patch.speed !== undefined ? { speed: patch.speed } : current.speed !== undefined ? { speed: current.speed } : {}),
    };
    this.db
      .prepare(
        `INSERT INTO user_settings (user_id, permission_mode, tts_voice, tts_speed, updated_at)
         VALUES (?, 'default', ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET tts_voice = ?, tts_speed = ?, updated_at = excluded.updated_at`,
      )
      .run(userId, next.voice ?? null, next.speed ?? null, this.nowIso, next.voice ?? null, next.speed ?? null);
    return next;
  }

  recordTurnFeedback(input: { tenantId: string; userId: string; turnId: string; rating: -1 | 0 | 1; note?: string }): TurnFeedbackRecord {
    const ts = this.nowIso;
    this.db
      .prepare(
        `INSERT INTO turn_feedback (tenant_id, user_id, turn_id, rating, note, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(tenant_id, user_id, turn_id) DO UPDATE SET rating = excluded.rating, note = excluded.note, created_at = excluded.created_at`,
      )
      .run(input.tenantId, input.userId, input.turnId, input.rating, input.note ?? null, ts);
    return this.getTurnFeedback(input.tenantId, input.userId, input.turnId)!;
  }

  listTenantsWithTurnFeedback(): string[] {
    const rows = this.db.prepare(`SELECT DISTINCT tenant_id FROM turn_feedback ORDER BY tenant_id`).all() as Array<{ tenant_id: string }>;
    return rows.map((row) => String(row.tenant_id));
  }

  listTurnFeedbackCandidates(input: {
    tenantId?: string;
    userId?: string;
    rating?: -1 | 0 | 1;
    limit?: number;
  }): TurnFeedbackCandidateRecord[] {
    const limit = Math.min(Math.max(input.limit ?? 100, 1), 500);
    const where: string[] = [];
    const params: unknown[] = [];
    if (input.tenantId) {
      where.push("f.tenant_id = ?");
      params.push(input.tenantId);
    }
    if (input.userId) {
      where.push("f.user_id = ?");
      params.push(input.userId);
    }
    if (input.rating !== undefined) {
      where.push("f.rating = ?");
      params.push(input.rating);
    }
    const rows = this.db
      .prepare(
        `SELECT f.*,
                t.conversation_id,
                t.channel AS turn_channel,
                t.status AS turn_status,
                t.mode AS turn_mode,
                (SELECT m.content FROM messages m WHERE m.turn_id = f.turn_id AND m.role = 'user' ORDER BY m.created_at ASC LIMIT 1) AS user_message,
                (SELECT m.content FROM messages m WHERE m.turn_id = f.turn_id AND m.role = 'assistant' ORDER BY m.created_at DESC LIMIT 1) AS assistant_message
         FROM turn_feedback f
         LEFT JOIN turns t ON t.id = f.turn_id
         ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
         ORDER BY f.created_at DESC LIMIT ?`,
      )
      .all(...params, limit) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: Number(row.id),
      tenantId: String(row.tenant_id),
      userId: String(row.user_id),
      turnId: String(row.turn_id),
      rating: Number(row.rating) as -1 | 0 | 1,
      ...(row.note ? { note: String(row.note) } : {}),
      createdAt: String(row.created_at),
      ...(row.conversation_id ? { conversationId: String(row.conversation_id) } : {}),
      ...(row.turn_channel === "pwa" ? { traceId: `pwa:${String(row.turn_id)}` } : {}),
      ...(row.turn_status ? { turnStatus: String(row.turn_status) } : {}),
      ...(row.turn_mode ? { turnMode: String(row.turn_mode) } : {}),
      ...(row.user_message ? { userMessage: String(row.user_message) } : {}),
      ...(row.assistant_message ? { assistantMessage: String(row.assistant_message) } : {}),
    }));
  }

  listTurnFeedbackForTurns(input: { tenantId: string; userId: string; turnIds: string[] }): TurnFeedbackRecord[] {
    const ids = [...new Set(input.turnIds.map((id) => id.trim()).filter(Boolean))].slice(0, 100);
    if (ids.length === 0) return [];
    const placeholders = ids.map(() => "?").join(", ");
    const rows = this.db
      .prepare(`SELECT * FROM turn_feedback WHERE tenant_id = ? AND user_id = ? AND turn_id IN (${placeholders})`)
      .all(input.tenantId, input.userId, ...ids) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: Number(row.id),
      tenantId: String(row.tenant_id),
      userId: String(row.user_id),
      turnId: String(row.turn_id),
      rating: Number(row.rating) as -1 | 0 | 1,
      ...(row.note ? { note: String(row.note) } : {}),
      createdAt: String(row.created_at),
    }));
  }

  getTurnFeedback(tenantId: string, userId: string, turnId: string): TurnFeedbackRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM turn_feedback WHERE tenant_id = ? AND user_id = ? AND turn_id = ?`)
      .get(tenantId, userId, turnId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      id: Number(row.id),
      tenantId: String(row.tenant_id),
      userId: String(row.user_id),
      turnId: String(row.turn_id),
      rating: Number(row.rating) as -1 | 0 | 1,
      ...(row.note ? { note: String(row.note) } : {}),
      createdAt: String(row.created_at),
    };
  }

  getObservabilitySummary(
    tenantId: string,
    userId: string,
    range: { since?: string; until?: string } = {},
  ): ObservabilitySummary {
    const where: string[] = ["tenant_id = ?", "user_id = ?"];
    const params: unknown[] = [tenantId, userId];
    // EVR-06: provider_usage — как getUsageSummary (user_id OR billing_user_id);
    // turns billing_user_id не имеет, поэтому для него остаётся прежний фильтр.
    const usageWhere: string[] = ["tenant_id = ?", "(user_id = ? OR billing_user_id = ?)"];
    const usageParams: unknown[] = [tenantId, userId, userId];
    if (range.since) {
      where.push("created_at >= ?");
      params.push(range.since);
      usageWhere.push("created_at >= ?");
      usageParams.push(range.since);
    }
    if (range.until) {
      where.push("created_at <= ?");
      params.push(range.until);
      usageWhere.push("created_at <= ?");
      usageParams.push(range.until);
    }
    const filter = where.join(" AND ");
    const usageFilter = usageWhere.join(" AND ");
    const turns = this.db
      .prepare(
        `SELECT COUNT(*) AS total,
                SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed,
                SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed,
                SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END) AS cancelled
         FROM turns WHERE ${filter}`,
      )
      .get(...params) as Record<string, unknown>;
    const usage = this.db
      .prepare(
        `SELECT COUNT(*) AS calls,
                COALESCE(SUM(input_tokens), 0) AS input_tokens,
                COALESCE(SUM(output_tokens), 0) AS output_tokens,
                COALESCE(SUM(cache_hit_tokens), 0) AS cache_hit_tokens,
                COALESCE(SUM(cache_miss_tokens), 0) AS cache_miss_tokens,
                COALESCE(SUM(cost_usd), 0) AS cost_usd,
                COALESCE(AVG(latency_ms), 0) AS avg_latency,
                COALESCE(AVG(ttft_ms), 0) AS avg_ttft
         FROM provider_usage WHERE ${usageFilter}`,
      )
      .get(...usageParams) as Record<string, unknown>;
    // EVR-11: p95 in SQL (count + offset) without loading all latencies into memory.
    const latencyCount = Number((this.db
      .prepare(`SELECT COUNT(*) AS n FROM provider_usage WHERE ${usageFilter} AND latency_ms IS NOT NULL`)
      .get(...usageParams) as { n: number }).n);
    const p95Row = latencyCount > 0
      ? (this.db
          .prepare(`SELECT latency_ms FROM provider_usage WHERE ${usageFilter} AND latency_ms IS NOT NULL ORDER BY latency_ms ASC LIMIT 1 OFFSET ?`)
          .get(...usageParams, Math.min(latencyCount - 1, Math.floor(latencyCount * 0.95))) as { latency_ms?: number } | undefined)
      : undefined;
    const p95 = p95Row ? Number(p95Row.latency_ms ?? 0) : null;

    const eventWhere = ["t.tenant_id = ?", "t.user_id = ?", "e.type LIKE 'tool.%'"];
    const eventParams: unknown[] = [tenantId, userId];
    if (range.since) { eventWhere.push("e.created_at >= ?"); eventParams.push(range.since); }
    if (range.until) { eventWhere.push("e.created_at <= ?"); eventParams.push(range.until); }
    const toolRows = this.db
      .prepare(`SELECT e.payload_json FROM turn_events e JOIN turns t ON t.id = e.turn_id WHERE ${eventWhere.join(" AND ")}`)
      .all(...eventParams) as Array<{ payload_json?: string | null }>;
    let toolErrors = 0;
    for (const row of toolRows) {
      const payload = parseJson<{ ok?: boolean }>(row.payload_json ?? null, {});
      if (payload.ok === false) toolErrors++;
    }
    const feedbackWhere = ["tenant_id = ?", "user_id = ?"];
    const feedbackParams: unknown[] = [tenantId, userId];
    if (range.since) { feedbackWhere.push("created_at >= ?"); feedbackParams.push(range.since); }
    if (range.until) { feedbackWhere.push("created_at <= ?"); feedbackParams.push(range.until); }
    const feedback = this.db
      .prepare(
        `SELECT COUNT(*) AS count,
                COALESCE(SUM(CASE WHEN rating > 0 THEN 1 ELSE 0 END), 0) AS positive,
                COALESCE(SUM(CASE WHEN rating < 0 THEN 1 ELSE 0 END), 0) AS negative,
                AVG(rating) AS mean
         FROM turn_feedback WHERE ${feedbackWhere.join(" AND ")}`,
      )
      .get(...feedbackParams) as Record<string, unknown>;
    const inputTokens = Number(usage.input_tokens ?? 0);
    const outputTokens = Number(usage.output_tokens ?? 0);
    const calls = Number(usage.calls ?? 0);
    const cacheHitTokens = Number(usage.cache_hit_tokens ?? 0);
    const cacheMissTokens = Number(usage.cache_miss_tokens ?? 0) || Math.max(0, inputTokens - cacheHitTokens);
    return {
      turns: {
        total: Number(turns.total ?? 0),
        completed: Number(turns.completed ?? 0),
        failed: Number(turns.failed ?? 0),
        cancelled: Number(turns.cancelled ?? 0),
      },
      usage: {
        calls,
        inputTokens,
        outputTokens,
        totalTokens: inputTokens + outputTokens,
        cacheHitTokens,
        uncachedInputTokens: cacheMissTokens,
        cacheHitRate: inputTokens > 0 ? cacheHitTokens / inputTokens : 0,
        costUsd: Number(usage.cost_usd ?? 0),
        avgLatencyMs: calls > 0 && Number(usage.avg_latency ?? 0) > 0 ? Math.round(Number(usage.avg_latency)) : null,
        p95LatencyMs: p95 !== null ? Math.round(p95) : null,
        avgTtftMs: calls > 0 && Number(usage.avg_ttft ?? 0) > 0 ? Math.round(Number(usage.avg_ttft)) : null,
      },
      tools: { events: toolRows.length, errors: toolErrors },
      feedback: {
        count: Number(feedback.count ?? 0),
        positive: Number(feedback.positive ?? 0),
        negative: Number(feedback.negative ?? 0),
        mean: feedback.mean === null || feedback.mean === undefined ? null : Number(Number(feedback.mean).toFixed(3)),
      },
    };
  }

  createSkillImportPlan(input: {
    id: string;
    tenantId: string;
    userId: string;
    source: string;
    repo: string;
    ref?: string;
    commitSha: string;
    path: string;
    name: string;
    manifestHash: string;
    planHash: string;
    planJson: Record<string, unknown>;
    expiresAt?: string;
  }): SkillImportPlanRecord {
    this.db
      .prepare(
        `INSERT INTO skill_import_plans (id, tenant_id, user_id, source, repo, ref, commit_sha, path, name, manifest_hash, plan_hash, plan_json, status, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'prepared', ?, ?)`,
      )
      .run(
        input.id,
        input.tenantId,
        input.userId,
        input.source,
        input.repo,
        input.ref ?? null,
        input.commitSha,
        input.path,
        input.name,
        input.manifestHash,
        input.planHash,
        JSON.stringify(input.planJson),
        this.nowIso,
        input.expiresAt ?? null,
      );
    return this.getSkillImportPlan(input.id, input.tenantId, input.userId)!;
  }

  getSkillImportPlan(id: string, tenantId: string, userId: string): SkillImportPlanRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM skill_import_plans WHERE id = ? AND tenant_id = ? AND user_id = ?`)
      .get(id, tenantId, userId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      id: String(row.id),
      tenantId: String(row.tenant_id),
      userId: String(row.user_id),
      source: String(row.source),
      repo: String(row.repo),
      ...(row.ref ? { ref: String(row.ref) } : {}),
      commitSha: String(row.commit_sha),
      path: String(row.path),
      name: String(row.name),
      manifestHash: String(row.manifest_hash),
      planHash: String(row.plan_hash),
      planJson: parseJson<Record<string, unknown>>(row.plan_json as string, {}),
      status: String(row.status) as SkillImportPlanRecord["status"],
      createdAt: String(row.created_at),
      ...(row.expires_at ? { expiresAt: String(row.expires_at) } : {}),
      ...(row.completed_at ? { completedAt: String(row.completed_at) } : {}),
    };
  }

  markSkillImportPlan(id: string, status: "applied" | "failed" | "expired"): void {
    this.db
      .prepare(`UPDATE skill_import_plans SET status = ?, completed_at = ? WHERE id = ?`)
      .run(status, this.nowIso, id);
  }

  expireSkillImportPlans(): number {
    const info = this.db
      .prepare(`UPDATE skill_import_plans SET status = 'expired', completed_at = ? WHERE status = 'prepared' AND expires_at IS NOT NULL AND expires_at <= ?`)
      .run(this.nowIso, this.nowIso);
    return info.changes;
  }

  upsertSkillRegistry(input: {
    name: string;
    source: string;
    repo?: string;
    commitSha?: string;
    path?: string;
    trustTier: string;
    manifestHash: string;
    license?: string;
    requiredCapabilities?: string[];
    allowedTools?: string[];
    scripts?: string[];
    installedBy?: string;
  }): SkillRegistryRecord {
    const ts = this.nowIso;
    this.db
      .prepare(
        `INSERT INTO skill_registry (name, source, repo, commit_sha, path, trust_tier, manifest_hash, license, required_capabilities_json, allowed_tools_json, scripts_json, installed_by, installed_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(name) DO UPDATE SET source = excluded.source, repo = excluded.repo, commit_sha = excluded.commit_sha, path = excluded.path, trust_tier = excluded.trust_tier, manifest_hash = excluded.manifest_hash, license = excluded.license, required_capabilities_json = excluded.required_capabilities_json, allowed_tools_json = excluded.allowed_tools_json, scripts_json = excluded.scripts_json, installed_by = excluded.installed_by, updated_at = excluded.updated_at`,
      )
      .run(
        input.name,
        input.source,
        input.repo ?? null,
        input.commitSha ?? null,
        input.path ?? null,
        input.trustTier,
        input.manifestHash,
        input.license ?? null,
        input.requiredCapabilities ? JSON.stringify(input.requiredCapabilities) : null,
        input.allowedTools ? JSON.stringify(input.allowedTools) : null,
        input.scripts ? JSON.stringify(input.scripts) : null,
        input.installedBy ?? null,
        ts,
        ts,
      );
    return this.getSkillRegistry(input.name)!;
  }

  getSkillRegistry(name: string): SkillRegistryRecord | null {
    const row = this.db.prepare(`SELECT * FROM skill_registry WHERE name = ?`).get(name) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      name: String(row.name),
      source: String(row.source),
      ...(row.repo ? { repo: String(row.repo) } : {}),
      ...(row.commit_sha ? { commitSha: String(row.commit_sha) } : {}),
      ...(row.path ? { path: String(row.path) } : {}),
      trustTier: String(row.trust_tier),
      manifestHash: String(row.manifest_hash),
      ...(row.license ? { license: String(row.license) } : {}),
      ...(row.required_capabilities_json ? { requiredCapabilitiesJson: String(row.required_capabilities_json) } : {}),
      ...(row.allowed_tools_json ? { allowedToolsJson: String(row.allowed_tools_json) } : {}),
      ...(row.scripts_json ? { scriptsJson: String(row.scripts_json) } : {}),
      ...(row.installed_by ? { installedBy: String(row.installed_by) } : {}),
      installedAt: String(row.installed_at),
      updatedAt: String(row.updated_at),
    };
  }

  listSkillRegistry(): SkillRegistryRecord[] {
    const rows = this.db.prepare(`SELECT name FROM skill_registry ORDER BY name ASC`).all() as Array<{ name: string }>;
    return rows.map((row) => this.getSkillRegistry(row.name)).filter((item): item is SkillRegistryRecord => item !== null);
  }

  deleteSkillRegistry(name: string): boolean {
    return this.db.prepare(`DELETE FROM skill_registry WHERE name = ?`).run(name).changes > 0;
  }

  getUsageSummary(tenantId: string, userId: string, options: { personalOnly?: boolean } = {}): {
    today: { inputTokens: number; outputTokens: number; totalTokens: number; costUsd: number; calls: number };
    month: { inputTokens: number; outputTokens: number; totalTokens: number; costUsd: number; calls: number };
    /** Breakdown for TODAY (same window as `today`). */
    breakdown: { contextTokens: number; summaryTokens: number; memoryTokens: number; toolSchemaTokens: number; cacheHitTokens: number };
    /** Breakdown for the MONTH (same window as `month`) — R-19: windows are never mixed. */
    breakdownMonth: { contextTokens: number; summaryTokens: number; memoryTokens: number; toolSchemaTokens: number; cacheHitTokens: number };
  } {
    const now = this.now();
    // Day/month boundaries roll over in the user's local timezone (GRIHA_TZ, default Europe/Moscow).
    const tz = this.getUser(userId)?.timezone || undefined;
    const dayStart = startOfDayInTimeZone(now, tz);
    const monthStart = startOfMonthInTimeZone(now, tz);
    // CTX-02: personal daily budgets count only the user's own personal spend;
    // reports (default options) still include group spend billed to this owner.
    const usageWhere = options.personalOnly ? "user_id = ?" : "(user_id = ? OR billing_user_id = ?)";
    const usageParams = (since: string): string[] =>
      options.personalOnly ? [tenantId, userId, since] : [tenantId, userId, userId, since];
    const agg = (since: string) => {
      const row = this.db
        .prepare(
          `SELECT COALESCE(SUM(input_tokens),0) AS input, COALESCE(SUM(output_tokens),0) AS output, COALESCE(SUM(cost_usd),0) AS cost, COUNT(*) AS calls
           FROM provider_usage WHERE tenant_id = ? AND ${usageWhere} AND created_at >= ?`,
        )
        .get(...usageParams(since)) as { input?: number; output?: number; cost?: number; calls?: number } | undefined;
      const input = Number(row?.input ?? 0);
      const output = Number(row?.output ?? 0);
      return { inputTokens: input, outputTokens: output, totalTokens: input + output, costUsd: Number(row?.cost ?? 0), calls: Number(row?.calls ?? 0) };
    };
    const breakdownSince = (since: string) => {
      const breakdownRow = this.db
        .prepare(
          `SELECT COALESCE(SUM(context_tokens),0) AS context, COALESCE(SUM(summary_tokens),0) AS summary, COALESCE(SUM(memory_tokens),0) AS memory, COALESCE(SUM(tool_schema_tokens),0) AS tools, COALESCE(SUM(cache_hit_tokens),0) AS cache
           FROM provider_usage WHERE tenant_id = ? AND ${usageWhere} AND created_at >= ?`,
        )
        .get(...usageParams(since)) as { context?: number; summary?: number; memory?: number; tools?: number; cache?: number } | undefined;
      return {
        contextTokens: Number(breakdownRow?.context ?? 0),
        summaryTokens: Number(breakdownRow?.summary ?? 0),
        memoryTokens: Number(breakdownRow?.memory ?? 0),
        toolSchemaTokens: Number(breakdownRow?.tools ?? 0),
        cacheHitTokens: Number(breakdownRow?.cache ?? 0),
      };
    };
    return {
      today: agg(dayStart.toISOString()),
      month: agg(monthStart.toISOString()),
      breakdown: breakdownSince(dayStart.toISOString()),
      breakdownMonth: breakdownSince(monthStart.toISOString()),
    };
  }

  addConversationDeferredGroup(conversationId: string, tenantId: string, group: string): string[] {
    const current = this.getConversationDeferredGroups(conversationId, tenantId);
    const next = current.includes(group) ? current : [...current, group];
    this.setConversationDeferredGroups({ conversationId, tenantId, groups: next });
    return next;
  }

  getConversationToolPack(conversationId: string, tenantId: string): { packs: string[]; tools: string[] } | null {
    const row = this.db
      .prepare(`SELECT packs_json, tools_json FROM conversation_tool_packs WHERE conversation_id = ? AND tenant_id = ?`)
      .get(conversationId, tenantId) as { packs_json?: string | null; tools_json?: string | null } | undefined;
    if (!row) return null;
    const packs = parseJson<unknown>(row.packs_json ?? null, []);
    const tools = parseJson<unknown>(row.tools_json ?? null, []);
    return {
      packs: Array.isArray(packs) ? packs.filter((item): item is string => typeof item === "string") : [],
      tools: Array.isArray(tools) ? tools.filter((item): item is string => typeof item === "string") : [],
    };
  }

  setConversationToolPack(input: { conversationId: string; tenantId: string; packs: string[]; tools: string[] }): void {
    this.db
      .prepare(
        `INSERT INTO conversation_tool_packs (conversation_id, tenant_id, packs_json, tools_json, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(conversation_id) DO UPDATE SET
           packs_json = excluded.packs_json,
           tools_json = excluded.tools_json,
           updated_at = excluded.updated_at`,
      )
      .run(input.conversationId, input.tenantId, JSON.stringify(input.packs), JSON.stringify(input.tools), this.nowIso);
  }

  setTurnPromptContext(input: { turnId: string; tenantId: string; conversationId: string; content: string }): void {
    this.db
      .prepare(
        `INSERT INTO turn_prompt_contexts (turn_id, tenant_id, conversation_id, content, created_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(turn_id) DO UPDATE SET content = excluded.content, created_at = excluded.created_at`,
      )
      .run(input.turnId, input.tenantId, input.conversationId, input.content, this.nowIso);
  }

  setTurnSystemDelta(input: { turnId: string; tenantId: string; conversationId: string; delta: string }): void {
    if (!input.delta) {
      this.db.prepare(`DELETE FROM turn_system_deltas WHERE turn_id = ? AND tenant_id = ?`).run(input.turnId, input.tenantId);
      return;
    }
    this.db
      .prepare(
        `INSERT INTO turn_system_deltas (turn_id, tenant_id, conversation_id, delta, created_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(turn_id) DO UPDATE SET delta = excluded.delta, conversation_id = excluded.conversation_id, created_at = excluded.created_at`,
      )
      .run(input.turnId, input.tenantId, input.conversationId, input.delta, this.nowIso);
  }

  getConversationPromptState(conversationId: string, tenantId: string): {
    conversationId: string;
    tenantId: string;
    systemHead: string;
    committedSections: Record<string, string>;
    compactionAnchor: string;
    lastDeltaTurnId: string | null;
    lastDeltaText: string;
    updatedAt: string;
  } | null {
    const row = this.db
      .prepare(`SELECT * FROM conversation_prompt_states WHERE conversation_id = ? AND tenant_id = ?`)
      .get(conversationId, tenantId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      conversationId: String(row.conversation_id),
      tenantId: String(row.tenant_id),
      systemHead: String(row.system_head ?? ""),
      committedSections: parseJson<Record<string, string>>(row.committed_sections_json as string, {}),
      compactionAnchor: String(row.compaction_anchor ?? ""),
      lastDeltaTurnId: row.last_delta_turn_id ? String(row.last_delta_turn_id) : null,
      lastDeltaText: String(row.last_delta_text ?? ""),
      updatedAt: String(row.updated_at ?? ""),
    };
  }

  saveConversationPromptState(input: {
    conversationId: string;
    tenantId: string;
    systemHead: string;
    committedSections: Record<string, string>;
    compactionAnchor: string;
    lastDeltaTurnId?: string | null;
    lastDeltaText?: string;
  }): void {
    const ts = this.nowIso;
    this.db
      .prepare(
        `INSERT INTO conversation_prompt_states
         (conversation_id, tenant_id, system_head, committed_sections_json, compaction_anchor, last_delta_turn_id, last_delta_text, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(conversation_id) DO UPDATE SET
           tenant_id = excluded.tenant_id,
           system_head = excluded.system_head,
           committed_sections_json = excluded.committed_sections_json,
           compaction_anchor = excluded.compaction_anchor,
           last_delta_turn_id = excluded.last_delta_turn_id,
           last_delta_text = excluded.last_delta_text,
           updated_at = excluded.updated_at`,
      )
      .run(
        input.conversationId,
        input.tenantId,
        input.systemHead,
        JSON.stringify(input.committedSections),
        input.compactionAnchor,
        input.lastDeltaTurnId ?? null,
        input.lastDeltaText ?? "",
        ts,
        ts,
      );
  }

  getTurnPromptContext(turnId: string, tenantId: string): string | null {
    const row = this.db
      .prepare(`SELECT content FROM turn_prompt_contexts WHERE turn_id = ? AND tenant_id = ?`)
      .get(turnId, tenantId) as { content?: string | null } | undefined;
    return row?.content ?? null;
  }

  getTurnPromptSystemDelta(turnId: string, tenantId: string): string | null {
    const row = this.db
      .prepare(`SELECT delta FROM turn_system_deltas WHERE turn_id = ? AND tenant_id = ?`)
      .get(turnId, tenantId) as { delta?: string | null } | undefined;
    return row?.delta ?? null;
  }

  /** Drop replayed system-delta additions after compaction rebuilt the system head. */
  clearConversationTurnSystemDeltas(conversationId: string, tenantId: string): number {
    return this.db
      .prepare(`DELETE FROM turn_system_deltas WHERE conversation_id = ? AND tenant_id = ?`)
      .run(conversationId, tenantId).changes;
  }

  getDialogueState(conversationId: string): { conversationId: string; summary: string; summaryTokens: number; lastSummarizedMessageId?: string; updatedAt: string } | null {
    const row = this.db.prepare(`SELECT * FROM dialogue_state WHERE conversation_id = ?`).get(conversationId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      conversationId: String(row.conversation_id),
      summary: String(row.summary ?? ""),
      summaryTokens: Number(row.summary_tokens ?? 0),
      ...(row.last_summarized_message_id ? { lastSummarizedMessageId: String(row.last_summarized_message_id) } : {}),
      updatedAt: String(row.updated_at),
    };
  }

  upsertDialogueState(input: { conversationId: string; summary: string; summaryTokens: number; lastSummarizedMessageId?: string }): void {
    this.db
      .prepare(
        `INSERT INTO dialogue_state (conversation_id, summary, summary_tokens, last_summarized_message_id, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(conversation_id) DO UPDATE SET summary = excluded.summary, summary_tokens = excluded.summary_tokens, last_summarized_message_id = excluded.last_summarized_message_id, updated_at = excluded.updated_at`,
      )
      .run(input.conversationId, input.summary, input.summaryTokens, input.lastSummarizedMessageId ?? null, this.nowIso);
  }

  getDialogueDecisionPlan(conversationId: string): unknown | null {
    const row = this.db.prepare(`SELECT decision_plan_json FROM dialogue_state WHERE conversation_id = ?`).get(conversationId) as { decision_plan_json?: string | null } | undefined;
    if (!row?.decision_plan_json) return null;
    try {
      return JSON.parse(row.decision_plan_json) as unknown;
    } catch {
      return null;
    }
  }

  saveDialogueDecisionPlan(conversationId: string, plan: unknown): void {
    const json = JSON.stringify(plan);
    this.db
      .prepare(
        `INSERT INTO dialogue_state (conversation_id, summary, summary_tokens, decision_plan_json, updated_at)
         VALUES (?, '', 0, ?, ?)
         ON CONFLICT(conversation_id) DO UPDATE SET decision_plan_json = excluded.decision_plan_json, updated_at = excluded.updated_at`,
      )
      .run(conversationId, json, this.nowIso);
  }

  getDailyTokenBudget(userId: string): number {
    const row = this.db.prepare(`SELECT daily_token_budget FROM user_settings WHERE user_id = ?`).get(userId) as { daily_token_budget?: number | null } | undefined;
    const value = Number(row?.daily_token_budget ?? 0);
    return Number.isFinite(value) && value > 0 ? value : 0;
  }

  cleanupRetention(options: {
    now?: Date;
    turnEventsDays?: number;
    auditDays?: number;
    usageDays?: number;
    jobsDays?: number;
    notificationsDays?: number;
    messagesDays?: number;
    conversationEventsDays?: number;
    turnsDays?: number;
    attachmentsDays?: number;
  } = {}): {
    turnEvents: number;
    auditEvents: number;
    providerUsage: number;
    backgroundJobs: number;
    notifications: number;
    oauthStates: number;
    voiceAssets: number;
    messages: number;
    conversationEvents: number;
    turns: number;
    attachments: number;
    promptContexts: number;
    toolPacks: number;
  } {
    const now = options.now ?? this.now();
    const nowIso = now.toISOString();
    const envDays = (name: string, fallback: number): number => {
      const raw = process.env[name];
      if (raw === undefined || raw.trim() === "") return fallback;
      const parsed = Number(raw);
      if (!Number.isFinite(parsed)) return fallback;
      return parsed <= 0 ? 0 : parsed;
    };
    const cutoff = (days: number): string => new Date(now.getTime() - days * 86_400_000).toISOString();
    const turnEventsDays = options.turnEventsDays ?? envDays("GRIHA_RETENTION_TURN_EVENTS_DAYS", 30);
    const auditDays = options.auditDays ?? envDays("GRIHA_RETENTION_AUDIT_DAYS", 90);
    const usageDays = options.usageDays ?? envDays("GRIHA_RETENTION_USAGE_DAYS", 180);
    const jobsDays = options.jobsDays ?? envDays("GRIHA_RETENTION_JOBS_DAYS", 30);
    const notificationsDays = options.notificationsDays ?? envDays("GRIHA_RETENTION_NOTIFICATIONS_DAYS", 30);
    // R-24: conservative defaults for user data; 0/negative disables the category.
    const messagesDays = options.messagesDays ?? envDays("GRIHA_RETENTION_MESSAGES_DAYS", 365);
    const conversationEventsDays = options.conversationEventsDays ?? envDays("GRIHA_RETENTION_CONVERSATION_EVENTS_DAYS", 30);
    const turnsDays = options.turnsDays ?? envDays("GRIHA_RETENTION_TURNS_DAYS", 90);
    const attachmentsDays = options.attachmentsDays ?? envDays("GRIHA_RETENTION_ATTACHMENTS_DAYS", messagesDays);
    // Expired voice assets: rows are removed and their files unlinked (best-effort).
    const expiredVoice = this.db
      .prepare(`SELECT id, path FROM voice_assets WHERE expires_at IS NOT NULL AND expires_at < ?`)
      .all(nowIso) as Array<{ id?: string; path?: string }>;
    let expiredAttachments: Array<{ id?: string; path?: string }> = [];
    const tx = this.db.transaction(() => {
      const turnEvents = turnEventsDays > 0
        ? this.db
            .prepare(
              `DELETE FROM turn_events WHERE created_at < ? AND turn_id IN (SELECT id FROM turns WHERE status IN ('completed','failed','cancelled'))`,
            )
            .run(cutoff(turnEventsDays)).changes
        : 0;
      // EVR-01: remember the hash of the head we are about to delete so the surviving
      // chain still verifies from the anchor. Same transaction as the DELETE.
      const auditAnchorBefore = auditDays > 0
        ? (this.db
            .prepare(`SELECT row_hash FROM audit_events WHERE created_at < ? AND row_hash IS NOT NULL AND row_hash != '' ORDER BY id DESC LIMIT 1`)
            .get(cutoff(auditDays)) as { row_hash?: string } | undefined)?.row_hash
        : undefined;
      const auditEvents = auditDays > 0 ? this.db.prepare(`DELETE FROM audit_events WHERE created_at < ?`).run(cutoff(auditDays)).changes : 0;
      if (auditAnchorBefore) this.setAuditChainAnchor(auditAnchorBefore);
      if (auditEvents > 0) {
        // EVR-01/EVR-04: keep the head pointer on the last surviving hashed row (or clear it
        // when retention removed the whole chain), otherwise verifyAuditChain reports a missing tail.
        const survivingHead = this.db
          .prepare(`SELECT id, row_hash, tenant_id FROM audit_events WHERE row_hash IS NOT NULL AND row_hash != '' ORDER BY id DESC LIMIT 1`)
          .get() as { id?: number; row_hash?: string; tenant_id?: string | null } | undefined;
        if (survivingHead && survivingHead.row_hash) {
          this.setAuditChainHead({
            id: Number(survivingHead.id),
            rowHash: String(survivingHead.row_hash),
            tenantId: survivingHead.tenant_id ? String(survivingHead.tenant_id) : null,
          });
        } else {
          // V4-04 / D16(A): цепочка очищена полностью — начинаем новую эпоху:
          // сбрасываем anchor и head, поколение (audit.chain.generation) увеличиваем.
          this.db.prepare(`DELETE FROM schema_meta WHERE key IN ('audit.chain.head', 'audit.chain.anchor')`).run();
          const generationRow = this.db
            .prepare(`SELECT value FROM schema_meta WHERE key = 'audit.chain.generation'`)
            .get() as { value?: string } | undefined;
          const nextGeneration = (Number(generationRow?.value ?? 0) || 0) + 1;
          this.db
            .prepare(
              `INSERT INTO schema_meta (key, value, updated_at) VALUES ('audit.chain.generation', ?, ?)
               ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
            )
            .run(String(nextGeneration), this.nowIso);
        }
      }
      const providerUsage = usageDays > 0 ? this.db.prepare(`DELETE FROM provider_usage WHERE created_at < ?`).run(cutoff(usageDays)).changes : 0;
      const backgroundJobs = jobsDays > 0
        ? this.db
            .prepare(`DELETE FROM background_jobs WHERE created_at < ? AND status IN ('completed','failed','cancelled')`)
            .run(cutoff(jobsDays)).changes
        : 0;
      const notifications = notificationsDays > 0
        ? this.db
            .prepare(`DELETE FROM notifications WHERE created_at < ? AND status IN ('delivered','failed','cancelled')`)
            .run(cutoff(notificationsDays)).changes
        : 0;
      const oauthStates = this.db.prepare(`DELETE FROM oauth_states WHERE expires_at < ?`).run(nowIso).changes;
      const voiceAssets = expiredVoice.length;
      if (voiceAssets > 0) {
        this.db.prepare(`DELETE FROM voice_assets WHERE expires_at IS NOT NULL AND expires_at < ?`).run(nowIso);
      }
      const messages = messagesDays > 0
        ? this.db.prepare(`DELETE FROM messages WHERE created_at < ?`).run(cutoff(messagesDays)).changes
        : 0;
      const conversationEvents = conversationEventsDays > 0
        ? this.db.prepare(`DELETE FROM conversation_events WHERE created_at < ?`).run(cutoff(conversationEventsDays)).changes
        : 0;
      const turns = turnsDays > 0
        ? this.db
            .prepare(`DELETE FROM turns WHERE created_at < ? AND status IN ('completed','failed','cancelled','interrupted')`)
            .run(cutoff(turnsDays)).changes
        : 0;
      const promptContexts =
        (messagesDays > 0
          ? this.db.prepare(`DELETE FROM turn_prompt_contexts WHERE created_at < ?`).run(cutoff(messagesDays)).changes
          : 0) +
        this.db.prepare(`DELETE FROM turn_prompt_contexts WHERE turn_id NOT IN (SELECT id FROM turns)`).run().changes;
      this.db.prepare(`DELETE FROM turn_system_deltas WHERE turn_id NOT IN (SELECT id FROM turns)`).run();
      if (messagesDays > 0) this.db.prepare(`DELETE FROM turn_system_deltas WHERE created_at < ?`).run(cutoff(messagesDays));
      const toolPacks = this.db
        .prepare(`DELETE FROM conversation_tool_packs WHERE conversation_id NOT IN (SELECT id FROM conversations)`)
        .run().changes;
      const promptStates = this.db
        .prepare(`DELETE FROM conversation_prompt_states WHERE conversation_id NOT IN (SELECT id FROM conversations)`)
        .run().changes;
      const attachmentsCutoff = cutoff(attachmentsDays > 0 ? attachmentsDays : 1);
      expiredAttachments = this.db
        .prepare(
          `SELECT id, path FROM attachments
           WHERE (message_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.id = attachments.message_id))
              OR (? > 0 AND COALESCE(expires_at, created_at) < ? AND (message_id IS NULL OR NOT EXISTS (SELECT 1 FROM messages m WHERE m.id = attachments.message_id)))
              OR (expires_at IS NOT NULL AND expires_at < ?)`,
        )
        .all(attachmentsDays, attachmentsCutoff, nowIso) as Array<{ id?: string; path?: string }>;
      const attachments = expiredAttachments.length > 0
        ? this.db
            .prepare(
              `DELETE FROM attachments
               WHERE (message_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.id = attachments.message_id))
                  OR (? > 0 AND COALESCE(expires_at, created_at) < ? AND (message_id IS NULL OR NOT EXISTS (SELECT 1 FROM messages m WHERE m.id = attachments.message_id)))
                  OR (expires_at IS NOT NULL AND expires_at < ?)`,
            )
            .run(attachmentsDays, attachmentsCutoff, nowIso).changes
        : 0;
      return { turnEvents, auditEvents, providerUsage, backgroundJobs, notifications, oauthStates, voiceAssets, messages, conversationEvents, turns, attachments, promptContexts, toolPacks };
    });
    const result = tx();
    for (const asset of expiredVoice) {
      if (!asset.path) continue;
      try {
        fs.rmSync(asset.path, { force: true });
      } catch {
        /* file may already be gone */
      }
    }
    for (const attachment of expiredAttachments) {
      if (!attachment.path) continue;
      try {
        fs.rmSync(attachment.path, { force: true });
        fs.rmSync(`${attachment.path}.thumb.jpg`, { force: true });
        const dir = path.dirname(attachment.path);
        const prefix = `${path.basename(attachment.path)}.page-`;
        for (const name of fs.readdirSync(dir)) {
          if (name.startsWith(prefix)) fs.rmSync(path.join(dir, name), { force: true });
        }
      } catch {
        /* file may already be gone */
      }
    }
    return result;
  }

  /** R-24: truncate the WAL after retention runs (keeps the -wal file from growing forever). */
  checkpointWal(): void {
    try {
      this.db.pragma("wal_checkpoint(TRUNCATE)");
    } catch {
      /* busy readers can block truncation; next run retries */
    }
  }

  /**
   * R-09: employees get a bounded daily token budget by default
   * (GRIHA_DEFAULT_EMPLOYEE_DAILY_TOKENS, default 20 000). 0 still means
   * "no limit", but only owner/admin keep that default.
   */
  private applyDefaultEmployeeBudget(userId: string, role: string): void {
    if (role !== "employee") return;
    const raw = Number(process.env.GRIHA_DEFAULT_EMPLOYEE_DAILY_TOKENS ?? "");
    const budget = Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 20_000;
    this.setDailyTokenBudget(userId, budget);
  }

  setDailyTokenBudget(userId: string, budget: number): void {
    this.db
      .prepare(`INSERT INTO user_settings (user_id, permission_mode, daily_token_budget, updated_at) VALUES (?, 'default', ?, ?) ON CONFLICT(user_id) DO UPDATE SET daily_token_budget = excluded.daily_token_budget, updated_at = excluded.updated_at`)
      .run(userId, Math.max(0, Math.floor(budget)), this.nowIso);
  }

  listHostWorkspaces(tenantId: string, userId: string): Array<{ id: string; tenantId: string; userId: string; name: string; path: string; repoUrl?: string; baseSha?: string; status: string; createdAt: string; updatedAt: string }> {
    const rows = this.db.prepare(`SELECT * FROM host_workspaces WHERE tenant_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT 100`).all(tenantId, userId) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.id),
      tenantId: String(row.tenant_id),
      userId: String(row.user_id),
      name: String(row.name),
      path: String(row.path),
      ...(row.repo_url ? { repoUrl: String(row.repo_url) } : {}),
      ...(row.base_sha ? { baseSha: String(row.base_sha) } : {}),
      status: String(row.status),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    }));
  }

  createHostWorkspace(input: { id?: string; tenantId: string; userId: string; name: string; path: string; repoUrl?: string; baseSha?: string }): { id: string; name: string; path: string; status: string; createdAt: string } {
    const id = input.id ?? shortId("wsp");
    const ts = this.nowIso;
    this.db.prepare(`INSERT INTO host_workspaces (id, tenant_id, user_id, name, path, repo_url, base_sha, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`).run(id, input.tenantId, input.userId, input.name, input.path, input.repoUrl ?? null, input.baseSha ?? null, ts, ts);
    return { id, name: input.name, path: input.path, status: "active", createdAt: ts };
  }

  getHostWorkspace(id: string, tenantId: string): { id: string; tenantId: string; userId: string; name: string; path: string; status: string } | null {
    const row = this.db.prepare(`SELECT * FROM host_workspaces WHERE id = ? AND tenant_id = ?`).get(id, tenantId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return { id: String(row.id), tenantId: String(row.tenant_id), userId: String(row.user_id), name: String(row.name), path: String(row.path), status: String(row.status) };
  }

  recordContextCompaction(input: { tenantId: string; userId?: string; conversationId: string; turnId?: string; strategy: string; reason: string; beforeTokens: number; afterTokens: number; summary: Record<string, unknown> }): { id: string; createdAt: string } {
    const id = shortId("cmp");
    const ts = this.nowIso;
    this.db.prepare(`INSERT INTO context_compactions (id, tenant_id, user_id, conversation_id, turn_id, strategy, reason, before_tokens, after_tokens, summary_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, input.tenantId, input.userId ?? null, input.conversationId, input.turnId ?? null, input.strategy, input.reason, input.beforeTokens, input.afterTokens, JSON.stringify(input.summary), ts);
    return { id, createdAt: ts };
  }

  listContextCompactions(tenantId: string, conversationId: string, limit = 20): Array<Record<string, unknown>> {
    return this.db.prepare(`SELECT * FROM context_compactions WHERE tenant_id = ? AND conversation_id = ? ORDER BY created_at DESC LIMIT ?`).all(tenantId, conversationId, Math.min(100, Math.max(1, limit))) as Array<Record<string, unknown>>;
  }

  bindConversationWorkspace(input: { conversationId: string; tenantId: string; workspaceId: string; userId: string }): void {
    this.db.prepare(`INSERT INTO conversation_workspace_bindings (conversation_id, tenant_id, workspace_id, updated_by, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(conversation_id) DO UPDATE SET workspace_id = excluded.workspace_id, updated_by = excluded.updated_by, updated_at = excluded.updated_at`).run(input.conversationId, input.tenantId, input.workspaceId, input.userId, this.nowIso);
  }

  getConversationWorkspace(conversationId: string, tenantId: string): { workspaceId: string } | null {
    const row = this.db.prepare(`SELECT workspace_id FROM conversation_workspace_bindings WHERE conversation_id = ? AND tenant_id = ?`).get(conversationId, tenantId) as { workspace_id?: string } | undefined;
    return row?.workspace_id ? { workspaceId: row.workspace_id } : null;
  }

  saveWorkspaceRepoMap(input: { workspaceId: string; tenantId: string; rootHash: string; budgetTokens: number; mapText: string; files: string[]; expiresAt?: string }): void {
    const ts = this.nowIso;
    this.db.prepare(`INSERT INTO workspace_repo_maps (workspace_id, tenant_id, root_hash, budget_tokens, map_text, files_json, generated_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(workspace_id) DO UPDATE SET root_hash = excluded.root_hash, budget_tokens = excluded.budget_tokens, map_text = excluded.map_text, files_json = excluded.files_json, generated_at = excluded.generated_at, expires_at = excluded.expires_at`).run(input.workspaceId, input.tenantId, input.rootHash, input.budgetTokens, input.mapText, JSON.stringify(input.files), ts, input.expiresAt ?? null);
  }

  getWorkspaceRepoMap(workspaceId: string, tenantId: string): { workspaceId: string; rootHash: string; budgetTokens: number; mapText: string; files: string[]; generatedAt: string; expiresAt?: string } | null {
    const row = this.db.prepare(`SELECT * FROM workspace_repo_maps WHERE workspace_id = ? AND tenant_id = ?`).get(workspaceId, tenantId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      workspaceId: String(row.workspace_id),
      rootHash: String(row.root_hash),
      budgetTokens: Number(row.budget_tokens ?? 0),
      mapText: String(row.map_text ?? ""),
      files: parseJson<string[]>(String(row.files_json ?? "[]"), []),
      generatedAt: String(row.generated_at),
      ...(row.expires_at ? { expiresAt: String(row.expires_at) } : {}),
    };
  }

  listWorkspaceContextPins(tenantId: string, workspaceId: string): Array<{ id: string; path: string; mode: string; label?: string }> {
    const rows = this.db.prepare(`SELECT * FROM workspace_context_pins WHERE tenant_id = ? AND workspace_id = ? ORDER BY created_at ASC`).all(tenantId, workspaceId) as Array<Record<string, unknown>>;
    return rows.map((row) => ({ id: String(row.id), path: String(row.path), mode: String(row.mode), ...(row.label ? { label: String(row.label) } : {}) }));
  }

  upsertWorkspaceContextPin(input: { tenantId: string; workspaceId: string; path: string; mode: "read_only" | "editable"; label?: string; userId: string }): { id: string } {
    const existing = this.db.prepare(`SELECT id FROM workspace_context_pins WHERE tenant_id = ? AND workspace_id = ? AND path = ?`).get(input.tenantId, input.workspaceId, input.path) as { id?: string } | undefined;
    if (existing?.id) {
      this.db.prepare(`UPDATE workspace_context_pins SET mode = ?, label = ? WHERE id = ?`).run(input.mode, input.label ?? null, existing.id);
      return { id: existing.id };
    }
    const id = shortId("wpin");
    this.db.prepare(`INSERT INTO workspace_context_pins (id, tenant_id, workspace_id, path, mode, label, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(id, input.tenantId, input.workspaceId, input.path, input.mode, input.label ?? null, input.userId, this.nowIso);
    return { id };
  }

  deleteWorkspaceContextPin(id: string, tenantId: string): boolean {
    return this.db.prepare(`DELETE FROM workspace_context_pins WHERE id = ? AND tenant_id = ?`).run(id, tenantId).changes > 0;
  }

  getWorkspaceVerifyConfig(workspaceId: string, tenantId: string): { lint: string[]; test: string[]; timeoutMs: number; enabled: boolean } | null {
    const row = this.db.prepare(`SELECT * FROM workspace_verify_configs WHERE workspace_id = ? AND tenant_id = ?`).get(workspaceId, tenantId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return { lint: parseJson<string[]>(String(row.lint_json ?? "[]"), []), test: parseJson<string[]>(String(row.test_json ?? "[]"), []), timeoutMs: Number(row.timeout_ms ?? 60_000), enabled: Number(row.enabled ?? 1) === 1 };
  }

  upsertWorkspaceVerifyConfig(input: { workspaceId: string; tenantId: string; lint: string[]; test: string[]; timeoutMs?: number; enabled?: boolean }): void {
    this.db.prepare(`INSERT INTO workspace_verify_configs (workspace_id, tenant_id, lint_json, test_json, timeout_ms, enabled, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(workspace_id) DO UPDATE SET lint_json = excluded.lint_json, test_json = excluded.test_json, timeout_ms = excluded.timeout_ms, enabled = excluded.enabled, updated_at = excluded.updated_at`).run(input.workspaceId, input.tenantId, JSON.stringify(input.lint), JSON.stringify(input.test), input.timeoutMs ?? 60_000, input.enabled === false ? 0 : 1, this.nowIso);
  }

  getConversationDeferredGroups(conversationId: string, tenantId: string): string[] {
    const row = this.db.prepare(`SELECT deferred_json FROM conversation_tool_packs WHERE conversation_id = ? AND tenant_id = ?`).get(conversationId, tenantId) as { deferred_json?: string } | undefined;
    return row ? parseJson<string[]>(String(row.deferred_json ?? "[]"), []) : [];
  }

  setConversationDeferredGroups(input: { conversationId: string; tenantId: string; groups: string[] }): void {
    const existing = this.db.prepare(`SELECT conversation_id FROM conversation_tool_packs WHERE conversation_id = ? AND tenant_id = ?`).get(input.conversationId, input.tenantId);
    if (existing) {
      this.db.prepare(`UPDATE conversation_tool_packs SET deferred_json = ?, updated_at = ? WHERE conversation_id = ? AND tenant_id = ?`).run(JSON.stringify(input.groups), this.nowIso, input.conversationId, input.tenantId);
    } else {
      this.db.prepare(`INSERT INTO conversation_tool_packs (conversation_id, tenant_id, packs_json, tools_json, deferred_json, updated_at) VALUES (?, ?, '[]', '[]', ?, ?)`).run(input.conversationId, input.tenantId, JSON.stringify(input.groups), this.nowIso);
    }
  }

  requeueTurnForRetry(turnId: string, delayMs = 0): boolean {
    const nextAttempt = new Date(this.now().getTime() + Math.max(0, delayMs)).toISOString();
    const info = this.db.prepare(`UPDATE turns SET status = 'queued', lease_until = NULL, worker_id = NULL, next_attempt_at = ?, started_at = NULL WHERE id = ? AND status = 'running'`).run(nextAttempt, turnId);
    return info.changes > 0;
  }

  // ---------- W2: workspace checkpoints ----------
  createWorkspaceCheckpoint(input: { tenantId: string; userId: string; conversationId?: string; turnId?: string; workspaceId: string; kind?: string; gitRef: string; indexScratch?: string; manifest: string[]; taskSnapshot?: Record<string, unknown>; sizeBytes?: number; expiresAt?: string }): { id: string; createdAt: string; gitRef: string } {
    const id = shortId("wcp");
    const ts = this.nowIso;
    this.db.prepare(`INSERT INTO workspace_checkpoints (id, tenant_id, user_id, conversation_id, turn_id, workspace_id, kind, git_ref, index_scratch, manifest_json, task_snapshot_json, file_count, size_bytes, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, input.tenantId, input.userId, input.conversationId ?? null, input.turnId ?? null, input.workspaceId, input.kind ?? "files", input.gitRef, input.indexScratch ?? null, JSON.stringify(input.manifest), input.taskSnapshot ? JSON.stringify(input.taskSnapshot) : null, input.manifest.length, input.sizeBytes ?? 0, ts, input.expiresAt ?? null);
    return { id, createdAt: ts, gitRef: input.gitRef };
  }

  listWorkspaceCheckpoints(tenantId: string, filter: { workspaceId?: string; conversationId?: string; limit?: number } = {}): Array<Record<string, unknown>> {
    const where = ["tenant_id = ?"];
    const params: unknown[] = [tenantId];
    if (filter.workspaceId) { where.push("workspace_id = ?"); params.push(filter.workspaceId); }
    if (filter.conversationId) { where.push("conversation_id = ?"); params.push(filter.conversationId); }
    const limit = Math.min(200, Math.max(1, filter.limit ?? 50));
    return this.db.prepare(`SELECT * FROM workspace_checkpoints WHERE ${where.join(" AND ")} ORDER BY created_at DESC LIMIT ?`).all(...params, limit) as Array<Record<string, unknown>>;
  }

  getWorkspaceCheckpoint(id: string, tenantId: string): Record<string, unknown> | null {
    const row = this.db.prepare(`SELECT * FROM workspace_checkpoints WHERE id = ? AND tenant_id = ?`).get(id, tenantId) as Record<string, unknown> | undefined;
    return row ?? null;
  }

  recordWorkspaceRestore(input: { tenantId: string; userId: string; checkpointId: string; mode: string; status: string; filesRestored?: number; error?: string }): { id: string; createdAt: string } {
    const id = shortId("wrs");
    const ts = this.nowIso;
    this.db.prepare(`INSERT INTO workspace_restores (id, tenant_id, user_id, checkpoint_id, mode, status, files_restored, error, created_at, finished_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, input.tenantId, input.userId, input.checkpointId, input.mode, input.status, input.filesRestored ?? 0, input.error ?? null, ts, input.status === "done" || input.status === "failed" ? ts : null);
    return { id, createdAt: ts };
  }

  // ---------- W2: plans and agent profiles ----------
  createPlanArtifact(input: { tenantId: string; userId: string; conversationId: string; turnId?: string; title: string; goal: string; status?: string; steps?: unknown[]; risks?: unknown[]; approvalId?: string }): Record<string, unknown> {
    const id = shortId("plan");
    const ts = this.nowIso;
    this.db.prepare(`INSERT INTO plan_artifacts (id, tenant_id, user_id, conversation_id, turn_id, title, goal, status, steps_json, risks_json, approval_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, input.tenantId, input.userId, input.conversationId, input.turnId ?? null, input.title, input.goal, input.status ?? "pending_approval", JSON.stringify(input.steps ?? []), JSON.stringify(input.risks ?? []), input.approvalId ?? null, ts, ts);
    return this.getPlanArtifact(id, input.tenantId)!;
  }

  getPlanArtifact(id: string, tenantId: string): Record<string, unknown> | null {
    const row = this.db.prepare(`SELECT * FROM plan_artifacts WHERE id = ? AND tenant_id = ?`).get(id, tenantId) as Record<string, unknown> | undefined;
    return row ?? null;
  }

  listPlanArtifacts(tenantId: string, conversationId?: string, limit = 50): Array<Record<string, unknown>> {
    const rows = (conversationId
      ? this.db.prepare(`SELECT * FROM plan_artifacts WHERE tenant_id = ? AND conversation_id = ? ORDER BY created_at DESC LIMIT ?`).all(tenantId, conversationId, limit)
      : this.db.prepare(`SELECT * FROM plan_artifacts WHERE tenant_id = ? ORDER BY created_at DESC LIMIT ?`).all(tenantId, limit)) as Array<Record<string, unknown>>;
    return rows;
  }

  updatePlanStatus(id: string, tenantId: string, status: string, input: { approvedBy?: string; approvalId?: string; steps?: unknown[] } = {}): Record<string, unknown> | null {
    const current = this.getPlanArtifact(id, tenantId);
    if (!current) return null;
    const ts = this.nowIso;
    this.db.prepare(`UPDATE plan_artifacts SET status = ?, approved_by = COALESCE(?, approved_by), approved_at = CASE WHEN ? = 'approved' THEN ? ELSE approved_at END, approval_id = COALESCE(?, approval_id), steps_json = COALESCE(?, steps_json), updated_at = ? WHERE id = ? AND tenant_id = ?`).run(status, input.approvedBy ?? null, status, ts, input.approvalId ?? null, input.steps ? JSON.stringify(input.steps) : null, ts, id, tenantId);
    return this.getPlanArtifact(id, tenantId);
  }

  createAgentProfile(input: { tenantId: string; createdBy: string; spaceId?: string; roomId?: string; name: string; description?: string; instructions: string; modelRole?: string; allowedTools?: string[]; maxTurns?: number; maxBudgetUsd?: number; enabled?: boolean }): Record<string, unknown> {
    const id = shortId("agp");
    const ts = this.nowIso;
    this.db.prepare(`INSERT INTO agent_profiles (id, tenant_id, space_id, room_id, name, description, instructions, model_role, allowed_tools_json, max_turns, max_budget_usd, enabled, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, input.tenantId, input.spaceId ?? null, input.roomId ?? null, input.name, input.description ?? null, input.instructions, input.modelRole ?? "main", input.allowedTools ? JSON.stringify(input.allowedTools) : null, input.maxTurns ?? null, input.maxBudgetUsd ?? null, input.enabled === false ? 0 : 1, input.createdBy, ts, ts);
    return this.getAgentProfile(id, input.tenantId)!;
  }

  getAgentProfile(id: string, tenantId: string): Record<string, unknown> | null {
    const row = this.db.prepare(`SELECT * FROM agent_profiles WHERE id = ? AND tenant_id = ?`).get(id, tenantId) as Record<string, unknown> | undefined;
    return row ?? null;
  }

  listAgentProfiles(tenantId: string, filter: { roomId?: string; spaceId?: string } = {}): Array<Record<string, unknown>> {
    const where = ["tenant_id = ?"];
    const params: unknown[] = [tenantId];
    if (filter.roomId) { where.push("(room_id = ? OR room_id IS NULL)"); params.push(filter.roomId); }
    if (filter.spaceId) { where.push("(space_id = ? OR space_id IS NULL)"); params.push(filter.spaceId); }
    return this.db.prepare(`SELECT * FROM agent_profiles WHERE ${where.join(" AND ")} ORDER BY updated_at DESC LIMIT 100`).all(...params) as Array<Record<string, unknown>>;
  }

  // ---------- W2: eval runs ----------
  createEvalRun(input: { tenantId: string; userId: string; suite: string; commitSha?: string; model?: string }): { id: string; startedAt: string } {
    const id = shortId("evr");
    const ts = this.nowIso;
    this.db.prepare(`INSERT INTO eval_runs (id, tenant_id, user_id, suite, status, commit_sha, model, started_at) VALUES (?, ?, ?, ?, 'running', ?, ?, ?)`).run(id, input.tenantId, input.userId, input.suite, input.commitSha ?? null, input.model ?? null, ts);
    return { id, startedAt: ts };
  }

  addEvalResult(input: { runId: string; caseId: string; category?: string; status: string; score?: number; details?: Record<string, unknown> }): void {
    this.db.prepare(`INSERT INTO eval_results (run_id, case_id, category, status, score, details_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`).run(input.runId, input.caseId, input.category ?? null, input.status, input.score ?? null, JSON.stringify(input.details ?? {}), this.nowIso);
  }

  finishEvalRun(id: string, input: { status: string; metrics: Record<string, unknown>; costUsd?: number; error?: string }): Record<string, unknown> | null {
    const ts = this.nowIso;
    this.db.prepare(`UPDATE eval_runs SET status = ?, metrics_json = ?, cost_usd = ?, error = ?, finished_at = ? WHERE id = ?`).run(input.status, JSON.stringify(input.metrics), input.costUsd ?? 0, input.error ?? null, ts, id);
    return this.getEvalRun(id);
  }

  getEvalRun(id: string): Record<string, unknown> | null {
    const row = this.db.prepare(`SELECT * FROM eval_runs WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
    return row ?? null;
  }

  listEvalRuns(tenantId: string, limit = 50): Array<Record<string, unknown>> {
    return this.db.prepare(`SELECT * FROM eval_runs WHERE tenant_id = ? ORDER BY started_at DESC LIMIT ?`).all(tenantId, Math.min(200, Math.max(1, limit))) as Array<Record<string, unknown>>;
  }

  listEvalResults(runId: string): Array<Record<string, unknown>> {
    return this.db.prepare(`SELECT * FROM eval_results WHERE run_id = ? ORDER BY id ASC`).all(runId) as Array<Record<string, unknown>>;
  }

  // ---------- W8: worktree kanban / watch / QA ----------
  createWorkspaceTask(input: { tenantId: string; userId: string; workspaceId: string; title: string; description?: string; dependsOn?: string[]; worktreePath?: string; branch?: string; agentProfileId?: string }): Record<string, unknown> {
    const id = shortId("ktask");
    const ts = this.nowIso;
    this.db.prepare(`INSERT INTO workspace_tasks (id, tenant_id, user_id, workspace_id, title, description, depends_on_json, worktree_path, branch, agent_profile_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, input.tenantId, input.userId, input.workspaceId, input.title, input.description ?? null, JSON.stringify(input.dependsOn ?? []), input.worktreePath ?? null, input.branch ?? null, input.agentProfileId ?? null, ts, ts);
    return this.db.prepare(`SELECT * FROM workspace_tasks WHERE id = ?`).get(id) as Record<string, unknown>;
  }

  getWorkspaceTask(id: string, tenantId: string): Record<string, unknown> | null {
    return (this.db.prepare(`SELECT * FROM workspace_tasks WHERE id = ? AND tenant_id = ?`).get(id, tenantId) as Record<string, unknown> | undefined) ?? null;
  }

  listWorkspaceTasks(tenantId: string, workspaceId: string): Array<Record<string, unknown>> {
    return this.db.prepare(`SELECT * FROM workspace_tasks WHERE tenant_id = ? AND workspace_id = ? ORDER BY created_at ASC`).all(tenantId, workspaceId) as Array<Record<string, unknown>>;
  }

  updateWorkspaceTask(id: string, tenantId: string, patch: { status?: string; commitSha?: string; prUrl?: string }): boolean {
    return this.db.prepare(`UPDATE workspace_tasks SET status = COALESCE(?, status), commit_sha = COALESCE(?, commit_sha), pr_url = COALESCE(?, pr_url), updated_at = ? WHERE id = ? AND tenant_id = ?`).run(patch.status ?? null, patch.commitSha ?? null, patch.prUrl ?? null, this.nowIso, id, tenantId).changes > 0;
  }

  createWatchRule(input: { tenantId: string; userId: string; workspaceId: string; pathGlob?: string; marker?: string; debounceMs?: number; conversationId?: string }): Record<string, unknown> {
    const id = shortId("watch");
    this.db.prepare(`INSERT INTO watch_rules (id, tenant_id, user_id, workspace_id, path_glob, marker, debounce_ms, conversation_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, input.tenantId, input.userId, input.workspaceId, input.pathGlob ?? "**/*", input.marker ?? "AI!", input.debounceMs ?? 500, input.conversationId ?? null, this.nowIso);
    return this.db.prepare(`SELECT * FROM watch_rules WHERE id = ?`).get(id) as Record<string, unknown>;
  }

  listWatchRules(tenantId: string, workspaceId?: string): Array<Record<string, unknown>> {
    return (workspaceId
      ? this.db.prepare(`SELECT * FROM watch_rules WHERE tenant_id = ? AND workspace_id = ? AND enabled = 1 ORDER BY created_at ASC`).all(tenantId, workspaceId)
      : this.db.prepare(`SELECT * FROM watch_rules WHERE tenant_id = ? ORDER BY created_at DESC`).all(tenantId)) as Array<Record<string, unknown>>;
  }

  deleteWatchRule(id: string, tenantId: string): boolean {
    return this.db.prepare(`DELETE FROM watch_rules WHERE id = ? AND tenant_id = ?`).run(id, tenantId).changes > 0;
  }

  createQaRun(input: { tenantId: string; userId: string; skill?: string; target: string; args?: Record<string, unknown>; approvalId?: string }): Record<string, unknown> {
    const id = shortId("qa");
    this.db.prepare(`INSERT INTO qa_runs (id, tenant_id, user_id, skill, target, args_json, approval_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(id, input.tenantId, input.userId, input.skill ?? "qa", input.target, JSON.stringify(input.args ?? {}), input.approvalId ?? null, this.nowIso);
    return this.db.prepare(`SELECT * FROM qa_runs WHERE id = ?`).get(id) as Record<string, unknown>;
  }

  finishQaRun(id: string, tenantId: string, input: { status: string; result?: unknown; artifacts?: unknown[]; error?: string }): boolean {
    return this.db.prepare(`UPDATE qa_runs SET status = ?, result_json = ?, artifacts_json = ?, error_message = ?, finished_at = ? WHERE id = ? AND tenant_id = ?`).run(input.status, input.result === undefined ? null : JSON.stringify(input.result), JSON.stringify(input.artifacts ?? []), input.error ?? null, this.nowIso, id, tenantId).changes > 0;
  }

  getQaRun(id: string, tenantId: string): Record<string, unknown> | null {
    return (this.db.prepare(`SELECT * FROM qa_runs WHERE id = ? AND tenant_id = ?`).get(id, tenantId) as Record<string, unknown> | undefined) ?? null;
  }

  listQaRuns(tenantId: string, limit = 50): Array<Record<string, unknown>> {
    return this.db.prepare(`SELECT * FROM qa_runs WHERE tenant_id = ? ORDER BY created_at DESC LIMIT ?`).all(tenantId, Math.min(200, Math.max(1, limit))) as Array<Record<string, unknown>>;
  }

  // ---------- W7: connector channel bindings + episodic memory ----------
  upsertConnectorThread(input: { tenantId: string; channel: string; externalThreadId: string; conversationId: string }): Record<string, unknown> {
    const existing = this.db.prepare(`SELECT id FROM connector_threads WHERE tenant_id = ? AND channel = ? AND external_thread_id = ?`).get(input.tenantId, input.channel, input.externalThreadId) as { id?: string } | undefined;
    const id = existing?.id ?? shortId("cthr");
    if (existing) this.db.prepare(`UPDATE connector_threads SET conversation_id = ?, updated_at = ? WHERE id = ?`).run(input.conversationId, this.nowIso, id);
    else this.db.prepare(`INSERT INTO connector_threads (id, tenant_id, channel, external_thread_id, conversation_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`).run(id, input.tenantId, input.channel, input.externalThreadId, input.conversationId, this.nowIso, this.nowIso);
    return this.db.prepare(`SELECT * FROM connector_threads WHERE id = ?`).get(id) as Record<string, unknown>;
  }

  getConnectorThread(tenantId: string, channel: string, externalThreadId: string): Record<string, unknown> | null {
    return (this.db.prepare(`SELECT * FROM connector_threads WHERE tenant_id = ? AND channel = ? AND external_thread_id = ?`).get(tenantId, channel, externalThreadId) as Record<string, unknown> | undefined) ?? null;
  }

  upsertConnectorSenderRule(input: { tenantId: string; channel: string; externalUserId: string; action: "allow" | "deny" }): Record<string, unknown> {
    const id = shortId("csr");
    this.db.prepare(`INSERT INTO connector_sender_rules (id, tenant_id, channel, external_user_id, action, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(tenant_id, channel, external_user_id) DO UPDATE SET action = excluded.action`).run(id, input.tenantId, input.channel, input.externalUserId, input.action, this.nowIso);
    return this.db.prepare(`SELECT * FROM connector_sender_rules WHERE tenant_id = ? AND channel = ? AND external_user_id = ?`).get(input.tenantId, input.channel, input.externalUserId) as Record<string, unknown>;
  }

  isConnectorSenderAllowed(tenantId: string, channel: string, externalUserId: string): boolean {
    const row = this.db.prepare(`SELECT action FROM connector_sender_rules WHERE tenant_id = ? AND channel = ? AND external_user_id IN (?, '*') ORDER BY CASE WHEN external_user_id = '*' THEN 1 ELSE 0 END LIMIT 1`).get(tenantId, channel, externalUserId) as { action?: string } | undefined;
    return row?.action === "allow";
  }

  recordConnectorWebhookEvent(channel: string, tenantId: string, eventId: string): boolean {
    return this.db.prepare(`INSERT OR IGNORE INTO connector_webhook_events (channel, event_id, tenant_id, received_at) VALUES (?, ?, ?, ?)`).run(channel, eventId, tenantId, this.nowIso).changes > 0;
  }

  createEpisodicMemory(input: { tenantId: string; userId: string; conversationId?: string; sourceTurnId?: string; sourceMessageId?: string; kind?: string; title: string; summary: string; facts: string[]; citations: Array<Record<string, unknown>>; importance?: number; confidence?: number; contentHash: string; status?: string }): Record<string, unknown> | null {
    const existing = this.db.prepare(`SELECT * FROM episodic_memories WHERE tenant_id = ? AND user_id = ? AND content_hash = ?`).get(input.tenantId, input.userId, input.contentHash) as Record<string, unknown> | undefined;
    if (existing) return existing;
    const id = shortId("emem");
    const ts = this.nowIso;
    this.db.prepare(`INSERT INTO episodic_memories (id, tenant_id, user_id, conversation_id, source_turn_id, source_message_id, kind, title, summary, facts_json, citations_json, status, importance, confidence, content_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, input.tenantId, input.userId, input.conversationId ?? null, input.sourceTurnId ?? null, input.sourceMessageId ?? null, input.kind ?? "fact", input.title, input.summary, JSON.stringify(input.facts), JSON.stringify(input.citations), input.status ?? "candidate", input.importance ?? 0.6, input.confidence ?? 0.7, input.contentHash, ts, ts);
    this.db.prepare(`INSERT INTO episodic_memory_fts (memory_id, title, summary, facts_text) VALUES (?, ?, ?, ?)`).run(id, input.title, input.summary, input.facts.join(" "));
    return this.db.prepare(`SELECT * FROM episodic_memories WHERE id = ?`).get(id) as Record<string, unknown>;
  }

  searchEpisodicMemories(input: { tenantId: string; userId: string; query: string; limit?: number }): Array<Record<string, unknown>> {
    const limit = Math.min(20, Math.max(1, input.limit ?? 5));
    const query = input.query.trim();
    const escaped = query.replace(/[\\%_]/g, (ch) => `\\${ch}`);
    const like = `%${escaped}%`;
    const rows = (query
      ? this.db.prepare(`SELECT * FROM episodic_memories WHERE tenant_id = ? AND user_id = ? AND status IN ('candidate','consolidated') AND (title LIKE ? ESCAPE '\\' OR summary LIKE ? ESCAPE '\\' OR facts_json LIKE ? ESCAPE '\\') ORDER BY usage_count DESC, importance DESC, updated_at DESC LIMIT ?`).all(input.tenantId, input.userId, like, like, like, limit)
      : this.db.prepare(`SELECT * FROM episodic_memories WHERE tenant_id = ? AND user_id = ? AND status IN ('candidate','consolidated') ORDER BY usage_count DESC, importance DESC, updated_at DESC LIMIT ?`).all(input.tenantId, input.userId, limit)) as Array<Record<string, unknown>>;
    for (const row of rows) this.db.prepare(`UPDATE episodic_memories SET usage_count = usage_count + 1, last_used_at = ? WHERE id = ?`).run(this.nowIso, String(row.id));
    return rows;
  }

  listEpisodicMemories(tenantId: string, userId: string, limit = 100): Array<Record<string, unknown>> {
    return this.db.prepare(`SELECT * FROM episodic_memories WHERE tenant_id = ? AND user_id = ? ORDER BY updated_at DESC LIMIT ?`).all(tenantId, userId, Math.min(500, Math.max(1, limit))) as Array<Record<string, unknown>>;
  }

  updateEpisodicMemory(id: string, tenantId: string, userId: string, patch: { title?: string; summary?: string; facts?: string[]; status?: string; importance?: number; confidence?: number }): Record<string, unknown> | null {
    const existing = this.db.prepare(`SELECT * FROM episodic_memories WHERE id = ? AND tenant_id = ? AND user_id = ?`).get(id, tenantId, userId) as Record<string, unknown> | undefined;
    if (!existing) return null;
    const title = patch.title ?? String(existing.title ?? "");
    const summary = patch.summary ?? String(existing.summary ?? "");
    const facts = patch.facts ?? (() => { try { const parsed: unknown = JSON.parse(String(existing.facts_json ?? "[]")); return Array.isArray(parsed) ? parsed.map(String) : []; } catch { return []; } })();
    const status = patch.status ?? String(existing.status ?? "candidate");
    const importance = patch.importance ?? Number(existing.importance ?? 0.6);
    const confidence = patch.confidence ?? Number(existing.confidence ?? 0.7);
    this.db.prepare(`UPDATE episodic_memories SET title = ?, summary = ?, facts_json = ?, status = ?, importance = ?, confidence = ?, updated_at = ? WHERE id = ? AND tenant_id = ? AND user_id = ?`).run(title, summary, JSON.stringify(facts), status, importance, confidence, this.nowIso, id, tenantId, userId);
    this.db.prepare(`DELETE FROM episodic_memory_fts WHERE memory_id = ?`).run(id);
    this.db.prepare(`INSERT INTO episodic_memory_fts (memory_id, title, summary, facts_text) VALUES (?, ?, ?, ?)`).run(id, title, summary, facts.join(" "));
    return this.db.prepare(`SELECT * FROM episodic_memories WHERE id = ?`).get(id) as Record<string, unknown>;
  }

  deleteEpisodicMemory(id: string, tenantId: string, userId: string): boolean {
    const row = this.db.prepare(`SELECT id FROM episodic_memories WHERE id = ? AND tenant_id = ? AND user_id = ?`).get(id, tenantId, userId) as { id?: string } | undefined;
    if (!row) return false;
    this.db.prepare(`DELETE FROM episodic_memory_fts WHERE memory_id = ?`).run(id);
    return this.db.prepare(`DELETE FROM episodic_memories WHERE id = ?`).run(id).changes > 0;
  }

  startMemoryConsolidation(tenantId: string, userId: string): string | null {
    const id = shortId("mrun");
    try {
      this.db.prepare(`INSERT INTO memory_consolidation_runs (id, tenant_id, user_id, status, started_at) VALUES (?, ?, ?, 'running', ?)`).run(id, tenantId, userId, this.nowIso);
      return id;
    } catch {
      return null;
    }
  }

  finishMemoryConsolidation(id: string, tenantId: string, stats: Record<string, unknown>, error?: string): void {
    this.db.prepare(`UPDATE memory_consolidation_runs SET status = ?, stats_json = ?, error_message = ?, finished_at = ? WHERE id = ? AND tenant_id = ?`).run(error ? "failed" : "completed", JSON.stringify(stats), error ?? null, this.nowIso, id, tenantId);
  }

  consolidateEpisodicMemories(tenantId: string, userId: string): { consolidated: number; archived: number } {
    const rows = this.db.prepare(`SELECT * FROM episodic_memories WHERE tenant_id = ? AND user_id = ? ORDER BY updated_at DESC LIMIT 500`).all(tenantId, userId) as Array<Record<string, unknown>>;
    let consolidated = 0;
    let archived = 0;
    for (const row of rows) {
      const status = String(row.status ?? "candidate");
      if (status === "candidate") {
        this.db.prepare(`UPDATE episodic_memories SET status = 'consolidated', updated_at = ? WHERE id = ?`).run(this.nowIso, String(row.id));
        consolidated += 1;
      } else if (status === "archived") {
        archived += 1;
      }
    }
    return { consolidated, archived };
  }

  listMemoryConsolidationRuns(tenantId: string, userId: string, limit = 20): Array<Record<string, unknown>> {
    return this.db.prepare(`SELECT * FROM memory_consolidation_runs WHERE tenant_id = ? AND user_id = ? ORDER BY started_at DESC LIMIT ?`).all(tenantId, userId, Math.min(100, Math.max(1, limit))) as Array<Record<string, unknown>>;
  }

  // ---------- W6: URL cache / ACP / remote / subagents / teams ----------
  getUrlFetchCache(urlHash: string, tenantId: string): Record<string, unknown> | null {
    const row = this.db.prepare(`SELECT * FROM url_fetch_cache WHERE url_hash = ? AND tenant_id = ?`).get(urlHash, tenantId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return row;
  }

  putUrlFetchCache(input: { urlHash: string; tenantId: string; url: string; finalUrl: string; title?: string; contentMd: string; contentType?: string; bytes: number; expiresAt?: string }): void {
    this.db.prepare(`INSERT INTO url_fetch_cache (url_hash, tenant_id, url, final_url, title, content_md, content_type, bytes, fetched_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(tenant_id, url_hash) DO UPDATE SET final_url = excluded.final_url, title = excluded.title, content_md = excluded.content_md, content_type = excluded.content_type, bytes = excluded.bytes, fetched_at = excluded.fetched_at, expires_at = excluded.expires_at`).run(input.urlHash, input.tenantId, input.url, input.finalUrl, input.title ?? null, input.contentMd, input.contentType ?? null, input.bytes, this.nowIso, input.expiresAt ?? null);
  }

  upsertAcpBackend(input: { tenantId: string; name: string; command: string; args: string[]; envRefs?: Record<string, string>; cwd?: string; enabled?: boolean }): Record<string, unknown> {
    const existing = this.db.prepare(`SELECT id FROM acp_backends WHERE tenant_id = ? AND name = ?`).get(input.tenantId, input.name) as { id?: string } | undefined;
    const id = existing?.id ?? shortId("acp");
    const ts = this.nowIso;
    if (existing) {
      this.db.prepare(`UPDATE acp_backends SET command = ?, args_json = ?, env_refs_json = ?, cwd = ?, enabled = ?, updated_at = ? WHERE id = ? AND tenant_id = ?`).run(input.command, JSON.stringify(input.args), JSON.stringify(input.envRefs ?? {}), input.cwd ?? null, input.enabled === false ? 0 : 1, ts, id, input.tenantId);
    } else {
      this.db.prepare(`INSERT INTO acp_backends (id, tenant_id, name, command, args_json, env_refs_json, cwd, enabled, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, input.tenantId, input.name, input.command, JSON.stringify(input.args), JSON.stringify(input.envRefs ?? {}), input.cwd ?? null, input.enabled === false ? 0 : 1, ts, ts);
    }
    return this.db.prepare(`SELECT * FROM acp_backends WHERE id = ?`).get(id) as Record<string, unknown>;
  }

  listAcpBackends(tenantId: string): Array<Record<string, unknown>> {
    return this.db.prepare(`SELECT * FROM acp_backends WHERE tenant_id = ? ORDER BY name ASC`).all(tenantId) as Array<Record<string, unknown>>;
  }

  getAcpBackend(id: string, tenantId: string): Record<string, unknown> | null {
    return (this.db.prepare(`SELECT * FROM acp_backends WHERE id = ? AND tenant_id = ?`).get(id, tenantId) as Record<string, unknown> | undefined) ?? null;
  }

  createAcpSession(input: { tenantId: string; userId: string; backendId: string; conversationId?: string; externalSessionId?: string; status?: string }): Record<string, unknown> {
    const id = shortId("acps");
    this.db.prepare(`INSERT INTO acp_sessions (id, tenant_id, user_id, conversation_id, backend_id, external_session_id, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(id, input.tenantId, input.userId, input.conversationId ?? null, input.backendId, input.externalSessionId ?? null, input.status ?? "active", this.nowIso);
    return this.db.prepare(`SELECT * FROM acp_sessions WHERE id = ?`).get(id) as Record<string, unknown>;
  }

  updateAcpSession(id: string, tenantId: string, patch: { externalSessionId?: string; status?: string; error?: string }): void {
    this.db.prepare(`UPDATE acp_sessions SET external_session_id = COALESCE(?, external_session_id), status = COALESCE(?, status), last_error = COALESCE(?, last_error), ended_at = CASE WHEN ? IN ('ended','failed') THEN ? ELSE ended_at END WHERE id = ? AND tenant_id = ?`).run(patch.externalSessionId ?? null, patch.status ?? null, patch.error ?? null, patch.status ?? null, this.nowIso, id, tenantId);
  }

  getAcpSession(id: string, tenantId: string): Record<string, unknown> | null {
    return (this.db.prepare(`SELECT * FROM acp_sessions WHERE id = ? AND tenant_id = ?`).get(id, tenantId) as Record<string, unknown> | undefined) ?? null;
  }

  registerRemoteExecutor(input: { tenantId: string; name: string; endpoint: string; publicKey?: string; capabilities?: Record<string, unknown> }): Record<string, unknown> {
    const id = shortId("rexe");
    const token = `rxt_${randomBytes(24).toString("hex")}`;
    const tokenHash = createHash("sha256").update(token).digest("hex");
    this.db.prepare(`INSERT INTO remote_executors (id, tenant_id, name, endpoint, public_key, capabilities_json, token_hash, last_seen_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, input.tenantId, input.name, input.endpoint, input.publicKey ?? null, JSON.stringify(input.capabilities ?? {}), tokenHash, this.nowIso, this.nowIso);
    const row = this.db.prepare(`SELECT id, tenant_id, name, endpoint, public_key, status, capabilities_json, last_seen_at, created_at FROM remote_executors WHERE id = ?`).get(id) as Record<string, unknown>;
    return { ...row, token };
  }

  listRemoteExecutors(tenantId: string): Array<Record<string, unknown>> {
    return this.db.prepare(`SELECT id, tenant_id, name, endpoint, public_key, status, capabilities_json, last_seen_at, created_at FROM remote_executors WHERE tenant_id = ? ORDER BY created_at DESC`).all(tenantId) as Array<Record<string, unknown>>;
  }

  findRemoteExecutorByTokenHash(tokenHash: string): Record<string, unknown> | null {
    return (this.db.prepare(`SELECT * FROM remote_executors WHERE token_hash = ? AND status = 'active'`).get(tokenHash) as Record<string, unknown> | undefined) ?? null;
  }

  touchRemoteExecutor(id: string, tenantId: string, input: { status?: string; capabilities?: Record<string, unknown> } = {}): boolean {
    return this.db.prepare(`UPDATE remote_executors SET last_seen_at = ?, status = COALESCE(?, status), capabilities_json = COALESCE(?, capabilities_json) WHERE id = ? AND tenant_id = ?`).run(this.nowIso, input.status ?? null, input.capabilities ? JSON.stringify(input.capabilities) : null, id, tenantId).changes > 0;
  }

  createRemoteExecutorJob(input: { tenantId: string; executorId: string; userId: string; kind?: string; command: string; args?: string[]; cwd?: string; timeoutMs?: number; idempotencyKey?: string }): Record<string, unknown> | null {
    const executor = this.db.prepare(`SELECT id FROM remote_executors WHERE id = ? AND tenant_id = ?`).get(input.executorId, input.tenantId) as { id?: string } | undefined;
    if (!executor) return null;
    if (input.idempotencyKey) {
      const existing = this.db.prepare(`SELECT * FROM remote_executor_jobs WHERE executor_id = ? AND tenant_id = ? AND idempotency_key = ?`).get(input.executorId, input.tenantId, input.idempotencyKey) as Record<string, unknown> | undefined;
      if (existing) return existing;
    }
    const id = shortId("rxj");
    this.db.prepare(`INSERT INTO remote_executor_jobs (id, tenant_id, executor_id, user_id, kind, command_json, status, idempotency_key, created_at) VALUES (?, ?, ?, ?, ?, ?, 'queued', ?, ?)`).run(id, input.tenantId, input.executorId, input.userId, input.kind ?? "exec", JSON.stringify({ command: input.command, args: input.args ?? [], ...(input.cwd ? { cwd: input.cwd } : {}), ...(input.timeoutMs ? { timeoutMs: input.timeoutMs } : {}) }), input.idempotencyKey ?? null, this.nowIso);
    return this.getRemoteExecutorJob(id, input.tenantId);
  }

  getRemoteExecutorJob(id: string, tenantId: string): Record<string, unknown> | null {
    return (this.db.prepare(`SELECT * FROM remote_executor_jobs WHERE id = ? AND tenant_id = ?`).get(id, tenantId) as Record<string, unknown> | undefined) ?? null;
  }

  listRemoteExecutorJobs(tenantId: string, executorId: string, limit = 50): Array<Record<string, unknown>> {
    return this.db.prepare(`SELECT * FROM remote_executor_jobs WHERE tenant_id = ? AND executor_id = ? ORDER BY created_at DESC LIMIT ?`).all(tenantId, executorId, Math.min(200, Math.max(1, limit))) as Array<Record<string, unknown>>;
  }

  claimRemoteExecutorJob(input: { tenantId: string; executorId: string; leaseMs?: number }): Record<string, unknown> | null {
    const ts = this.nowIso;
    const leaseUntil = new Date(this.now().getTime() + Math.max(1000, input.leaseMs ?? 120_000)).toISOString();
    const leaseOwner = randomBytes(12).toString("hex");
    const candidate = this.db.prepare(`SELECT id FROM remote_executor_jobs WHERE tenant_id = ? AND executor_id = ? AND (status = 'queued' OR (status = 'running' AND lease_until IS NOT NULL AND lease_until <= ?)) ORDER BY created_at ASC LIMIT 1`).get(input.tenantId, input.executorId, ts) as { id?: string } | undefined;
    if (!candidate?.id) return null;
    const changed = this.db.prepare(`UPDATE remote_executor_jobs SET status = 'running', lease_until = ?, lease_owner = ?, attempts = attempts + 1, started_at = ?, finished_at = NULL WHERE id = ? AND tenant_id = ? AND executor_id = ? AND (status = 'queued' OR (status = 'running' AND lease_until IS NOT NULL AND lease_until <= ?))`).run(leaseUntil, leaseOwner, ts, candidate.id, input.tenantId, input.executorId, ts).changes;
    if (!changed) return null;
    const job = this.getRemoteExecutorJob(candidate.id, input.tenantId);
    return job ? { ...job, lease_owner: leaseOwner, lease_token: leaseOwner } : null;
  }

  completeRemoteExecutorJob(input: { id: string; tenantId: string; executorId: string; status: "completed" | "failed"; result?: unknown; error?: string; leaseToken?: string }): Record<string, unknown> | null {
    const changed = this.db.prepare(`UPDATE remote_executor_jobs SET status = ?, result_json = ?, error_message = ?, lease_until = NULL, finished_at = ? WHERE id = ? AND tenant_id = ? AND executor_id = ? AND status = 'running' AND (lease_owner IS NULL OR lease_owner = ?)`).run(input.status, input.result === undefined ? null : JSON.stringify(input.result), input.error ?? null, this.nowIso, input.id, input.tenantId, input.executorId, input.leaseToken ?? "").changes;
    if (!changed) return null;
    return this.getRemoteExecutorJob(input.id, input.tenantId);
  }

  createSubagentRun(input: { tenantId: string; userId: string; parentTurnId?: string; conversationId?: string; role?: string; prompt?: string; depth?: number; maxTurns?: number; timeoutMs?: number; maxBudgetUsd?: number; allowedTools: string[] }): Record<string, unknown> {
    const id = shortId("sub");
    this.db.prepare(`INSERT INTO subagent_runs (id, tenant_id, user_id, parent_turn_id, conversation_id, role, prompt, depth, max_turns, timeout_ms, max_budget_usd, allowed_tools_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, input.tenantId, input.userId, input.parentTurnId ?? null, input.conversationId ?? null, input.role ?? "assistant", input.prompt ?? null, input.depth ?? 0, input.maxTurns ?? 10, input.timeoutMs ?? 120_000, input.maxBudgetUsd ?? null, JSON.stringify(input.allowedTools), this.nowIso);
    return this.db.prepare(`SELECT * FROM subagent_runs WHERE id = ?`).get(id) as Record<string, unknown>;
  }

  getSubagentRun(id: string, tenantId: string): Record<string, unknown> | null {
    return (this.db.prepare(`SELECT * FROM subagent_runs WHERE id = ? AND tenant_id = ?`).get(id, tenantId) as Record<string, unknown> | undefined) ?? null;
  }

  claimSubagentRun(): Record<string, unknown> | null {
    const candidate = this.db.prepare(`SELECT * FROM subagent_runs WHERE status = 'queued' ORDER BY created_at ASC LIMIT 1`).get() as Record<string, unknown> | undefined;
    if (!candidate?.id) return null;
    const changed = this.db.prepare(`UPDATE subagent_runs SET status = 'running', started_at = ? WHERE id = ? AND status = 'queued'`).run(this.nowIso, String(candidate.id)).changes;
    if (!changed) return null;
    return this.getSubagentRun(String(candidate.id), String(candidate.tenant_id));
  }

  updateSubagentRun(id: string, tenantId: string, input: { status: string; resultSummary?: string; error?: string }): boolean {
    const ts = this.nowIso;
    return this.db.prepare(`UPDATE subagent_runs SET status = ?, result_summary = COALESCE(?, result_summary), error_message = COALESCE(?, error_message), started_at = CASE WHEN ? = 'running' AND started_at IS NULL THEN ? ELSE started_at END, finished_at = CASE WHEN ? IN ('completed','failed','cancelled') THEN ? ELSE finished_at END WHERE id = ? AND tenant_id = ?`).run(input.status, input.resultSummary ?? null, input.error ?? null, input.status, ts, input.status, ts, id, tenantId).changes > 0;
  }

  updateSubagentRunMetrics(id: string, tenantId: string, input: { tokensUsed?: number; toolCalls?: number; costUsd?: number; limits?: unknown }): boolean {
    const limitsJson = input.limits === undefined ? null : JSON.stringify(input.limits);
    const info = this.db.prepare(`UPDATE subagent_runs SET tokens_used = ?, tool_calls = ?, cost_usd = ?, limits_json = COALESCE(?, limits_json) WHERE id = ? AND tenant_id = ?`).run(
      Math.max(0, Math.floor(input.tokensUsed ?? 0)),
      Math.max(0, Math.floor(input.toolCalls ?? 0)),
      Math.max(0, Number(input.costUsd ?? 0)),
      limitsJson,
      id,
      tenantId,
    );
    return info.changes > 0;
  }

  createAgentTeam(input: { tenantId: string; conversationId?: string; name: string; coordinator: string }): Record<string, unknown> {
    const id = shortId("team");
    this.db.prepare(`INSERT INTO agent_teams (id, tenant_id, conversation_id, name, coordinator, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`).run(id, input.tenantId, input.conversationId ?? null, input.name, input.coordinator, this.nowIso, this.nowIso);
    return this.db.prepare(`SELECT * FROM agent_teams WHERE id = ?`).get(id) as Record<string, unknown>;
  }

  addTeamTask(teamId: string, title: string): Record<string, unknown> {
    const id = shortId("ttask");
    this.db.prepare(`INSERT INTO team_tasks (id, team_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`).run(id, teamId, title, this.nowIso, this.nowIso);
    return this.db.prepare(`SELECT * FROM team_tasks WHERE id = ?`).get(id) as Record<string, unknown>;
  }

  sendTeamMail(input: { teamId: string; fromAgent: string; toAgent: string; body: string }): Record<string, unknown> {
    const id = shortId("mail");
    this.db.prepare(`INSERT INTO agent_mailbox (id, team_id, from_agent, to_agent, body, created_at) VALUES (?, ?, ?, ?, ?, ?)`).run(id, input.teamId, input.fromAgent, input.toAgent, input.body, this.nowIso);
    return this.db.prepare(`SELECT * FROM agent_mailbox WHERE id = ?`).get(id) as Record<string, unknown>;
  }

  // ---------- W5: plugins / permissions / guardian ----------
  upsertPlugin(input: { tenantId: string; userId: string; name: string; version: string; source: string; sourceRef?: string; manifest: Record<string, unknown>; capabilities: string[]; checksum?: string }): Record<string, unknown> {
    const existing = this.db.prepare(`SELECT id FROM plugins WHERE tenant_id = ? AND name = ?`).get(input.tenantId, input.name) as { id?: string } | undefined;
    const id = existing?.id ?? shortId("plug");
    const ts = this.nowIso;
    if (existing) {
      this.db.prepare(`UPDATE plugins SET version = ?, source = ?, source_ref = ?, manifest_json = ?, capabilities_json = ?, checksum = ?, status = 'enabled', updated_at = ? WHERE id = ? AND tenant_id = ?`).run(input.version, input.source, input.sourceRef ?? null, JSON.stringify(input.manifest), JSON.stringify(input.capabilities), input.checksum ?? null, ts, id, input.tenantId);
    } else {
      this.db.prepare(`INSERT INTO plugins (id, tenant_id, name, version, source, source_ref, manifest_json, capabilities_json, status, checksum, installed_by, installed_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'enabled', ?, ?, ?, ?)`).run(id, input.tenantId, input.name, input.version, input.source, input.sourceRef ?? null, JSON.stringify(input.manifest), JSON.stringify(input.capabilities), input.checksum ?? null, input.userId, ts, ts);
    }
    return this.db.prepare(`SELECT * FROM plugins WHERE id = ?`).get(id) as Record<string, unknown>;
  }

  getPlugin(name: string, tenantId: string): Record<string, unknown> | null {
    return (this.db.prepare(`SELECT * FROM plugins WHERE tenant_id = ? AND name = ?`).get(tenantId, name) as Record<string, unknown> | undefined) ?? null;
  }

  listPlugins(tenantId: string): Array<Record<string, unknown>> {
    return this.db.prepare(`SELECT * FROM plugins WHERE tenant_id = ? ORDER BY name ASC`).all(tenantId) as Array<Record<string, unknown>>;
  }

  setPluginStatus(name: string, tenantId: string, status: string): boolean {
    return this.db.prepare(`UPDATE plugins SET status = ?, updated_at = ? WHERE tenant_id = ? AND name = ?`).run(status, this.nowIso, tenantId, name).changes > 0;
  }

  setPluginSetting(input: { tenantId: string; scopeType: string; scopeId: string; pluginName: string; enabled: boolean }): void {
    this.db.prepare(`INSERT INTO plugin_settings (tenant_id, scope_type, scope_id, plugin_name, enabled, updated_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(tenant_id, scope_type, scope_id, plugin_name) DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at`).run(input.tenantId, input.scopeType, input.scopeId, input.pluginName, input.enabled ? 1 : 0, this.nowIso);
  }

  isPluginEnabled(input: { tenantId: string; scopeType: string; scopeId: string; pluginName: string }): boolean {
    const row = this.db.prepare(`SELECT enabled FROM plugin_settings WHERE tenant_id = ? AND scope_type = ? AND scope_id = ? AND plugin_name = ?`).get(input.tenantId, input.scopeType, input.scopeId, input.pluginName) as { enabled?: number } | undefined;
    return row ? Number(row.enabled) === 1 : true;
  }

  upsertPermissionProfile(input: { tenantId: string; userId: string; name: string; mode: string; rules: Record<string, unknown>; maxRiskAuto?: string }): Record<string, unknown> {
    const existing = this.db.prepare(`SELECT id FROM permission_profiles WHERE tenant_id = ? AND name = ?`).get(input.tenantId, input.name) as { id?: string } | undefined;
    const id = existing?.id ?? shortId("pprof");
    const ts = this.nowIso;
    if (existing) {
      this.db.prepare(`UPDATE permission_profiles SET mode = ?, rules_json = ?, max_risk_auto = ?, updated_at = ? WHERE id = ? AND tenant_id = ?`).run(input.mode, JSON.stringify(input.rules), input.maxRiskAuto ?? "low", ts, id, input.tenantId);
    } else {
      this.db.prepare(`INSERT INTO permission_profiles (id, tenant_id, name, mode, rules_json, max_risk_auto, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, input.tenantId, input.name, input.mode, JSON.stringify(input.rules), input.maxRiskAuto ?? "low", input.userId, ts, ts);
    }
    return this.db.prepare(`SELECT * FROM permission_profiles WHERE id = ?`).get(id) as Record<string, unknown>;
  }

  listPermissionProfiles(tenantId: string): Array<Record<string, unknown>> {
    return this.db.prepare(`SELECT * FROM permission_profiles WHERE tenant_id = ? ORDER BY name ASC`).all(tenantId) as Array<Record<string, unknown>>;
  }

  bindPermissionProfile(input: { tenantId: string; profileId: string; userId?: string; roomId?: string; createdBy: string }): Record<string, unknown> {
    const profile = this.db.prepare(`SELECT id FROM permission_profiles WHERE id = ? AND tenant_id = ?`).get(input.profileId, input.tenantId) as { id?: string } | undefined;
    if (!profile) return {};
    const id = shortId("ppb");
    this.db.prepare(`INSERT INTO permission_profile_bindings (id, tenant_id, profile_id, user_id, room_id, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`).run(id, input.tenantId, input.profileId, input.userId ?? null, input.roomId ?? null, input.createdBy, this.nowIso);
    return this.db.prepare(`SELECT * FROM permission_profile_bindings WHERE id = ?`).get(id) as Record<string, unknown>;
  }

  resolvePermissionProfile(tenantId: string, userId: string, roomId?: string): { id: string; mode: string; max_risk_auto: string; rules_json: string } | null {
    const row = this.db.prepare(`
      SELECT p.id, p.mode, p.max_risk_auto, p.rules_json
      FROM permission_profile_bindings b
      JOIN permission_profiles p ON p.id = b.profile_id AND p.tenant_id = b.tenant_id
      WHERE b.tenant_id = ? AND ((b.user_id = ?) OR (b.room_id IS NOT NULL AND b.room_id = ?))
      ORDER BY CASE WHEN b.user_id = ? THEN 0 ELSE 1 END, b.created_at DESC
      LIMIT 1
    `).get(tenantId, userId, roomId ?? "", userId) as { id?: string; mode?: string; max_risk_auto?: string; rules_json?: string } | undefined;
    if (!row?.id) return null;
    return { id: row.id, mode: row.mode ?? "smart", max_risk_auto: row.max_risk_auto ?? "low", rules_json: row.rules_json ?? "{}" };
  }

  guardianSpendToday(tenantId: string): number {
    const dayStart = `${this.nowIso.slice(0, 10)}T00:00:00.000Z`;
    const row = this.db.prepare(`SELECT COALESCE(SUM(cost_usd), 0) AS total FROM provider_usage WHERE tenant_id = ? AND mode = 'guardian' AND created_at >= ?`).get(tenantId, dayStart) as { total?: number } | undefined;
    return Number(row?.total ?? 0);
  }

  recordGuardianReview(input: { tenantId: string; approvalId: string; mode: string; decision: string; confidence: number; reason?: string; costUsd?: number; latencyMs?: number }): Record<string, unknown> {
    const id = shortId("guard");
    this.db.prepare(`INSERT INTO guardian_reviews (id, tenant_id, approval_id, mode, decision, confidence, reason, cost_usd, latency_ms, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, input.tenantId, input.approvalId, input.mode, input.decision, input.confidence, input.reason ?? null, input.costUsd ?? 0, input.latencyMs ?? 0, this.nowIso);
    return this.db.prepare(`SELECT * FROM guardian_reviews WHERE id = ?`).get(id) as Record<string, unknown>;
  }

  listGuardianReviews(tenantId: string, approvalId?: string): Array<Record<string, unknown>> {
    return (approvalId
      ? this.db.prepare(`SELECT * FROM guardian_reviews WHERE tenant_id = ? AND approval_id = ? ORDER BY created_at DESC`).all(tenantId, approvalId)
      : this.db.prepare(`SELECT * FROM guardian_reviews WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 100`).all(tenantId)) as Array<Record<string, unknown>>;
  }

  // ---------- W4: hooks / automations / goals ----------
  createHook(input: { tenantId: string; userId: string; name: string; event: string; matcher?: string; handlerType?: string; handler: Record<string, unknown>; timeoutMs?: number; onFailure?: string; scopeType?: string; scopeId?: string }): Record<string, unknown> {
    const id = shortId("hook");
    const ts = this.nowIso;
    this.db.prepare(`INSERT INTO hook_definitions (id, tenant_id, scope_type, scope_id, name, event, matcher, handler_type, handler_json, timeout_ms, on_failure, enabled, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`).run(id, input.tenantId, input.scopeType ?? "tenant", input.scopeId ?? null, input.name, input.event, input.matcher ?? null, input.handlerType ?? "builtin", JSON.stringify(input.handler), input.timeoutMs ?? 5000, input.onFailure ?? "allow", input.userId, ts, ts);
    return this.db.prepare(`SELECT * FROM hook_definitions WHERE id = ?`).get(id) as Record<string, unknown>;
  }

  listHooks(tenantId: string, event?: string): Array<Record<string, unknown>> {
    return (event
      ? this.db.prepare(`SELECT * FROM hook_definitions WHERE tenant_id = ? AND event = ? AND enabled = 1 ORDER BY created_at ASC`).all(tenantId, event)
      : this.db.prepare(`SELECT * FROM hook_definitions WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 200`).all(tenantId)) as Array<Record<string, unknown>>;
  }

  deleteHook(id: string, tenantId: string): boolean {
    return this.db.prepare(`DELETE FROM hook_definitions WHERE id = ? AND tenant_id = ?`).run(id, tenantId).changes > 0;
  }

  recordHookInvocation(input: { hookId: string; tenantId: string; event: string; decision: string; durationMs: number; error?: string }): void {
    this.db.prepare(`INSERT INTO hook_invocations (id, hook_id, tenant_id, event, decision, duration_ms, error_message, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(shortId("hinv"), input.hookId, input.tenantId, input.event, input.decision, Math.max(0, Math.trunc(input.durationMs)), input.error ?? null, this.nowIso);
  }

  createAutomation(input: { tenantId: string; userId: string; conversationId?: string; name: string; description?: string; triggerType: string; trigger: Record<string, unknown>; recipe: Record<string, unknown>; timezone?: string; mode?: string; maxBudgetUsd?: number | null; maxIterations?: number; nextRunAt?: string | null }): Record<string, unknown> {
    const id = shortId("auto");
    const ts = this.nowIso;
    this.db.prepare(`INSERT INTO automations (id, tenant_id, user_id, conversation_id, name, description, trigger_type, trigger_json, recipe_json, timezone, mode, max_budget_usd, max_iterations, enabled, next_run_at, version, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 1, ?, ?, ?)`).run(id, input.tenantId, input.userId, input.conversationId ?? null, input.name, input.description ?? null, input.triggerType, JSON.stringify(input.trigger), JSON.stringify(input.recipe), input.timezone ?? "Europe/Moscow", input.mode ?? "exclusive", input.maxBudgetUsd ?? null, input.maxIterations ?? 20, input.nextRunAt ?? null, input.userId, ts, ts);
    return this.db.prepare(`SELECT * FROM automations WHERE id = ?`).get(id) as Record<string, unknown>;
  }

  getAutomation(id: string, tenantId: string): Record<string, unknown> | null {
    return (this.db.prepare(`SELECT * FROM automations WHERE id = ? AND tenant_id = ?`).get(id, tenantId) as Record<string, unknown> | undefined) ?? null;
  }

  listAutomations(tenantId: string): Array<Record<string, unknown>> {
    return this.db.prepare(`SELECT * FROM automations WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 200`).all(tenantId) as Array<Record<string, unknown>>;
  }

  setAutomationEnabled(id: string, tenantId: string, enabled: boolean): boolean {
    return this.db.prepare(`UPDATE automations SET enabled = ?, updated_at = ? WHERE id = ? AND tenant_id = ?`).run(enabled ? 1 : 0, this.nowIso, id, tenantId).changes > 0;
  }

  setAutomationNextRun(id: string, tenantId: string, nextRunAt: string | null): void {
    this.db.prepare(`UPDATE automations SET next_run_at = ?, updated_at = ? WHERE id = ? AND tenant_id = ?`).run(nextRunAt, this.nowIso, id, tenantId);
  }

  createAutomationRun(input: { automationId: string; tenantId: string; status?: string; triggerSource: string; input?: Record<string, unknown>; turnId?: string }): Record<string, unknown> {
    const id = shortId("arun");
    const ts = this.nowIso;
    this.db.prepare(`INSERT INTO automation_runs (id, automation_id, tenant_id, status, trigger_source, input_json, turn_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(id, input.automationId, input.tenantId, input.status ?? "queued", input.triggerSource, JSON.stringify(input.input ?? {}), input.turnId ?? null, ts);
    return this.db.prepare(`SELECT * FROM automation_runs WHERE id = ?`).get(id) as Record<string, unknown>;
  }

  getAutomationRunForTurn(turnId: string, tenantId: string): { id: string; automation_id: string; max_iterations: number | null; max_budget_usd: number | null; status: string } | null {
    const row = this.db
      .prepare(`SELECT ar.id, ar.automation_id, ar.status, a.max_iterations, a.max_budget_usd FROM automation_runs ar JOIN automations a ON a.id = ar.automation_id AND a.tenant_id = ar.tenant_id WHERE ar.turn_id = ? AND ar.tenant_id = ? LIMIT 1`)
      .get(turnId, tenantId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      id: String(row.id),
      automation_id: String(row.automation_id),
      status: String(row.status ?? "queued"),
      max_iterations: row.max_iterations === null || row.max_iterations === undefined ? null : Number(row.max_iterations),
      max_budget_usd: row.max_budget_usd === null || row.max_budget_usd === undefined ? null : Number(row.max_budget_usd),
    };
  }

  finishAutomationRun(id: string, tenantId: string, input: { status: string; output?: Record<string, unknown>; error?: string; costUsd?: number; tokens?: number }): boolean {
    const ts = this.nowIso;
    return this.db.prepare(`UPDATE automation_runs SET status = ?, output_json = ?, error_message = ?, cost_usd = ?, tokens = ?, finished_at = ? WHERE id = ? AND tenant_id = ?`).run(input.status, input.output ? JSON.stringify(input.output) : null, input.error ?? null, input.costUsd ?? 0, input.tokens ?? 0, ts, id, tenantId).changes > 0;
  }

  listAutomationRuns(automationId: string, tenantId: string, limit = 50): Array<Record<string, unknown>> {
    return this.db.prepare(`SELECT * FROM automation_runs WHERE automation_id = ? AND tenant_id = ? ORDER BY created_at DESC LIMIT ?`).all(automationId, tenantId, Math.min(200, Math.max(1, limit))) as Array<Record<string, unknown>>;
  }

  getAutomationRun(id: string, tenantId: string): Record<string, unknown> | null {
    return (this.db.prepare(`SELECT * FROM automation_runs WHERE id = ? AND tenant_id = ?`).get(id, tenantId) as Record<string, unknown> | undefined) ?? null;
  }

  setAutomationRunDelivery(id: string, tenantId: string, patch: { quiet?: boolean; notified?: boolean; deliveredTo?: string[] }): boolean {
    const cur = this.getAutomationRun(id, tenantId);
    if (!cur) return false;
    const quiet = patch.quiet === undefined ? Number(cur.quiet ?? 0) : patch.quiet ? 1 : 0;
    const notified = patch.notified === undefined ? Number(cur.notified ?? 0) : patch.notified ? 1 : 0;
    const deliveredTo = patch.deliveredTo === undefined ? (cur.delivered_to ? String(cur.delivered_to) : null) : JSON.stringify(patch.deliveredTo);
    return this.db
      .prepare(`UPDATE automation_runs SET quiet = ?, notified = ?, delivered_to = ? WHERE id = ? AND tenant_id = ?`)
      .run(quiet, notified, deliveredTo, id, tenantId).changes > 0;
  }

  addAutomationWebhookKey(input: { automationId: string; tenantId: string; secretRef: string }): Record<string, unknown> {
    const id = shortId("awk");
    const ts = this.nowIso;
    this.db.prepare(`INSERT INTO automation_webhook_keys (id, automation_id, tenant_id, secret_ref, created_at) VALUES (?, ?, ?, ?, ?)`).run(id, input.automationId, input.tenantId, input.secretRef, ts);
    return this.db.prepare(`SELECT * FROM automation_webhook_keys WHERE id = ?`).get(id) as Record<string, unknown>;
  }

  listAutomationWebhookKeys(automationId: string, tenantId: string): Array<Record<string, unknown>> {
    return this.db.prepare(`SELECT * FROM automation_webhook_keys WHERE automation_id = ? AND tenant_id = ? AND revoked_at IS NULL ORDER BY created_at DESC`).all(automationId, tenantId) as Array<Record<string, unknown>>;
  }

  hasAutomationWebhookEvent(automationId: string, eventId: string): boolean {
    return Boolean(this.db.prepare(`SELECT 1 FROM automation_webhook_events WHERE automation_id = ? AND event_id = ?`).get(automationId, eventId));
  }

  recordAutomationWebhookEvent(automationId: string, tenantId: string, eventId: string): boolean {
    const info = this.db.prepare(`INSERT OR IGNORE INTO automation_webhook_events (automation_id, event_id, tenant_id, received_at) VALUES (?, ?, ?, ?)`).run(automationId, eventId, tenantId, this.nowIso);
    return info.changes > 0;
  }

  putAutomationKv(automationId: string, key: string, value: unknown): void {
    this.db.prepare(`INSERT INTO automation_kv (automation_id, key, value_json, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(automation_id, key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`).run(automationId, key, JSON.stringify(value), this.nowIso);
  }

  getAutomationKv(automationId: string, key: string): unknown {
    const row = this.db.prepare(`SELECT value_json FROM automation_kv WHERE automation_id = ? AND key = ?`).get(automationId, key) as { value_json?: string } | undefined;
    return row?.value_json ? parseJson<unknown>(row.value_json, null) : null;
  }

  createGoal(input: { tenantId: string; userId: string; conversationId?: string; workspaceId?: string; title: string; objective: string; definitionOfDone?: string; maxTokens?: number; maxCostUsd?: number; maxSteps?: number; noProgressLimit?: number; steps?: Array<{ title: string; status?: string }> }): Record<string, unknown> {
    const id = shortId("goal");
    const ts = this.nowIso;
    this.db.prepare(`INSERT INTO goals (id, tenant_id, user_id, conversation_id, workspace_id, title, objective, definition_of_done, max_tokens, max_cost_usd, max_steps, no_progress_limit, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, input.tenantId, input.userId, input.conversationId ?? null, input.workspaceId ?? null, input.title, input.objective, input.definitionOfDone ?? null, input.maxTokens ?? null, input.maxCostUsd ?? null, input.maxSteps ?? 20, input.noProgressLimit ?? 3, ts, ts);
    (input.steps ?? []).forEach((step, index) => this.addGoalStep({ goalId: id, seq: index + 1, title: step.title, status: step.status ?? "pending" }));
    return this.getGoal(id, input.tenantId) as Record<string, unknown>;
  }

  getGoal(id: string, tenantId: string): Record<string, unknown> | null {
    const row = this.db.prepare(`SELECT * FROM goals WHERE id = ? AND tenant_id = ?`).get(id, tenantId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return { ...row, steps: this.listGoalSteps(id) };
  }

  listGoals(tenantId: string, userId: string): Array<Record<string, unknown>> {
    return this.db.prepare(`SELECT * FROM goals WHERE tenant_id = ? AND user_id = ? ORDER BY updated_at DESC LIMIT 100`).all(tenantId, userId) as Array<Record<string, unknown>>;
  }

  updateGoalStatus(id: string, tenantId: string, status: string, patch: { error?: string } = {}): boolean {
    const ts = this.nowIso;
    return this.db.prepare(`UPDATE goals SET status = ?, last_error = COALESCE(?, last_error), completed_at = CASE WHEN ? IN ('completed','failed','cancelled') THEN ? ELSE completed_at END, updated_at = ? WHERE id = ? AND tenant_id = ?`).run(status, patch.error ?? null, status, ts, ts, id, tenantId).changes > 0;
  }

  addGoalStep(input: { goalId: string; seq: number; title: string; status?: string }): Record<string, unknown> {
    const id = shortId("gstep");
    this.db.prepare(`INSERT INTO goal_steps (id, goal_id, seq, title, status, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(goal_id, seq) DO UPDATE SET title = excluded.title`).run(id, input.goalId, input.seq, input.title, input.status ?? "pending", this.nowIso);
    return this.db.prepare(`SELECT * FROM goal_steps WHERE goal_id = ? AND seq = ?`).get(input.goalId, input.seq) as Record<string, unknown>;
  }

  listGoalSteps(goalId: string): Array<Record<string, unknown>> {
    return this.db.prepare(`SELECT * FROM goal_steps WHERE goal_id = ? ORDER BY seq ASC`).all(goalId) as Array<Record<string, unknown>>;
  }

  updateGoalStep(id: string, status: string, evidence?: Record<string, unknown>): boolean {
    const ts = this.nowIso;
    return this.db.prepare(`UPDATE goal_steps SET status = ?, evidence_json = COALESCE(?, evidence_json), completed_at = CASE WHEN ? = 'done' THEN ? ELSE completed_at END WHERE id = ?`).run(status, evidence ? JSON.stringify(evidence) : null, status, ts, id).changes > 0;
  }

  // ---------- W1: runtime/sandbox profiles ----------
  listRuntimeProfiles(tenantId: string): Array<{ id: string; tenantId: string; name: string; policy: Record<string, unknown>; enabled: boolean; createdAt: string; updatedAt: string }> {
    const rows = this.db.prepare(`SELECT * FROM runtime_profiles WHERE tenant_id = ? ORDER BY updated_at DESC`).all(tenantId) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.id),
      tenantId: String(row.tenant_id),
      name: String(row.name),
      policy: parseJson<Record<string, unknown>>(String(row.policy_json ?? "{}"), {}),
      enabled: Number(row.enabled ?? 1) === 1,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    }));
  }

  getRuntimeProfile(id: string, tenantId: string): { id: string; tenantId: string; name: string; policy: Record<string, unknown>; enabled: boolean; createdAt: string; updatedAt: string } | null {
    const row = this.db.prepare(`SELECT * FROM runtime_profiles WHERE id = ? AND tenant_id = ?`).get(id, tenantId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      id: String(row.id),
      tenantId: String(row.tenant_id),
      name: String(row.name),
      policy: parseJson<Record<string, unknown>>(String(row.policy_json ?? "{}"), {}),
      enabled: Number(row.enabled ?? 1) === 1,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  upsertRuntimeProfile(input: { tenantId: string; userId: string; name: string; policy: Record<string, unknown>; enabled?: boolean }): { id: string; name: string; policy: Record<string, unknown>; enabled: boolean; createdAt: string; updatedAt: string } {
    const existing = this.db.prepare(`SELECT id, created_at FROM runtime_profiles WHERE tenant_id = ? AND name = ?`).get(input.tenantId, input.name) as { id?: string; created_at?: string } | undefined;
    const ts = this.nowIso;
    const id = existing?.id ?? shortId("rtp");
    if (existing) {
      this.db.prepare(`UPDATE runtime_profiles SET policy_json = ?, enabled = ?, updated_at = ? WHERE id = ? AND tenant_id = ?`).run(JSON.stringify(input.policy), input.enabled === false ? 0 : 1, ts, id, input.tenantId);
    } else {
      this.db.prepare(`INSERT INTO runtime_profiles (id, tenant_id, name, policy_json, enabled, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(id, input.tenantId, input.name, JSON.stringify(input.policy), input.enabled === false ? 0 : 1, input.userId, ts, ts);
    }
    return {
      id,
      name: input.name,
      policy: input.policy,
      enabled: input.enabled !== false,
      createdAt: existing?.created_at ?? ts,
      updatedAt: ts,
    };
  }

  deleteRuntimeProfile(id: string, tenantId: string): boolean {
    return this.db.prepare(`DELETE FROM runtime_profiles WHERE id = ? AND tenant_id = ?`).run(id, tenantId).changes > 0;
  }

  createRuntimeInstance(input: { tenantId: string; userId: string; conversationId?: string; workspaceId?: string; profileId: string; backend: string; workDir: string }): { id: string; status: string; backend: string; workDir: string; createdAt: string } {
    const id = shortId("rti");
    const ts = this.nowIso;
    this.db.prepare(`INSERT INTO runtime_instances (id, tenant_id, user_id, conversation_id, workspace_id, profile_id, backend, status, work_dir, created_at, last_used_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)`).run(id, input.tenantId, input.userId, input.conversationId ?? null, input.workspaceId ?? null, input.profileId, input.backend, input.workDir, ts, ts);
    return { id, status: "active", backend: input.backend, workDir: input.workDir, createdAt: ts };
  }

  getRuntimeInstance(id: string, tenantId: string): Record<string, unknown> | null {
    const row = this.db.prepare(`SELECT * FROM runtime_instances WHERE id = ? AND tenant_id = ?`).get(id, tenantId) as Record<string, unknown> | undefined;
    return row ?? null;
  }

  releaseRuntimeInstance(id: string, tenantId: string): boolean {
    const ts = this.nowIso;
    return this.db.prepare(`UPDATE runtime_instances SET status = 'released', released_at = ?, last_used_at = ? WHERE id = ? AND tenant_id = ? AND status = 'active'`).run(ts, ts, id, tenantId).changes > 0;
  }

  recordSandboxViolation(input: { tenantId: string; userId?: string; runtimeId?: string; kind: string; path?: string; detail: string }): { id: string; createdAt: string } {
    const id = shortId("sbv");
    const createdAt = this.nowIso;
    this.db.prepare(`INSERT INTO sandbox_violations (id, tenant_id, runtime_id, user_id, kind, path, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(id, input.tenantId, input.runtimeId ?? null, input.userId ?? null, input.kind, input.path ?? null, input.detail, createdAt);
    return { id, createdAt };
  }

  listSandboxViolations(tenantId: string, limit = 100): Array<Record<string, unknown>> {
    const rows = this.db.prepare(`SELECT * FROM sandbox_violations WHERE tenant_id = ? ORDER BY created_at DESC LIMIT ?`).all(tenantId, Math.min(500, Math.max(1, limit))) as Array<Record<string, unknown>>;
    return rows;
  }

  // ---------- W1: execpolicy ----------
  listExecPolicySets(tenantId: string, opts: { scopeType?: string; scopeId?: string; includeDisabled?: boolean } = {}): Array<{ id: string; tenantId: string; name: string; scopeType: string; scopeId?: string; version: number; rulesJson: string; checksum: string; enabled: boolean; createdAt: string; updatedAt: string }> {
    const where = ["tenant_id = ?"];
    const params: unknown[] = [tenantId];
    if (opts.scopeType) { where.push("scope_type = ?"); params.push(opts.scopeType); }
    if (opts.scopeId) { where.push("scope_id = ?"); params.push(opts.scopeId); }
    if (!opts.includeDisabled) where.push("enabled = 1");
    const rows = this.db.prepare(`SELECT * FROM exec_policy_sets WHERE ${where.join(" AND ")} ORDER BY version DESC, updated_at DESC`).all(...params) as Array<Record<string, unknown>>;
    const seen = new Set<string>();
    const out: Array<{ id: string; tenantId: string; name: string; scopeType: string; scopeId?: string; version: number; rulesJson: string; checksum: string; enabled: boolean; createdAt: string; updatedAt: string }> = [];
    for (const row of rows) {
      const name = String(row.name);
      if (seen.has(name)) continue;
      seen.add(name);
      out.push({
        id: String(row.id),
        tenantId: String(row.tenant_id),
        name,
        scopeType: String(row.scope_type),
        ...(row.scope_id ? { scopeId: String(row.scope_id) } : {}),
        version: Number(row.version ?? 1),
        rulesJson: String(row.rules_json),
        checksum: String(row.checksum),
        enabled: Number(row.enabled ?? 1) === 1,
        createdAt: String(row.created_at),
        updatedAt: String(row.updated_at),
      });
    }
    return out;
  }

  getExecPolicySetByName(tenantId: string, name: string): { id: string; tenantId: string; name: string; scopeType: string; scopeId?: string; version: number; rulesJson: string; checksum: string; enabled: boolean; createdAt: string; updatedAt: string } | null {
    const row = this.db.prepare(`SELECT * FROM exec_policy_sets WHERE tenant_id = ? AND name = ? ORDER BY version DESC LIMIT 1`).get(tenantId, name) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      id: String(row.id),
      tenantId: String(row.tenant_id),
      name: String(row.name),
      scopeType: String(row.scope_type),
      ...(row.scope_id ? { scopeId: String(row.scope_id) } : {}),
      version: Number(row.version ?? 1),
      rulesJson: String(row.rules_json),
      checksum: String(row.checksum),
      enabled: Number(row.enabled ?? 1) === 1,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  upsertExecPolicySet(input: { tenantId: string; userId: string; name: string; scopeType?: string; scopeId?: string; rulesJson: string; checksum: string; enabled?: boolean }): { id: string; name: string; version: number; checksum: string; enabled: boolean; createdAt: string } {
    const current = this.getExecPolicySetByName(input.tenantId, input.name);
    const version = (current?.version ?? 0) + 1;
    const id = shortId("eps");
    const ts = this.nowIso;
    this.db.prepare(`INSERT INTO exec_policy_sets (id, tenant_id, name, scope_type, scope_id, version, rules_json, checksum, enabled, created_by, updated_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, input.tenantId, input.name, input.scopeType ?? "tenant", input.scopeId ?? null, version, input.rulesJson, input.checksum, input.enabled === false ? 0 : 1, input.userId, input.userId, ts, ts);
    return { id, name: input.name, version, checksum: input.checksum, enabled: input.enabled !== false, createdAt: ts };
  }

  deleteExecPolicySet(id: string, tenantId: string): boolean {
    return this.db.prepare(`DELETE FROM exec_policy_sets WHERE id = ? AND tenant_id = ?`).run(id, tenantId).changes > 0;
  }

  recordExecPolicyEvaluation(input: { tenantId: string; userId: string; turnId?: string; toolName?: string; commandHash: string; executable?: string; decision: string; risk: number; ruleIdsJson?: string; policySetId?: string; reason?: string }): void {
    this.db.prepare(`INSERT INTO exec_policy_evaluations (tenant_id, user_id, turn_id, tool_name, command_hash, executable, decision, risk, rule_ids_json, policy_set_id, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(input.tenantId, input.userId, input.turnId ?? null, input.toolName ?? null, input.commandHash, input.executable ?? null, input.decision, input.risk, input.ruleIdsJson ?? "[]", input.policySetId ?? null, input.reason ?? null, this.nowIso);
  }

  listExecPolicyEvaluations(tenantId: string, limit = 100): Array<Record<string, unknown>> {
    return this.db.prepare(`SELECT * FROM exec_policy_evaluations WHERE tenant_id = ? ORDER BY id DESC LIMIT ?`).all(tenantId, Math.min(500, Math.max(1, limit))) as Array<Record<string, unknown>>;
  }

  listProviderCachePolicies(tenantId: string, providerKind?: string): Array<{ id: string; providerKind: string; modelPattern: string; policy: Record<string, unknown>; version: number; enabled: boolean; updatedAt: string }> {
    const rows = (providerKind
      ? this.db.prepare(`SELECT * FROM provider_cache_policies WHERE tenant_id = ? AND provider_kind = ? AND enabled = 1 ORDER BY version DESC`).all(tenantId, providerKind)
      : this.db.prepare(`SELECT * FROM provider_cache_policies WHERE tenant_id = ? AND enabled = 1 ORDER BY updated_at DESC`).all(tenantId)) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.id),
      providerKind: String(row.provider_kind),
      modelPattern: String(row.model_pattern),
      policy: parseJson<Record<string, unknown>>(String(row.policy_json ?? "{}"), {}),
      version: Number(row.version ?? 1),
      enabled: Number(row.enabled ?? 1) === 1,
      updatedAt: String(row.updated_at),
    }));
  }

  upsertProviderCachePolicy(input: { tenantId: string; providerKind: string; modelPattern?: string; policy: Record<string, unknown>; enabled?: boolean }): { id: string; version: number } {
    const modelPattern = input.modelPattern?.trim() || "*";
    const existing = this.db.prepare(`SELECT version FROM provider_cache_policies WHERE tenant_id = ? AND provider_kind = ? AND model_pattern = ? ORDER BY version DESC LIMIT 1`).get(input.tenantId, input.providerKind, modelPattern) as { version?: number } | undefined;
    const version = Number(existing?.version ?? 0) + 1;
    const id = shortId("pcp");
    const ts = this.nowIso;
    this.db.prepare(`INSERT INTO provider_cache_policies (id, tenant_id, provider_kind, model_pattern, policy_json, version, enabled, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, input.tenantId, input.providerKind, modelPattern, JSON.stringify(input.policy), version, input.enabled === false ? 0 : 1, ts, ts);
    return { id, version };
  }

  createKernelRun(record: Record<string, unknown>): boolean {
    const result = this.db.prepare(`
      INSERT OR IGNORE INTO run_graph_runs
        (run_id, tenant_id, user_id, plan_id, plan_hash, workflow_name, graph_json, status, attempt, max_attempts, lease_owner, lease_until, state_json, output_json, error, created_at, updated_at, completed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      String(record.runId ?? record.run_id),
      String(record.tenantId ?? record.tenant_id),
      String(record.userId ?? record.user_id),
      String(record.planId ?? record.plan_id),
      record.planHash ?? record.plan_hash ?? null,
      record.workflowName ?? record.workflow_name ?? null,
      JSON.stringify(record.graph ?? {}),
      String(record.status ?? "queued"),
      Number(record.attempt ?? 0),
      Number(record.maxAttempts ?? record.max_attempts ?? 3),
      record.leaseOwner ?? record.lease_owner ?? null,
      record.leaseUntil ?? record.lease_until ?? null,
      JSON.stringify(record.state ?? {}),
      record.output !== undefined ? JSON.stringify(record.output) : null,
      record.error ?? null,
      String(record.createdAt ?? record.created_at ?? this.nowIso),
      String(record.updatedAt ?? record.updated_at ?? this.nowIso),
      record.completedAt ?? record.completed_at ?? null,
    );
    return result.changes > 0;
  }

  getKernelRun(runId: string): Record<string, unknown> | null {
    const row = this.db.prepare(`SELECT * FROM run_graph_runs WHERE run_id = ?`).get(runId) as Record<string, unknown> | undefined;
    return row ?? null;
  }

  updateKernelRun(runId: string, patch: Record<string, unknown>): boolean {
    const columns: string[] = [];
    const values: unknown[] = [];
    const map: Record<string, string> = {
      status: "status",
      attempt: "attempt",
      maxAttempts: "max_attempts",
      leaseOwner: "lease_owner",
      leaseUntil: "lease_until",
      state: "state_json",
      output: "output_json",
      error: "error",
      updatedAt: "updated_at",
      completedAt: "completed_at",
    };
    for (const [key, column] of Object.entries(map)) {
      if (key in patch) {
        columns.push(`${column} = ?`);
        const value = patch[key];
        values.push(key === "state" || key === "output" ? (value === undefined ? null : JSON.stringify(value)) : value === undefined ? null : value);
      }
    }
    if (columns.length === 0) return false;
    values.push(runId);
    return this.db.prepare(`UPDATE run_graph_runs SET ${columns.join(", ")} WHERE run_id = ?`).run(...values).changes > 0;
  }

  listKernelRuns(tenantId: string, options: { status?: string; limit?: number } = {}): Array<Record<string, unknown>> {
    const rows = options.status
      ? this.db.prepare(`SELECT * FROM run_graph_runs WHERE tenant_id = ? AND status = ? ORDER BY created_at DESC LIMIT ?`).all(tenantId, options.status, Math.min(500, Math.max(1, options.limit ?? 100)))
      : this.db.prepare(`SELECT * FROM run_graph_runs WHERE tenant_id = ? ORDER BY created_at DESC LIMIT ?`).all(tenantId, Math.min(500, Math.max(1, options.limit ?? 100)));
    return rows as Array<Record<string, unknown>>;
  }

  claimKernelRuns(workerId: string, nowIso: string, leaseMs: number, limit = 5): Array<Record<string, unknown>> {
    const now = Date.parse(nowIso);
    const leaseUntil = new Date(now + leaseMs).toISOString();
    const claim = this.db.transaction(() => {
      const rows = this.db.prepare(`
        SELECT * FROM run_graph_runs
        WHERE status = 'queued'
           OR (status = 'waiting' AND (lease_until IS NULL OR lease_until <= ?))
           OR (status = 'running' AND lease_until IS NOT NULL AND lease_until <= ?)
        ORDER BY created_at ASC LIMIT ?
      `).all(nowIso, nowIso, limit) as Array<Record<string, unknown>>;
      const claimed: Array<Record<string, unknown>> = [];
      for (const row of rows) {
        const changes = this.db.prepare(`UPDATE run_graph_runs SET status = 'running', lease_owner = ?, lease_until = ?, attempt = attempt + 1, updated_at = ? WHERE run_id = ? AND (status = 'queued' OR (status IN ('waiting','running') AND (lease_until IS NULL OR lease_until <= ?)))`).run(workerId, leaseUntil, nowIso, String(row.run_id), nowIso).changes;
        if (changes > 0) {
          const updated = this.db.prepare(`SELECT * FROM run_graph_runs WHERE run_id = ?`).get(String(row.run_id)) as Record<string, unknown> | undefined;
          if (updated) claimed.push(updated);
        }
      }
      return claimed;
    });
    return claim();
  }

  releaseExpiredKernelLeases(nowIso: string): Array<Record<string, unknown>> {
    const rows = this.db.prepare(`SELECT * FROM run_graph_runs WHERE status = 'running' AND lease_until IS NOT NULL AND lease_until <= ?`).all(nowIso) as Array<Record<string, unknown>>;
    if (rows.length === 0) return [];
    this.db.prepare(`UPDATE run_graph_runs SET status = 'queued', lease_owner = NULL, lease_until = NULL, updated_at = ? WHERE status = 'running' AND lease_until IS NOT NULL AND lease_until <= ?`).run(nowIso, nowIso);
    return rows;
  }

  getKernelRunNode(runId: string, nodeId: string): Record<string, unknown> | null {
    return (this.db.prepare(`SELECT * FROM run_graph_nodes WHERE run_id = ? AND node_id = ?`).get(runId, nodeId) as Record<string, unknown> | undefined) ?? null;
  }

  upsertKernelRunNode(record: Record<string, unknown>): void {
    this.db.prepare(`
      INSERT INTO run_graph_nodes (run_id, node_id, status, attempt, input_json, output_json, error, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(run_id, node_id) DO UPDATE SET status = excluded.status, attempt = excluded.attempt, input_json = excluded.input_json, output_json = excluded.output_json, error = excluded.error, updated_at = excluded.updated_at
    `).run(
      String(record.runId ?? record.run_id),
      String(record.nodeId ?? record.node_id),
      String(record.status ?? "pending"),
      Number(record.attempt ?? 0),
      record.input !== undefined ? JSON.stringify(record.input) : null,
      record.output !== undefined ? JSON.stringify(record.output) : null,
      record.error ?? null,
      String(record.updatedAt ?? record.updated_at ?? this.nowIso),
    );
  }

  listKernelRunNodes(runId: string): Array<Record<string, unknown>> {
    return this.db.prepare(`SELECT * FROM run_graph_nodes WHERE run_id = ? ORDER BY node_id`).all(runId) as Array<Record<string, unknown>>;
  }

  claimKernelEffect(input: Record<string, unknown>): Record<string, unknown> | "exists" {
    const existing = this.db.prepare(`SELECT * FROM run_effects WHERE tenant_id = ? AND idempotency_key = ?`).get(String(input.tenantId), String(input.idempotencyKey)) as Record<string, unknown> | undefined;
    if (existing) return "exists";
    const result = this.db.prepare(`
      INSERT OR IGNORE INTO run_effects (effect_id, tenant_id, run_id, node_id, idempotency_key, tool_name, args_hash, side_effect, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'running', ?)
    `).run(String(input.effectId), String(input.tenantId), String(input.runId), String(input.nodeId), String(input.idempotencyKey), String(input.toolName), String(input.argsHash), String(input.sideEffect), String(input.createdAt));
    if (result.changes === 0) return "exists";
    return this.getKernelEffectById(String(input.effectId))!;
  }

  getKernelEffect(tenantId: string, idempotencyKey: string): Record<string, unknown> | null {
    return (this.db.prepare(`SELECT * FROM run_effects WHERE tenant_id = ? AND idempotency_key = ?`).get(tenantId, idempotencyKey) as Record<string, unknown> | undefined) ?? null;
  }

  getKernelEffectById(effectId: string): Record<string, unknown> | null {
    return (this.db.prepare(`SELECT * FROM run_effects WHERE effect_id = ?`).get(effectId) as Record<string, unknown> | undefined) ?? null;
  }

  updateKernelEffect(effectId: string, patch: Record<string, unknown>): boolean {
    const columns: string[] = [];
    const values: unknown[] = [];
    for (const [key, column] of Object.entries({ status: "status", result: "result_json", error: "error", committedAt: "committed_at" })) {
      if (key in patch) {
        columns.push(`${column} = ?`);
        const value = patch[key];
        values.push(key === "result" ? (value === undefined ? null : JSON.stringify(value)) : value === undefined ? null : value);
      }
    }
    if (columns.length === 0) return false;
    values.push(effectId);
    return this.db.prepare(`UPDATE run_effects SET ${columns.join(", ")} WHERE effect_id = ?`).run(...values).changes > 0;
  }

  listKernelEffectsByRun(runId: string): Array<Record<string, unknown>> {
    return this.db.prepare(`SELECT * FROM run_effects WHERE run_id = ? ORDER BY created_at`).all(runId) as Array<Record<string, unknown>>;
  }

  createKernelApproval(record: Record<string, unknown>): boolean {
    const result = this.db.prepare(`
      INSERT OR IGNORE INTO run_approvals (approval_id, tenant_id, run_id, node_id, plan_hash, action_hash, actor_id, action, reason, status, created_at, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(String(record.approvalId), String(record.tenantId), String(record.runId), String(record.nodeId), String(record.planHash), String(record.actionHash), String(record.actorId), String(record.action), String(record.reason), String(record.status ?? "pending"), String(record.createdAt), String(record.expiresAt));
    return result.changes > 0;
  }

  getKernelApproval(approvalId: string): Record<string, unknown> | null {
    return (this.db.prepare(`SELECT * FROM run_approvals WHERE approval_id = ?`).get(approvalId) as Record<string, unknown> | undefined) ?? null;
  }

  listKernelApprovals(tenantId?: string, status?: string): Array<Record<string, unknown>> {
    if (tenantId && status) return this.db.prepare(`SELECT * FROM run_approvals WHERE tenant_id = ? AND status = ? ORDER BY created_at DESC`).all(tenantId, status) as Array<Record<string, unknown>>;
    if (tenantId) return this.db.prepare(`SELECT * FROM run_approvals WHERE tenant_id = ? ORDER BY created_at DESC`).all(tenantId) as Array<Record<string, unknown>>;
    if (status) return this.db.prepare(`SELECT * FROM run_approvals WHERE status = ? ORDER BY created_at DESC`).all(status) as Array<Record<string, unknown>>;
    return this.db.prepare(`SELECT * FROM run_approvals ORDER BY created_at DESC`).all() as Array<Record<string, unknown>>;
  }

  updateKernelApproval(approvalId: string, patch: Record<string, unknown>): boolean {
    const columns: string[] = [];
    const values: unknown[] = [];
    for (const [key, column] of Object.entries({ status: "status", decidedBy: "decided_by", consumedAt: "consumed_at" })) {
      if (key in patch) {
        columns.push(`${column} = ?`);
        values.push(patch[key] ?? null);
      }
    }
    if (columns.length === 0) return false;
    values.push(approvalId);
    return this.db.prepare(`UPDATE run_approvals SET ${columns.join(", ")} WHERE approval_id = ?`).run(...values).changes > 0;
  }

  updateKernelApprovalIfStatus(approvalId: string, expectedStatus: string, patch: Record<string, unknown>): boolean {
    const columns: string[] = [];
    const values: unknown[] = [];
    for (const [key, column] of Object.entries({ status: "status", decidedBy: "decided_by", consumedAt: "consumed_at" })) {
      if (key in patch) {
        columns.push(`${column} = ?`);
        values.push(patch[key] ?? null);
      }
    }
    if (columns.length === 0) return false;
    values.push(approvalId, expectedStatus);
    return this.db.prepare(`UPDATE run_approvals SET ${columns.join(", ")} WHERE approval_id = ? AND status = ?`).run(...values).changes > 0;
  }

  saveKernelArtifact(record: Record<string, unknown>): boolean {
    const ownerUserId = typeof record.ownerUserId === "string" && record.ownerUserId.trim() ? record.ownerUserId.trim() : null;
    return this.db.prepare(`
      INSERT OR REPLACE INTO kernel_artifacts (id, tenant_id, owner_user_id, kind, mime, size_bytes, sha256, summary, content, metadata_json, created_at, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(String(record.id), String(record.tenantId), ownerUserId, String(record.kind), String(record.mime), Number(record.sizeBytes), String(record.sha256), record.summary ?? null, record.content, record.metadata ? JSON.stringify(record.metadata) : null, String(record.createdAt), record.expiresAt ?? null).changes > 0;
  }

  getKernelArtifact(id: string): Record<string, unknown> | null {
    return (this.db.prepare(`SELECT * FROM kernel_artifacts WHERE id = ?`).get(id) as Record<string, unknown> | undefined) ?? null;
  }

  listKernelArtifacts(tenantId: string, limit = 50, options: { ownerUserId?: string } = {}): Array<Record<string, unknown>> {
    const capped = Math.min(500, Math.max(1, limit));
    const columns = `id, tenant_id, owner_user_id, kind, mime, size_bytes, sha256, summary, metadata_json, created_at, expires_at`;
    if (options.ownerUserId) {
      return this.db.prepare(`SELECT ${columns} FROM kernel_artifacts WHERE tenant_id = ? AND owner_user_id = ? ORDER BY created_at DESC LIMIT ?`).all(tenantId, options.ownerUserId, capped) as Array<Record<string, unknown>>;
    }
    return this.db.prepare(`SELECT ${columns} FROM kernel_artifacts WHERE tenant_id = ? ORDER BY created_at DESC LIMIT ?`).all(tenantId, capped) as Array<Record<string, unknown>>;
  }

  deleteKernelArtifact(id: string): boolean {
    return this.db.prepare(`DELETE FROM kernel_artifacts WHERE id = ?`).run(id).changes > 0;
  }

  saveMemoryVersion(record: Record<string, unknown>): void {
    this.db.prepare(`
      INSERT OR IGNORE INTO memory_versions (id, memory_id, tenant_id, version, content, kind, scope, source, status, evidence_json, confidence, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(String(record.id ?? `${record.memoryId}:${record.version}`), String(record.memoryId), String(record.tenantId), Number(record.version), String(record.content), String(record.kind), String(record.scope), String(record.source), String(record.status), JSON.stringify(record.evidenceRefs ?? []), Number(record.confidence ?? 0.7), String(record.createdAt));
  }

  listMemoryVersions(memoryId: string): Array<Record<string, unknown>> {
    return this.db.prepare(`SELECT * FROM memory_versions WHERE memory_id = ? ORDER BY version ASC`).all(memoryId) as Array<Record<string, unknown>>;
  }

  createKernelBudgetReservation(record: Record<string, unknown>): boolean {
    const units = Number(record.units ?? record.tokens ?? 0);
    const result = this.db.prepare(`
      INSERT OR IGNORE INTO budget_reservations (id, tenant_id, user_id, conversation_id, scope, tokens, created_at, expires_at, run_id, amount_usd, status, reservation_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(String(record.reservationId), String(record.tenantId), String(record.userId ?? ""), record.conversationId ?? null, String(record.scope ?? "run"), Number.isFinite(units) ? Math.max(0, Math.ceil(units)) : 0, String(record.createdAt), String(record.expiresAt), String(record.runId), Number(record.amountUsd ?? 0), String(record.status ?? "reserved"), String(record.reservationId));
    return result.changes > 0;
  }

  getKernelBudgetReservation(reservationId: string): Record<string, unknown> | null {
    return (this.db.prepare(`SELECT * FROM budget_reservations WHERE reservation_id = ? OR id = ?`).get(reservationId, reservationId) as Record<string, unknown> | undefined) ?? null;
  }

  updateKernelBudgetReservation(reservationId: string, patch: Record<string, unknown>): boolean {
    const columns: string[] = [];
    const values: unknown[] = [];
    for (const [key, column] of Object.entries({ status: "status", units: "tokens", amountUsd: "amount_usd" })) {
      if (key in patch) {
        columns.push(`${column} = ?`);
        values.push(patch[key]);
      }
    }
    if (columns.length === 0) return false;
    values.push(reservationId, reservationId);
    return this.db.prepare(`UPDATE budget_reservations SET ${columns.join(", ")} WHERE reservation_id = ? OR id = ?`).run(...values).changes > 0;
  }

  listActiveKernelBudgetReservations(nowIso: string): Array<Record<string, unknown>> {
    return this.db.prepare(`SELECT * FROM budget_reservations WHERE reservation_id IS NOT NULL AND (status = 'reserved' OR status IS NULL) AND expires_at > ?`).all(nowIso) as Array<Record<string, unknown>>;
  }

  listKernelBudgetReservationsForPeriod(dayStartIso: string, nowIso: string): Array<Record<string, unknown>> {
    return this.db.prepare(`
      SELECT * FROM budget_reservations
      WHERE reservation_id IS NOT NULL
        AND created_at >= ?
        AND (status = 'settled' OR (status = 'reserved' AND expires_at > ?))
      ORDER BY created_at ASC
    `).all(dayStartIso, nowIso) as Array<Record<string, unknown>>;
  }

  reserveKernelBudgetAtomic(input: {
    reservation: Record<string, unknown>;
    maxUnitsPerRun?: number;
    maxCostUsdPerRun?: number;
    maxUnitsPerDay?: number;
    maxCostUsdPerDay?: number;
    nowIso: string;
    dayStartIso: string;
  }): Record<string, unknown> {
    const execute = this.db.transaction(() => {
      const reservationId = String(input.reservation.reservationId);
      const existing = this.db.prepare(`SELECT 1 AS present FROM budget_reservations WHERE id = ? OR reservation_id = ?`).get(reservationId, reservationId) as { present?: number } | undefined;
      if (existing) return { ok: false, code: "duplicate", message: "duplicate reservation" };
      const rows = this.listKernelBudgetReservationsForPeriod(input.dayStartIso, input.nowIso).filter((row) => String(row.tenant_id) === String(input.reservation.tenantId));
      const units = Number(input.reservation.units ?? 0);
      const amountUsd = Number(input.reservation.amountUsd ?? 0);
      const runId = String(input.reservation.runId ?? "");
      const usedUnits = rows.reduce((sum, row) => sum + Number(row.tokens ?? 0), 0);
      const usedCost = rows.reduce((sum, row) => sum + Number(row.amount_usd ?? 0), 0);
      const runRows = rows.filter((row) => String(row.run_id ?? "") === runId);
      const runUnits = runRows.reduce((sum, row) => sum + Number(row.tokens ?? 0), 0);
      const runCost = runRows.reduce((sum, row) => sum + Number(row.amount_usd ?? 0), 0);
      const maxUnitsPerRun = input.maxUnitsPerRun ?? Number.POSITIVE_INFINITY;
      const maxCostPerRun = input.maxCostUsdPerRun ?? Number.POSITIVE_INFINITY;
      const maxUnitsPerDay = input.maxUnitsPerDay ?? Number.POSITIVE_INFINITY;
      const maxCostPerDay = input.maxCostUsdPerDay ?? Number.POSITIVE_INFINITY;
      if (runUnits + units > maxUnitsPerRun || runCost + amountUsd > maxCostPerRun) {
        return { ok: false, code: "budget_exceeded", message: "run budget exceeded", remainingUnits: Math.max(0, maxUnitsPerRun - runUnits), remainingCostUsd: Math.max(0, maxCostPerRun - runCost) };
      }
      if (usedUnits + units > maxUnitsPerDay || usedCost + amountUsd > maxCostPerDay) {
        return { ok: false, code: "budget_exceeded", message: "daily budget exceeded", remainingUnits: Math.max(0, maxUnitsPerDay - usedUnits), remainingCostUsd: Math.max(0, maxCostPerDay - usedCost) };
      }
      const created = this.createKernelBudgetReservation(input.reservation);
      if (!created) return { ok: false, code: "duplicate", message: "duplicate reservation" };
      return { ok: true, reservation: this.getKernelBudgetReservation(reservationId) };
    });
    return execute.immediate() as Record<string, unknown>;
  }

  createKernelMemoryRecord(record: Record<string, unknown>): boolean {
    return this.db.prepare(`
      INSERT OR IGNORE INTO kernel_memory_records
        (id, tenant_id, user_id, conversation_id, room_id, space_id, project_id, scope, kind, content, source, evidence_json, confidence, status, version, supersedes, expires_at, memory_key, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      String(record.id), String(record.tenantId), record.userId ?? null, record.conversationId ?? null,
      record.roomId ?? null, record.spaceId ?? null, record.projectId ?? null, String(record.scope), String(record.kind),
      String(record.content), String(record.source), JSON.stringify(record.evidenceRefs ?? []), Number(record.confidence ?? 0.7),
      String(record.status ?? "candidate"), Number(record.version ?? 1), record.supersedes ?? null, record.expiresAt ?? null,
      record.key ?? null, String(record.createdAt), String(record.updatedAt),
    ).changes > 0;
  }

  getKernelMemoryRecord(id: string): Record<string, unknown> | null {
    return (this.db.prepare(`SELECT * FROM kernel_memory_records WHERE id = ?`).get(id) as Record<string, unknown> | undefined) ?? null;
  }

  updateKernelMemoryRecord(id: string, patch: Record<string, unknown>): boolean {
    const columns: string[] = [];
    const values: unknown[] = [];
    for (const [key, column] of Object.entries({
      content: "content", kind: "kind", scope: "scope", source: "source", status: "status", version: "version",
      confidence: "confidence", evidenceRefs: "evidence_json", expiresAt: "expires_at", supersedes: "supersedes",
      key: "memory_key", updatedAt: "updated_at",
    })) {
      if (key in patch) {
        columns.push(`${column} = ?`);
        const value = patch[key];
        values.push(key === "evidenceRefs" ? JSON.stringify(value ?? []) : value === undefined ? null : value);
      }
    }
    if (columns.length === 0) return false;
    values.push(id);
    return this.db.prepare(`UPDATE kernel_memory_records SET ${columns.join(", ")} WHERE id = ?`).run(...values).changes > 0;
  }

  listKernelMemoryRecords(filter: { tenantId: string; scope?: string; userId?: string; conversationId?: string; roomId?: string; spaceId?: string; projectId?: string; status?: string; kind?: string; limit?: number }): Array<Record<string, unknown>> {
    const where: string[] = ["tenant_id = ?"];
    const values: unknown[] = [filter.tenantId];
    for (const [key, column] of Object.entries({ scope: "scope", userId: "user_id", conversationId: "conversation_id", roomId: "room_id", spaceId: "space_id", projectId: "project_id", status: "status", kind: "kind" })) {
      const value = filter[key as keyof typeof filter];
      if (typeof value === "string" && value.length > 0) {
        where.push(`${column} = ?`);
        values.push(value);
      }
    }
    values.push(Math.min(1000, Math.max(1, filter.limit ?? 200)));
    return this.db.prepare(`SELECT * FROM kernel_memory_records WHERE ${where.join(" AND ")} ORDER BY updated_at DESC LIMIT ?`).all(...values) as Array<Record<string, unknown>>;
  }

  createLiveSession(input: {
    sessionId: string;
    tenantId: string;
    userId: string;
    conversationId?: string;
    transport: string;
    protocolVersion?: number;
    state?: Record<string, unknown>;
    createdAt?: string;
  }): Record<string, unknown> {
    const nowIso = input.createdAt ?? this.nowIso;
    this.db.prepare(`
      INSERT OR REPLACE INTO live_sessions
        (session_id, tenant_id, user_id, conversation_id, transport, protocol_version, status, state_json, created_at, last_activity_at, closed_at, close_reason)
      VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, NULL, NULL)
    `).run(
      input.sessionId,
      input.tenantId,
      input.userId,
      input.conversationId ?? null,
      input.transport,
      input.protocolVersion ?? 2,
      JSON.stringify(input.state ?? {}),
      nowIso,
      nowIso,
    );
    return this.getLiveSession(input.sessionId)!;
  }

  getLiveSession(sessionId: string): Record<string, unknown> | null {
    const row = this.db.prepare(`SELECT * FROM live_sessions WHERE session_id = ?`).get(sessionId) as Record<string, unknown> | undefined;
    return row ?? null;
  }

  updateLiveSession(sessionId: string, patch: {
    status?: string;
    state?: Record<string, unknown>;
    conversationId?: string;
    protocolVersion?: number;
    lastActivityAt?: string;
    closedAt?: string;
    closeReason?: string;
  }): boolean {
    const columns: string[] = [];
    const values: unknown[] = [];
    const mapping: Record<string, string> = {
      status: "status",
      state: "state_json",
      conversationId: "conversation_id",
      protocolVersion: "protocol_version",
      lastActivityAt: "last_activity_at",
      closedAt: "closed_at",
      closeReason: "close_reason",
    };
    for (const [key, column] of Object.entries(mapping)) {
      if (key in patch) {
        columns.push(`${column} = ?`);
        const value = patch[key as keyof typeof patch];
        values.push(key === "state" ? JSON.stringify(value ?? {}) : value === undefined ? null : value);
      }
    }
    if (columns.length === 0) return false;
    values.push(sessionId);
    return this.db.prepare(`UPDATE live_sessions SET ${columns.join(", ")} WHERE session_id = ?`).run(...values).changes > 0;
  }

  appendLiveSessionEvent(input: {
    sessionId: string;
    seq: number;
    eventId: string;
    type: string;
    payload: Record<string, unknown>;
    createdAt?: string;
  }): boolean {
    return this.db.prepare(`
      INSERT OR IGNORE INTO live_session_events (session_id, seq, event_id, type, payload_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      input.sessionId,
      input.seq,
      input.eventId,
      input.type,
      JSON.stringify(input.payload),
      input.createdAt ?? this.nowIso,
    ).changes > 0;
  }

  maxLiveSessionEventSeq(sessionId: string): number {
    const row = this.db.prepare(`SELECT MAX(seq) AS max_seq FROM live_session_events WHERE session_id = ?`).get(sessionId) as { max_seq?: number | null } | undefined;
    return Number(row?.max_seq ?? 0);
  }

  listLiveSessionEvents(sessionId: string, afterSeq = 0, limit = 500): Array<Record<string, unknown>> {
    const capped = Math.min(2000, Math.max(1, limit));
    return this.db.prepare(`
      SELECT * FROM live_session_events
      WHERE session_id = ? AND seq > ?
      ORDER BY seq ASC LIMIT ?
    `).all(sessionId, afterSeq, capped) as Array<Record<string, unknown>>;
  }

  createAgentRequest(input: {
    tenantId: string;
    userId: string;
    conversationId?: string | null;
    turnId?: string | null;
    kind: string;
    title: string;
    body?: Record<string, unknown>;
    priority?: string;
    source?: string;
  }): Record<string, unknown> {
    const id = shortId("req");
    const now = this.nowIso;
    this.db.prepare(`
      INSERT INTO agent_requests (id, tenant_id, user_id, conversation_id, turn_id, kind, title, body_json, status, priority, source, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?)
    `).run(
      id, input.tenantId, input.userId, input.conversationId ?? null, input.turnId ?? null,
      input.kind, input.title, JSON.stringify(input.body ?? {}), input.priority ?? "P2", input.source ?? "agent", now, now,
    );
    return this.getAgentRequest(id, input.tenantId)!;
  }

  getAgentRequest(id: string, tenantId: string): Record<string, unknown> | null {
    const row = this.db.prepare(`SELECT * FROM agent_requests WHERE id = ? AND tenant_id = ?`).get(id, tenantId) as Record<string, unknown> | undefined;
    if (!row) return null;
    let body: unknown = {};
    try { body = JSON.parse(String(row.body_json ?? "{}")); } catch { body = {}; }
    let response: unknown = undefined;
    if (row.response_json) {
      try { response = JSON.parse(String(row.response_json)); } catch { response = undefined; }
    }
    const { body_json: _body, response_json: _response, ...rest } = row;
    return { ...rest, body, ...(response !== undefined ? { response } : {}) };
  }

  listAgentRequests(input: { tenantId: string; userId: string; status?: string; limit?: number }): Array<Record<string, unknown>> {
    const limit = Math.min(200, Math.max(1, Math.floor(input.limit ?? 50)));
    const rows = input.status
      ? this.db.prepare(`SELECT id FROM agent_requests WHERE tenant_id = ? AND user_id = ? AND status = ? ORDER BY created_at DESC LIMIT ?`).all(input.tenantId, input.userId, input.status, limit) as Array<{ id: string }>
      : this.db.prepare(`SELECT id FROM agent_requests WHERE tenant_id = ? AND user_id = ? ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END, created_at DESC LIMIT ?`).all(input.tenantId, input.userId, limit) as Array<{ id: string }>;
    return rows.map((row) => this.getAgentRequest(row.id, input.tenantId)).filter((row): row is Record<string, unknown> => row !== null);
  }

  answerAgentRequest(input: {
    id: string;
    tenantId: string;
    userId: string;
    status: "answered" | "approved" | "rejected" | "declined" | "cancelled";
    response?: Record<string, unknown>;
  }): Record<string, unknown> | null {
    const current = this.getAgentRequest(input.id, input.tenantId);
    if (!current || current.user_id !== input.userId) return null;
    if (String(current.status) !== "pending") return current;
    const now = this.nowIso;
    this.db.prepare(`
      UPDATE agent_requests SET status = ?, response_json = ?, resolved_at = ?, resolved_by = ?, updated_at = ?
      WHERE id = ? AND tenant_id = ? AND status = 'pending'
    `).run(input.status, JSON.stringify(input.response ?? {}), now, input.userId, now, input.id, input.tenantId);
    return this.getAgentRequest(input.id, input.tenantId);
  }

  countPendingAgentRequests(tenantId: string, userId: string): number {
    const row = this.db.prepare(`SELECT COUNT(*) AS c FROM agent_requests WHERE tenant_id = ? AND user_id = ? AND status = 'pending'`).get(tenantId, userId) as { c?: number } | undefined;
    return Number(row?.c ?? 0);
  }

  upsertToolSet(input: { tenantId: string; workspaceId?: string | null; name: string; tools: string[]; id?: string }): Record<string, unknown> {
    const id = input.id ?? shortId("tset");
    const now = this.nowIso;
    this.db.prepare(`
      INSERT INTO tool_sets (id, tenant_id, workspace_id, name, tools_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET name = excluded.name, workspace_id = excluded.workspace_id, tools_json = excluded.tools_json, updated_at = excluded.updated_at
    `).run(id, input.tenantId, input.workspaceId ?? null, input.name, JSON.stringify([...new Set(input.tools)]), now, now);
    const row = this.db.prepare(`SELECT * FROM tool_sets WHERE id = ? AND tenant_id = ?`).get(id, input.tenantId) as Record<string, unknown>;
    const { tools_json, ...rest } = row;
    let tools: string[] = [];
    try { const parsed: unknown = JSON.parse(String(tools_json ?? "[]")); if (Array.isArray(parsed)) tools = parsed.map(String); } catch { tools = []; }
    return { ...rest, tools };
  }

  listToolSets(tenantId: string, workspaceId?: string): Array<Record<string, unknown>> {
    const rows = workspaceId
      ? this.db.prepare(`SELECT * FROM tool_sets WHERE tenant_id = ? AND (workspace_id IS NULL OR workspace_id = ?) ORDER BY workspace_id IS NULL DESC, name ASC`).all(tenantId, workspaceId)
      : this.db.prepare(`SELECT * FROM tool_sets WHERE tenant_id = ? ORDER BY workspace_id IS NULL DESC, name ASC`).all(tenantId);
    return (rows as Array<Record<string, unknown>>).map((row) => {
      const { tools_json, ...rest } = row;
      let tools: string[] = [];
      try { const parsed: unknown = JSON.parse(String(tools_json ?? "[]")); if (Array.isArray(parsed)) tools = parsed.map(String); } catch { tools = []; }
      return { ...rest, tools };
    });
  }

  deleteToolSet(id: string, tenantId: string): boolean {
    return this.db.prepare(`DELETE FROM tool_sets WHERE id = ? AND tenant_id = ?`).run(id, tenantId).changes > 0;
  }

  setToolSwitch(input: { tenantId: string; workspaceId?: string | null; userId?: string | null; tool: string; enabled: boolean; reason?: string }): Record<string, unknown> {
    const now = this.nowIso;
    this.db.prepare(`
      INSERT INTO tool_switches (id, tenant_id, workspace_id, user_id, tool, enabled, reason, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(tenant_id, COALESCE(workspace_id, ''), COALESCE(user_id, ''), tool) DO UPDATE SET enabled = excluded.enabled, reason = excluded.reason, updated_at = excluded.updated_at
    `).run(shortId("tsw"), input.tenantId, input.workspaceId ?? null, input.userId ?? null, input.tool, input.enabled ? 1 : 0, input.reason ?? null, now, now);
    return this.db.prepare(`
      SELECT * FROM tool_switches WHERE tenant_id = ? AND COALESCE(workspace_id, '') = ? AND COALESCE(user_id, '') = ? AND tool = ?
    `).get(input.tenantId, input.workspaceId ?? "", input.userId ?? "", input.tool) as Record<string, unknown>;
  }

  listToolSwitches(tenantId: string, workspaceId?: string): Array<Record<string, unknown>> {
    return workspaceId
      ? this.db.prepare(`SELECT * FROM tool_switches WHERE tenant_id = ? AND (workspace_id IS NULL OR workspace_id = ?) ORDER BY workspace_id IS NULL DESC, tool ASC`).all(tenantId, workspaceId) as Array<Record<string, unknown>>
      : this.db.prepare(`SELECT * FROM tool_switches WHERE tenant_id = ? ORDER BY tool ASC`).all(tenantId) as Array<Record<string, unknown>>;
  }

  upsertSessionState(input: { sessionId: string; tenantId: string; userId: string; conversationId?: string | null; desired?: Record<string, unknown>; observed?: Record<string, unknown>; status?: string; workerId?: string | null; incarnation?: number }): Record<string, unknown> {
    const now = this.nowIso;
    const existing = this.db.prepare(`SELECT * FROM session_states WHERE session_id = ? AND tenant_id = ?`).get(input.sessionId, input.tenantId) as Record<string, unknown> | undefined;
    if (!existing) {
      this.db.prepare(`
        INSERT INTO session_states (session_id, tenant_id, user_id, conversation_id, desired_json, observed_json, status, worker_id, incarnation, report_seq, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
      `).run(input.sessionId, input.tenantId, input.userId, input.conversationId ?? null, JSON.stringify(input.desired ?? {}), JSON.stringify(input.observed ?? {}), input.status ?? "idle", input.workerId ?? null, input.incarnation ?? 0, now, now);
    } else {
      const desired = input.desired ?? JSON.parse(String(existing.desired_json ?? "{}"));
      const observed = input.observed ?? JSON.parse(String(existing.observed_json ?? "{}"));
      this.db.prepare(`
        UPDATE session_states SET conversation_id = COALESCE(?, conversation_id), desired_json = ?, observed_json = ?, status = ?, worker_id = COALESCE(?, worker_id), incarnation = COALESCE(?, incarnation), updated_at = ?
        WHERE session_id = ? AND tenant_id = ?
      `).run(input.conversationId ?? null, JSON.stringify(desired), JSON.stringify(observed), input.status ?? String(existing.status ?? "idle"), input.workerId ?? null, input.incarnation ?? null, now, input.sessionId, input.tenantId);
    }
    return this.getSessionState(input.sessionId, input.tenantId)!;
  }

  getSessionState(sessionId: string, tenantId: string): Record<string, unknown> | null {
    const row = this.db.prepare(`SELECT * FROM session_states WHERE session_id = ? AND tenant_id = ?`).get(sessionId, tenantId) as Record<string, unknown> | undefined;
    if (!row) return null;
    const { desired_json, observed_json, ...rest } = row;
    let desired: unknown = {};
    let observed: unknown = {};
    try { desired = JSON.parse(String(desired_json ?? "{}")); } catch { desired = {}; }
    try { observed = JSON.parse(String(observed_json ?? "{}")); } catch { observed = {}; }
    return { ...rest, desired, observed };
  }

  recordSessionObservation(input: { sessionId: string; tenantId: string; workerId: string; incarnation: number; seq: number; observed: Record<string, unknown>; status?: string }): { ok: boolean; reason?: string; state?: Record<string, unknown> } {
    const current = this.getSessionState(input.sessionId, input.tenantId);
    if (!current) return { ok: false, reason: "session_not_found" };
    if (Number(current.incarnation) !== input.incarnation || String(current.worker_id ?? "") !== input.workerId) {
      return { ok: false, reason: "stale_worker" };
    }
    if (input.seq <= Number(current.report_seq ?? 0)) return { ok: false, reason: "stale_seq" };
    const now = this.nowIso;
    this.db.prepare(`
      UPDATE session_states SET observed_json = ?, status = COALESCE(?, status), report_seq = ?, heartbeat_at = ?, updated_at = ?
      WHERE session_id = ? AND tenant_id = ? AND incarnation = ? AND worker_id = ?
    `).run(JSON.stringify(input.observed), input.status ?? null, input.seq, now, now, input.sessionId, input.tenantId, input.incarnation, input.workerId);
    return { ok: true, state: this.getSessionState(input.sessionId, input.tenantId)! };
  }

  markSessionStopped(input: { sessionId: string; tenantId: string; userId: string }): Record<string, unknown> | null {
    const current = this.getSessionState(input.sessionId, input.tenantId);
    if (!current || current.user_id !== input.userId) return null;
    const now = this.nowIso;
    this.db.prepare(`
      UPDATE session_states SET desired_json = '{"stop":true}', status = 'stopped', stopped_at = ?, stop_count = stop_count + 1, worker_id = NULL, incarnation = incarnation + 1, updated_at = ?
      WHERE session_id = ? AND tenant_id = ?
    `).run(now, now, input.sessionId, input.tenantId);
    return this.getSessionState(input.sessionId, input.tenantId);
  }

  saveApiSkillCapture(input: { id: string; turnId: string; tenantId: string; userId: string; call: Record<string, unknown> }): void {
    this.db.prepare(`INSERT INTO api_skill_captures (capture_id, turn_id, tenant_id, user_id, call_json, created_at) VALUES (?, ?, ?, ?, ?, ?)`).run(
      input.id, input.turnId, input.tenantId, input.userId, JSON.stringify(input.call), this.nowIso,
    );
  }

  deleteExpiredApiSkillCaptures(cutoffIso: string): number {
    return this.db.prepare(`DELETE FROM api_skill_captures WHERE created_at < ?`).run(cutoffIso).changes;
  }

  listApiSkillCaptures(turnId: string, tenantId: string, userId: string, limit = 50): Array<Record<string, unknown>> {
    return this.db.prepare(`SELECT capture_id, call_json, created_at FROM api_skill_captures WHERE turn_id = ? AND tenant_id = ? AND user_id = ? ORDER BY created_at ASC LIMIT ?`).all(
      turnId, tenantId, userId, Math.min(100, Math.max(1, limit)),
    ) as Array<Record<string, unknown>>;
  }

  createApiSkillProposal(input: { proposalId: string; tenantId?: string; skillName: string; kind: string; version: string; draft: Record<string, unknown>; reason: string; createdBy: string; approvalId?: string }): void {
    this.db.prepare(`INSERT INTO api_skill_proposals (proposal_id, tenant_id, skill_name, kind, version, draft_json, reason, status, approval_id, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?)`).run(
      input.proposalId, input.tenantId ?? "", input.skillName, input.kind, input.version, JSON.stringify(input.draft), input.reason, input.approvalId ?? null, input.createdBy, this.nowIso, this.nowIso,
    );
  }

  getApiSkillProposal(proposalId: string): Record<string, unknown> | null {
    return (this.db.prepare(`SELECT * FROM api_skill_proposals WHERE proposal_id = ?`).get(proposalId) as Record<string, unknown> | undefined) ?? null;
  }

  listApiSkillProposals(skillName?: string, tenantId?: string): Array<Record<string, unknown>> {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (skillName) { clauses.push("skill_name = ?"); params.push(skillName); }
    if (tenantId) { clauses.push("tenant_id = ?"); params.push(tenantId); }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    return this.db.prepare(`SELECT * FROM api_skill_proposals ${where} ORDER BY created_at DESC LIMIT 100`).all(...params) as Array<Record<string, unknown>>;
  }

  updateApiSkillProposalStatus(proposalId: string, status: string, approvalId?: string): boolean {
    return this.db.prepare(`UPDATE api_skill_proposals SET status = ?, approval_id = COALESCE(?, approval_id), updated_at = ? WHERE proposal_id = ?`).run(status, approvalId ?? null, this.nowIso, proposalId).changes > 0;
  }

  listRecentApiSkillCaptures(tenantId: string, userId: string, limit = 100): Array<Record<string, unknown>> {
    return this.db
      .prepare(`SELECT capture_id, turn_id, call_json, created_at FROM api_skill_captures WHERE tenant_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT ?`)
      .all(tenantId, userId, Math.min(200, Math.max(1, limit))) as Array<Record<string, unknown>>;
  }

  upsertCliSkillVersion(input: {
    tenantId: string;
    skillName: string;
    version: string;
    scopeType?: string;
    scopeId?: string;
    displayName?: string;
    description?: string;
    manifestJson: string;
    toolYaml: string;
    skillMd: string;
    inputSchemaJson?: string;
    outputSchemaJson?: string;
    packageDir: string;
    entrypoint: string;
    contentHash: string;
    packageHash?: string;
    signature?: string;
    sourceType?: string;
    sourceMetaJson?: string;
    testReportJson?: string;
    status?: string;
    createdBy: string;
  }): void {
    const ts = this.nowIso;
    this.db.prepare(
      `INSERT INTO cli_skills
       (tenant_id, skill_name, version, scope_type, scope_id, display_name, description, manifest_json, tool_yaml, skill_md,
        input_schema_json, output_schema_json, package_dir, entrypoint, package_hash, content_hash, signature, source_type, source_meta_json,
        test_report_json, status, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(tenant_id, skill_name, version) DO UPDATE SET
         scope_type = excluded.scope_type,
         scope_id = excluded.scope_id,
         display_name = excluded.display_name,
         description = excluded.description,
         manifest_json = excluded.manifest_json,
         tool_yaml = excluded.tool_yaml,
         skill_md = excluded.skill_md,
         input_schema_json = excluded.input_schema_json,
         output_schema_json = excluded.output_schema_json,
         package_dir = excluded.package_dir,
         entrypoint = excluded.entrypoint,
         package_hash = excluded.package_hash,
         content_hash = excluded.content_hash,
         signature = excluded.signature,
         source_type = excluded.source_type,
         source_meta_json = excluded.source_meta_json,
         test_report_json = excluded.test_report_json,
         status = excluded.status,
         created_by = excluded.created_by,
         updated_at = excluded.updated_at`,
    ).run(
      input.tenantId,
      input.skillName,
      input.version,
      input.scopeType ?? "tenant",
      input.scopeId ?? input.tenantId,
      input.displayName ?? null,
      input.description ?? null,
      input.manifestJson,
      input.toolYaml,
      input.skillMd,
      input.inputSchemaJson ?? null,
      input.outputSchemaJson ?? null,
      input.packageDir,
      input.entrypoint,
      input.packageHash ?? input.contentHash,
      input.contentHash,
      input.signature ?? null,
      input.sourceType ?? "explicit",
      input.sourceMetaJson ?? null,
      input.testReportJson ?? null,
      input.status ?? "draft",
      input.createdBy,
      ts,
      ts,
    );
  }

  getCliSkillVersion(tenantId: string, skillName: string, version: string): Record<string, unknown> | null {
    return (this.db.prepare(`SELECT * FROM cli_skills WHERE tenant_id = ? AND skill_name = ? AND version = ?`).get(tenantId, skillName, version) as Record<string, unknown> | undefined) ?? null;
  }

  updateCliSkillStatus(tenantId: string, skillName: string, version: string, status: string, testReportJson?: string): boolean {
    return this.db
      .prepare(`UPDATE cli_skills SET status = ?, test_report_json = COALESCE(?, test_report_json), updated_at = ? WHERE tenant_id = ? AND skill_name = ? AND version = ?`)
      .run(status, testReportJson ?? null, this.nowIso, tenantId, skillName, version).changes > 0;
  }

  activateCliSkillVersion(tenantId: string, skillName: string, version: string): boolean {
    return this.runInTransaction(() => {
      const row = this.db.prepare(`SELECT * FROM cli_skills WHERE tenant_id = ? AND skill_name = ? AND version = ?`).get(tenantId, skillName, version) as Record<string, unknown> | undefined;
      if (!row) return false;
      if (String(row.status) === "deleted") return false;
      this.db.prepare(`UPDATE cli_skills SET status = 'superseded', updated_at = ? WHERE tenant_id = ? AND skill_name = ? AND status = 'active' AND version <> ?`).run(this.nowIso, tenantId, skillName, version);
      this.db.prepare(`UPDATE cli_skills SET status = 'active', updated_at = ? WHERE tenant_id = ? AND skill_name = ? AND version = ?`).run(this.nowIso, tenantId, skillName, version);
      return true;
    });
  }

  getActiveCliSkill(tenantId: string, skillName: string): Record<string, unknown> | null {
    return (this.db.prepare(`SELECT * FROM cli_skills WHERE tenant_id = ? AND skill_name = ? AND status = 'active' ORDER BY rowid DESC LIMIT 1`).get(tenantId, skillName) as Record<string, unknown> | undefined) ?? null;
  }

  listCliSkills(tenantId: string): Array<Record<string, unknown>> {
    return this.db.prepare(`SELECT * FROM cli_skills WHERE tenant_id = ? AND status = 'active' ORDER BY skill_name ASC, created_at DESC`).all(tenantId) as Array<Record<string, unknown>>;
  }

  listAllCliSkillRows(tenantId: string): Array<Record<string, unknown>> {
    return this.db.prepare(`SELECT * FROM cli_skills WHERE tenant_id = ? ORDER BY rowid ASC`).all(tenantId) as Array<Record<string, unknown>>;
  }

  listCliSkillVersions(tenantId: string, skillName: string, includeDeleted = false): Array<Record<string, unknown>> {
    if (includeDeleted) {
      return this.db.prepare(`SELECT * FROM cli_skills WHERE tenant_id = ? AND skill_name = ? ORDER BY rowid DESC`).all(tenantId, skillName) as Array<Record<string, unknown>>;
    }
    return this.db.prepare(`SELECT * FROM cli_skills WHERE tenant_id = ? AND skill_name = ? AND status <> 'deleted' ORDER BY rowid DESC`).all(tenantId, skillName) as Array<Record<string, unknown>>;
  }

  getPreviousCliSkillVersion(tenantId: string, skillName: string, excludeVersion: string): Record<string, unknown> | null {
    return (
      (this.db
        .prepare(
          `SELECT * FROM cli_skills
           WHERE tenant_id = ? AND skill_name = ? AND version <> ? AND status IN ('superseded', 'tested', 'deprecated')
           ORDER BY rowid DESC LIMIT 1`,
        )
        .get(tenantId, skillName, excludeVersion) as Record<string, unknown> | undefined) ?? null
    );
  }

  listCliSkillVersionsByStatus(tenantId: string, skillName: string, statuses: string[]): Array<Record<string, unknown>> {
    if (statuses.length === 0) return [];
    const placeholders = statuses.map(() => "?").join(", ");
    return this.db
      .prepare(`SELECT * FROM cli_skills WHERE tenant_id = ? AND skill_name = ? AND status IN (${placeholders}) ORDER BY rowid ASC`)
      .all(tenantId, skillName, ...statuses) as Array<Record<string, unknown>>;
  }

  listExpiredCliSkillVersions(tenantId: string, olderThanIso: string, statuses: string[]): Array<Record<string, unknown>> {
    if (statuses.length === 0) return [];
    const placeholders = statuses.map(() => "?").join(", ");
    return this.db
      .prepare(`SELECT * FROM cli_skills WHERE tenant_id = ? AND status IN (${placeholders}) AND updated_at < ? ORDER BY rowid ASC`)
      .all(tenantId, ...statuses, olderThanIso) as Array<Record<string, unknown>>;
  }

  markCliSkillsDeleted(tenantId: string, skillName: string): Array<Record<string, unknown>> {
    return this.runInTransaction(() => {
      const rows = this.listCliSkillVersions(tenantId, skillName);
      this.db.prepare(`UPDATE cli_skills SET status = 'deleted', updated_at = ? WHERE tenant_id = ? AND skill_name = ?`).run(this.nowIso, tenantId, skillName);
      return rows;
    });
  }

  deleteCliSkillVersionRow(tenantId: string, skillName: string, version: string): boolean {
    return this.db.prepare(`DELETE FROM cli_skills WHERE tenant_id = ? AND skill_name = ? AND version = ?`).run(tenantId, skillName, version).changes > 0;
  }

  recordCliSkillRun(input: {
    runId: string;
    tenantId: string;
    skillName: string;
    version: string;
    operationId: string;
    status: string;
    exitCode?: number;
    durationMs: number;
    errorCode?: string;
    createdBy: string;
  }): void {
    this.db.prepare(`INSERT INTO cli_skill_runs (run_id, tenant_id, skill_name, version, operation_id, status, exit_code, duration_ms, error_code, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      input.runId,
      input.tenantId,
      input.skillName,
      input.version,
      input.operationId,
      input.status,
      input.exitCode ?? null,
      Math.round(input.durationMs),
      input.errorCode ?? null,
      input.createdBy,
      this.nowIso,
    );
  }

  listCliSkillRuns(tenantId: string, skillName: string, limit = 50, userId?: string): Array<Record<string, unknown>> {
    const cap = Math.min(200, Math.max(1, limit));
    if (userId) {
      return this.db.prepare(`SELECT * FROM cli_skill_runs WHERE tenant_id = ? AND skill_name = ? AND created_by = ? ORDER BY created_at DESC LIMIT ?`).all(tenantId, skillName, userId, cap) as Array<Record<string, unknown>>;
    }
    return this.db.prepare(`SELECT * FROM cli_skill_runs WHERE tenant_id = ? AND skill_name = ? ORDER BY created_at DESC LIMIT ?`).all(tenantId, skillName, cap) as Array<Record<string, unknown>>;
  }

  createCliSkillExecution(input: {
    executionId: string;
    tenantId: string;
    userId: string;
    skillName: string;
    version: string;
    operationId?: string;
    parentExecutionId?: string;
    subagentRunId?: string;
    kind?: string;
    status: string;
    sourceCode?: string;
    inputJson?: string;
    argsHash?: string;
    sandboxReportJson?: string;
    limitsJson?: string;
    idempotencyKey?: string;
  }): void {
    this.db
      .prepare(
        `INSERT INTO cli_skill_executions
         (execution_id, tenant_id, user_id, skill_name, version, operation_id, parent_execution_id, subagent_run_id, kind, status,
          source_code, input_json, args_hash, sandbox_report_json, limits_json, idempotency_key, created_at, started_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.executionId,
        input.tenantId,
        input.userId,
        input.skillName,
        input.version,
        input.operationId ?? null,
        input.parentExecutionId ?? null,
        input.subagentRunId ?? null,
        input.kind ?? "operation",
        input.status,
        input.sourceCode ?? null,
        input.inputJson ?? null,
        input.argsHash ?? null,
        input.sandboxReportJson ?? null,
        input.limitsJson ?? null,
        input.idempotencyKey ?? null,
        this.nowIso,
        input.status === "running" ? this.nowIso : null,
      );
  }

  getCliSkillExecution(tenantId: string, executionId: string): Record<string, unknown> | null {
    return (this.db.prepare(`SELECT * FROM cli_skill_executions WHERE tenant_id = ? AND execution_id = ?`).get(tenantId, executionId) as Record<string, unknown> | undefined) ?? null;
  }

  findCliSkillExecutionByIdempotencyKey(tenantId: string, idempotencyKey: string): Record<string, unknown> | null {
    return (
      (this.db.prepare(`SELECT * FROM cli_skill_executions WHERE tenant_id = ? AND idempotency_key = ? LIMIT 1`).get(tenantId, idempotencyKey) as Record<string, unknown> | undefined) ?? null
    );
  }

  updateCliSkillExecution(
    executionId: string,
    patch: {
      status?: string;
      resultJson?: string | null;
      resultArtifactId?: string | null;
      errorCode?: string | null;
      sandboxReportJson?: string | null;
      finishedAt?: string | null;
      startedAt?: string | null;
    },
  ): boolean {
    const sets: string[] = [];
    const values: unknown[] = [];
    if (patch.status !== undefined) {
      sets.push("status = ?");
      values.push(patch.status);
    }
    if (patch.resultJson !== undefined) {
      sets.push("result_json = ?");
      values.push(patch.resultJson);
    }
    if (patch.resultArtifactId !== undefined) {
      sets.push("result_artifact_id = ?");
      values.push(patch.resultArtifactId);
    }
    if (patch.errorCode !== undefined) {
      sets.push("error_code = ?");
      values.push(patch.errorCode);
    }
    if (patch.sandboxReportJson !== undefined) {
      sets.push("sandbox_report_json = ?");
      values.push(patch.sandboxReportJson);
    }
    if (patch.startedAt !== undefined) {
      sets.push("started_at = ?");
      values.push(patch.startedAt);
    }
    if (patch.finishedAt !== undefined) {
      sets.push("finished_at = ?");
      values.push(patch.finishedAt);
    }
    if (sets.length === 0) return false;
    values.push(executionId);
    return this.db.prepare(`UPDATE cli_skill_executions SET ${sets.join(", ")} WHERE execution_id = ?`).run(...values).changes > 0;
  }

  listCliSkillExecutions(tenantId: string, filters: { skillName?: string; status?: string; userId?: string; limit?: number } = {}): Array<Record<string, unknown>> {
    const where = ["tenant_id = ?"];
    const values: unknown[] = [tenantId];
    if (filters.userId) {
      where.push("user_id = ?");
      values.push(filters.userId);
    }
    if (filters.skillName) {
      where.push("skill_name = ?");
      values.push(filters.skillName);
    }
    if (filters.status) {
      where.push("status = ?");
      values.push(filters.status);
    }
    const limit = Math.min(200, Math.max(1, filters.limit ?? 50));
    return this.db
      .prepare(`SELECT * FROM cli_skill_executions WHERE ${where.join(" AND ")} ORDER BY created_at DESC LIMIT ?`)
      .all(...values, limit) as Array<Record<string, unknown>>;
  }

  listCliSkillExecutionsForSkill(tenantId: string, skillName: string, limit = 50, userId?: string): Array<Record<string, unknown>> {
    return this.listCliSkillExecutions(tenantId, { skillName, limit, ...(userId ? { userId } : {}) });
  }

  createCliSkillExecutionLog(input: {
    executionId: string;
    seq: number;
    connector: string;
    method: string;
    argsJson: string;
    argsHash?: string;
    resultJson?: string;
    resultArtifactId?: string;
    requiresApproval?: boolean;
    replayPolicy?: string;
    state: string;
    errorCode?: string;
  }): void {
    this.db
      .prepare(
        `INSERT INTO cli_skill_execution_log
         (execution_id, seq, connector, method, args_json, args_hash, result_json, result_artifact_id, requires_approval, replay_policy, state, error_code, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(execution_id, seq) DO UPDATE SET
           connector = excluded.connector,
           method = excluded.method,
           args_json = excluded.args_json,
           args_hash = excluded.args_hash,
           result_json = excluded.result_json,
           result_artifact_id = excluded.result_artifact_id,
           requires_approval = excluded.requires_approval,
           replay_policy = excluded.replay_policy,
           state = excluded.state,
           error_code = excluded.error_code`,
      )
      .run(
        input.executionId,
        input.seq,
        input.connector,
        input.method,
        input.argsJson,
        input.argsHash ?? null,
        input.resultJson ?? null,
        input.resultArtifactId ?? null,
        input.requiresApproval ? 1 : 0,
        input.replayPolicy ?? "replay",
        input.state,
        input.errorCode ?? null,
        this.nowIso,
      );
  }

  listCliSkillExecutionLog(executionId: string): Array<Record<string, unknown>> {
    return this.db.prepare(`SELECT * FROM cli_skill_execution_log WHERE execution_id = ? ORDER BY seq ASC`).all(executionId) as Array<Record<string, unknown>>;
  }

  getCliSkillExecutionLogEntry(executionId: string, seq: number): Record<string, unknown> | null {
    return (
      (this.db.prepare(`SELECT * FROM cli_skill_execution_log WHERE execution_id = ? AND seq = ?`).get(executionId, seq) as Record<string, unknown> | undefined) ?? null
    );
  }

  getNextCliSkillExecutionSeq(executionId: string): number {
    const row = this.db.prepare(`SELECT COALESCE(MAX(seq), 0) AS max_seq FROM cli_skill_execution_log WHERE execution_id = ?`).get(executionId) as { max_seq?: number } | undefined;
    return Number(row?.max_seq ?? 0) + 1;
  }

  markCliSkillLogApplied(input: { executionId: string; seq: number; resultJson?: string; resultArtifactId?: string }): void {
    this.db
      .prepare(`UPDATE cli_skill_execution_log SET state = 'applied', result_json = ?, result_artifact_id = ?, error_code = NULL WHERE execution_id = ? AND seq = ?`)
      .run(input.resultJson ?? null, input.resultArtifactId ?? null, input.executionId, input.seq);
  }

  markCliSkillLogState(input: { executionId: string; seq: number; state: string; errorCode?: string }): void {
    this.db
      .prepare(`UPDATE cli_skill_execution_log SET state = ?, error_code = ? WHERE execution_id = ? AND seq = ?`)
      .run(input.state, input.errorCode ?? null, input.executionId, input.seq);
  }

  createCliSkillApproval(input: {
    approvalId: string;
    tenantId: string;
    userId: string;
    executionId: string;
    seq: number;
    skillName: string;
    version: string;
    operationId: string;
    argsHash: string;
    expiresAt?: string;
  }): Record<string, unknown> {
    this.db
      .prepare(
        `INSERT INTO cli_skill_approvals
         (approval_id, tenant_id, user_id, execution_id, seq, skill_name, version, operation_id, args_hash, status, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
      )
      .run(
        input.approvalId,
        input.tenantId,
        input.userId,
        input.executionId,
        input.seq,
        input.skillName,
        input.version,
        input.operationId,
        input.argsHash,
        input.expiresAt ?? null,
        this.nowIso,
      );
    return this.db.prepare(`SELECT * FROM cli_skill_approvals WHERE approval_id = ?`).get(input.approvalId) as Record<string, unknown>;
  }

  getCliSkillApproval(approvalId: string): Record<string, unknown> | null {
    return (this.db.prepare(`SELECT * FROM cli_skill_approvals WHERE approval_id = ?`).get(approvalId) as Record<string, unknown> | undefined) ?? null;
  }

  getPendingCliSkillApproval(executionId: string): Record<string, unknown> | null {
    return (
      (this.db.prepare(`SELECT * FROM cli_skill_approvals WHERE execution_id = ? AND status = 'pending' ORDER BY seq DESC LIMIT 1`).get(executionId) as Record<string, unknown> | undefined) ?? null
    );
  }

  listCliSkillApprovalsForExecution(executionId: string): Array<Record<string, unknown>> {
    return this.db.prepare(`SELECT * FROM cli_skill_approvals WHERE execution_id = ? ORDER BY seq ASC`).all(executionId) as Array<Record<string, unknown>>;
  }

  decideCliSkillApproval(approvalId: string, status: string, decidedBy: string): boolean {
    return (
      this.db
        .prepare(`UPDATE cli_skill_approvals SET status = ?, decided_by = ?, decided_at = ? WHERE approval_id = ? AND status = 'pending'`)
        .run(status, decidedBy, this.nowIso, approvalId).changes > 0
    );
  }

  getCliSkillApprovalByExecutionSeq(executionId: string, seq: number): Record<string, unknown> | null {
    return (
      (this.db.prepare(`SELECT * FROM cli_skill_approvals WHERE execution_id = ? AND seq = ? ORDER BY created_at DESC LIMIT 1`).get(executionId, seq) as Record<string, unknown> | undefined) ?? null
    );
  }

  setCliSkillApprovalStatus(approvalId: string, status: string): boolean {
    return this.db.prepare(`UPDATE cli_skill_approvals SET status = ?, decided_at = COALESCE(decided_at, ?) WHERE approval_id = ?`).run(status, this.nowIso, approvalId).changes > 0;
  }

  saveCliSkillSnippet(input: {
    snippetId: string;
    tenantId: string;
    scopeType?: string;
    scopeId?: string;
    name: string;
    description?: string;
    code: string;
    inputSchemaJson?: string;
    connectorsJson?: string;
    createdBy: string;
  }): void {
    this.db
      .prepare(
        `INSERT INTO cli_skill_snippets
         (snippet_id, tenant_id, scope_type, scope_id, name, description, code, input_schema_json, connectors_json, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(tenant_id, name) DO UPDATE SET
           description = excluded.description,
           code = excluded.code,
           input_schema_json = excluded.input_schema_json,
           connectors_json = excluded.connectors_json,
           created_by = excluded.created_by`,
      )
      .run(
        input.snippetId,
        input.tenantId,
        input.scopeType ?? "tenant",
        input.scopeId ?? input.tenantId,
        input.name,
        input.description ?? null,
        input.code,
        input.inputSchemaJson ?? null,
        input.connectorsJson ?? null,
        input.createdBy,
        this.nowIso,
      );
  }

  getCliSkillSnippet(tenantId: string, name: string): Record<string, unknown> | null {
    return (this.db.prepare(`SELECT * FROM cli_skill_snippets WHERE tenant_id = ? AND name = ?`).get(tenantId, name) as Record<string, unknown> | undefined) ?? null;
  }

  listCliSkillSnippets(tenantId: string, limit = 50): Array<Record<string, unknown>> {
    return this.db.prepare(`SELECT * FROM cli_skill_snippets WHERE tenant_id = ? ORDER BY created_at DESC LIMIT ?`).all(tenantId, Math.min(200, Math.max(1, limit))) as Array<Record<string, unknown>>;
  }

  deleteCliSkillSnippet(tenantId: string, name: string): boolean {
    return this.db.prepare(`DELETE FROM cli_skill_snippets WHERE tenant_id = ? AND name = ?`).run(tenantId, name).changes > 0;
  }

  recordCliSkillTest(input: {
    testRunId: string;
    tenantId: string;
    skillName: string;
    version: string;
    caseName: string;
    status: string;
    exitCode?: number;
    reportJson?: string;
  }): void {
    this.db
      .prepare(
        `INSERT INTO cli_skill_tests (test_run_id, tenant_id, skill_name, version, case_name, status, exit_code, report_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.testRunId,
        input.tenantId,
        input.skillName,
        input.version,
        input.caseName,
        input.status,
        input.exitCode ?? null,
        input.reportJson ?? null,
        this.nowIso,
      );
  }

  listCliSkillTests(tenantId: string, skillName: string, version?: string, limit = 50): Array<Record<string, unknown>> {
    if (version) {
      return this.db
        .prepare(`SELECT * FROM cli_skill_tests WHERE tenant_id = ? AND skill_name = ? AND version = ? ORDER BY created_at DESC LIMIT ?`)
        .all(tenantId, skillName, version, Math.min(200, Math.max(1, limit))) as Array<Record<string, unknown>>;
    }
    return this.db.prepare(`SELECT * FROM cli_skill_tests WHERE tenant_id = ? AND skill_name = ? ORDER BY created_at DESC LIMIT ?`).all(tenantId, skillName, Math.min(200, Math.max(1, limit))) as Array<Record<string, unknown>>;
  }

  recordCliSkillArtifact(input: { artifactId: string; tenantId: string; executionId?: string; relativePath: string; bytes: number }): void {
    this.db
      .prepare(`INSERT INTO cli_skill_artifacts (artifact_id, tenant_id, execution_id, relative_path, bytes, created_at) VALUES (?, ?, ?, ?, ?, ?)`)
      .run(input.artifactId, input.tenantId, input.executionId ?? null, input.relativePath, input.bytes, this.nowIso);
  }

  getCliSkillArtifact(tenantId: string, artifactId: string): Record<string, unknown> | null {
    return (this.db.prepare(`SELECT * FROM cli_skill_artifacts WHERE tenant_id = ? AND artifact_id = ?`).get(tenantId, artifactId) as Record<string, unknown> | undefined) ?? null;
  }

  expirePendingCliSkillExecutions(tenantId: string, olderThanIso: string): Array<Record<string, unknown>> {
    return this.runInTransaction(() => {
      const rows = this.db
        .prepare(`SELECT * FROM cli_skill_executions WHERE tenant_id = ? AND status = 'paused' AND created_at < ?`)
        .all(tenantId, olderThanIso) as Array<Record<string, unknown>>;
      for (const row of rows) {
        const executionId = String(row.execution_id);
        this.db.prepare(`UPDATE cli_skill_executions SET status = 'error', error_code = 'approval_expired', finished_at = ? WHERE execution_id = ?`).run(this.nowIso, executionId);
        this.db.prepare(`UPDATE cli_skill_execution_log SET state = 'error', error_code = 'approval_expired' WHERE execution_id = ? AND state IN ('pending', 'executing')`).run(executionId);
        this.db.prepare(`UPDATE cli_skill_approvals SET status = 'expired', decided_at = ? WHERE execution_id = ? AND status = 'pending'`).run(this.nowIso, executionId);
      }
      return rows;
    });
  }

  upsertApiSkillVersion(input: { skillName: string; version: string; contentHash: string; toolYaml: string; skillMd: string; casesJson?: string; status: string; createdBy: string }): void {
    this.db.prepare(`INSERT INTO api_skill_versions (skill_name, version, content_hash, tool_yaml, skill_md, cases_json, status, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(skill_name, version) DO UPDATE SET content_hash = excluded.content_hash, tool_yaml = excluded.tool_yaml, skill_md = excluded.skill_md, cases_json = excluded.cases_json, status = excluded.status`).run(
      input.skillName, input.version, input.contentHash, input.toolYaml, input.skillMd, input.casesJson ?? "{}", input.status, input.createdBy, this.nowIso,
    );
  }

  activateApiSkillVersion(skillName: string, version: string): boolean {
    const tx = this.db.transaction(() => {
      const exists = this.db.prepare(`SELECT 1 FROM api_skill_versions WHERE skill_name = ? AND version = ?`).get(skillName, version);
      if (!exists) return false;
      this.db.prepare(`UPDATE api_skill_versions SET status = 'superseded' WHERE skill_name = ? AND status = 'active' AND version != ?`).run(skillName, version);
      this.db.prepare(`UPDATE api_skill_versions SET status = 'active' WHERE skill_name = ? AND version = ?`).run(skillName, version);
      return true;
    });
    return tx();
  }

  getApiSkillVersion(skillName: string, version: string): Record<string, unknown> | null {
    return (this.db.prepare(`SELECT * FROM api_skill_versions WHERE skill_name = ? AND version = ?`).get(skillName, version) as Record<string, unknown> | undefined) ?? null;
  }

  getActiveApiSkillVersion(skillName: string): Record<string, unknown> | null {
    return (this.db.prepare(`SELECT * FROM api_skill_versions WHERE skill_name = ? AND status = 'active' ORDER BY created_at DESC LIMIT 1`).get(skillName) as Record<string, unknown> | undefined) ?? null;
  }

  listApiSkillVersions(skillName: string): Array<Record<string, unknown>> {
    return this.db.prepare(`SELECT skill_name, version, content_hash, status, created_by, created_at FROM api_skill_versions WHERE skill_name = ? ORDER BY created_at DESC LIMIT 100`).all(skillName) as Array<Record<string, unknown>>;
  }

  recordApiSkillRun(input: { runId: string; tenantId?: string; skillName: string; version: string; operationId: string; status: string; httpStatus?: number; latencyMs: number; errorCode?: string; createdBy: string }): void {
    this.db.prepare(`INSERT INTO api_skill_runs (run_id, tenant_id, skill_name, version, operation_id, status, http_status, latency_ms, error_code, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      input.runId, input.tenantId ?? "", input.skillName, input.version, input.operationId, input.status, input.httpStatus ?? null, Math.round(input.latencyMs), input.errorCode ?? null, input.createdBy, this.nowIso,
    );
  }

  listApiSkillRuns(skillName: string, limit = 50, tenantId?: string): Array<Record<string, unknown>> {
    if (tenantId) return this.db.prepare(`SELECT * FROM api_skill_runs WHERE skill_name = ? AND tenant_id = ? ORDER BY created_at DESC LIMIT ?`).all(skillName, tenantId, Math.min(100, Math.max(1, limit))) as Array<Record<string, unknown>>;
    return this.db.prepare(`SELECT * FROM api_skill_runs WHERE skill_name = ? ORDER BY created_at DESC LIMIT ?`).all(skillName, Math.min(100, Math.max(1, limit))) as Array<Record<string, unknown>>;
  }

  deleteExpiredLiveSessions(cutoffIso: string): number {
    this.db.prepare(`UPDATE live_sessions SET status = 'expired', closed_at = ?, close_reason = 'retention_expired' WHERE status = 'active' AND last_activity_at < ?`).run(this.nowIso, cutoffIso);
    const ids = this.db.prepare(`SELECT session_id FROM live_sessions WHERE status IN ('closed','expired') AND last_activity_at < ?`).all(cutoffIso) as Array<{ session_id: string }>;
    if (ids.length === 0) return 0;
    const removeEvents = this.db.prepare(`DELETE FROM live_session_events WHERE session_id = ?`);
    const removeSession = this.db.prepare(`DELETE FROM live_sessions WHERE session_id = ?`);
    const tx = this.db.transaction(() => {
      for (const row of ids) {
        removeEvents.run(row.session_id);
        removeSession.run(row.session_id);
      }
    });
    tx();
    return ids.length;
  }
}

export function toPublicProvider(config: ProviderConfig): ProviderConfigPublic {
  const { apiKeyEncrypted, keyHint, ...rest } = config;
  return {
    ...rest,
    hasApiKey: Boolean(apiKeyEncrypted),
    // R-36: hint comes from the plaintext key tail stored at creation, not from ciphertext bytes.
    ...(apiKeyEncrypted ? { keyHint: keyHint ? `••••${keyHint}` : "••••" } : {}),
  };
}

export function openSecretaryStore(dbPath?: string, now?: () => Date): SecretaryStore {
  return new SecretaryStore(dbPath, now);
}
