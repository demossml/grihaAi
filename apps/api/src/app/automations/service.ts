import { createHmac, timingSafeEqual } from "node:crypto";
import type { SecretaryStore } from "@griha/secretary-data";
import type { AppSecretVault } from "@griha/secretary-data";
import { nextCronTime } from "@griha/workflows";

export interface AutomationCreateInput {
  name: string;
  description?: string;
  conversationId?: string;
  triggerType: "manual" | "schedule" | "one_off" | "event";
  trigger?: Record<string, unknown>;
  recipe: { prompt: string; conversationId?: string; operationMode?: "act" | "plan" };
  timezone?: string;
  mode?: "exclusive" | "concurrent";
  maxBudgetUsd?: number | null;
  maxIterations?: number;
}

function parseJsonRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== "string" || !value) return {};
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function computeNextRun(triggerType: string, trigger: Record<string, unknown>, timezone: string, from: Date = new Date()): string | null {
  if (triggerType === "schedule") {
    const cron = typeof trigger.cron === "string" ? trigger.cron : "";
    if (!cron) throw new Error("automation_cron_required");
    return nextCronTime(cron, from, timezone).toISOString();
  }
  if (triggerType === "one_off") {
    const runAt = typeof trigger.runAt === "string" ? trigger.runAt : "";
    const parsed = Date.parse(runAt);
    if (!Number.isFinite(parsed)) throw new Error("automation_run_at_invalid");
    return new Date(parsed).toISOString();
  }
  return null;
}

export function createAutomation(store: SecretaryStore, input: { tenantId: string; userId: string; data: AutomationCreateInput }): Record<string, unknown> {
  const timezone = input.data.timezone ?? "Europe/Moscow";
  const trigger = input.data.trigger ?? {};
  const nextRunAt = computeNextRun(input.data.triggerType, trigger, timezone);
  const recipe = {
    prompt: input.data.recipe.prompt,
    ...(input.data.recipe.conversationId ? { conversationId: input.data.recipe.conversationId } : {}),
    operationMode: input.data.recipe.operationMode ?? "act",
  };
  return store.createAutomation({
    tenantId: input.tenantId,
    userId: input.userId,
    ...(input.data.conversationId ? { conversationId: input.data.conversationId } : {}),
    name: input.data.name,
    ...(input.data.description ? { description: input.data.description } : {}),
    triggerType: input.data.triggerType,
    trigger,
    recipe,
    timezone,
    mode: input.data.mode ?? "exclusive",
    maxBudgetUsd: input.data.maxBudgetUsd ?? null,
    maxIterations: input.data.maxIterations ?? 20,
    nextRunAt,
  });
}

function triggerAutomationInner(store: SecretaryStore, input: { automation: Record<string, unknown>; tenantId: string; userId: string; triggerSource: string; triggerInput?: Record<string, unknown> }): { skipped?: string; run?: Record<string, unknown>; turnId?: string } {
  const automationId = String(input.automation.id);
  if (Number(input.automation.enabled ?? 0) !== 1) return { skipped: "automation_disabled" };
  const maxBudgetRaw = input.automation.max_budget_usd;
  const maxBudget = maxBudgetRaw === null || maxBudgetRaw === undefined ? null : Number(maxBudgetRaw);
  if (maxBudget !== null && Number.isFinite(maxBudget) && maxBudget >= 0) {
    const spentRow = store.db.prepare(`SELECT COALESCE(SUM(cost_usd), 0) AS total FROM automation_runs WHERE automation_id = ? AND tenant_id = ?`).get(automationId, input.tenantId) as { total?: number } | undefined;
    if (Number(spentRow?.total ?? 0) >= maxBudget) return { skipped: "automation_budget_exhausted" };
  }
  const mode = String(input.automation.mode ?? "exclusive");
  if (mode === "exclusive") {
    const running = store.listAutomationRuns(automationId, input.tenantId, 20).some((run) => run.status === "queued" || run.status === "running");
    if (running) return { skipped: "exclusive_run_active" };
  }
  const recipe = parseJsonRecord(input.automation.recipe_json);
  const prompt = typeof recipe.prompt === "string" ? recipe.prompt.trim() : "";
  if (!prompt) return { skipped: "automation_prompt_missing" };
  let conversationId = typeof input.automation.conversation_id === "string" && input.automation.conversation_id
    ? input.automation.conversation_id
    : typeof recipe.conversationId === "string" && recipe.conversationId
      ? recipe.conversationId
      : "";
  if (!conversationId) {
    const conversation = store.createConversation({ tenantId: input.tenantId, userId: input.userId, channel: "pwa", title: `Automation: ${String(input.automation.name ?? automationId)}` });
    conversationId = conversation.id;
    store.db.prepare(`UPDATE automations SET conversation_id = ? WHERE id = ? AND tenant_id = ?`).run(conversationId, automationId, input.tenantId);
  }
  const run = store.createAutomationRun({ automationId, tenantId: input.tenantId, triggerSource: input.triggerSource, input: input.triggerInput ?? {} });
  const runId = String(run.id);
  const turn = store.createTurn({
    conversationId,
    userId: input.userId,
    tenantId: input.tenantId,
    channel: "pwa",
    idempotencyKey: `automation:${automationId}:${runId}`,
    operationMode: recipe.operationMode === "plan" ? "plan" : "act",
  }).turn;
  store.appendMessage({ conversationId, role: "user", content: prompt, authorId: input.userId });
  store.appendEvent(turn.id, "turn.queued", { automationId, runId, source: input.triggerSource });
  store.db.prepare(`UPDATE automation_runs SET turn_id = ? WHERE id = ? AND tenant_id = ?`).run(turn.id, runId, input.tenantId);
  return { run: { ...run, turn_id: turn.id }, turnId: turn.id };
}

export function triggerAutomation(store: SecretaryStore, input: { automation: Record<string, unknown>; tenantId: string; userId: string; triggerSource: string; triggerInput?: Record<string, unknown> }): { skipped?: string; run?: Record<string, unknown>; turnId?: string } {
  return store.db.transaction(() => triggerAutomationInner(store, input))();
}

export function refreshAutomationRuns(store: SecretaryStore, automationId: string, tenantId: string, limit = 50): Array<Record<string, unknown>> {
  const runs = store.listAutomationRuns(automationId, tenantId, limit);
  return runs.map((run) => {
    const turnId = typeof run.turn_id === "string" ? run.turn_id : "";
    if (!turnId || (run.status !== "queued" && run.status !== "running")) return run;
    const turn = store.getTurn(turnId);
    if (!turn) return run;
    const mapped = turn.status === "completed" ? "completed" : turn.status === "failed" || turn.status === "cancelled" || turn.status === "interrupted" ? "failed" : turn.status === "running" ? "running" : "queued";
    if (mapped === run.status) return run;
    store.finishAutomationRun(String(run.id), tenantId, { status: mapped, ...(turn.error ? { error: turn.error } : {}) });
    return { ...run, status: mapped };
  });
}

export function claimOneOffAutomation(
  store: SecretaryStore,
  input: { automationId: string; tenantId: string; nextRunAt: string },
): boolean {
  return store.db
    .prepare(`UPDATE automations SET enabled = 0, next_run_at = NULL WHERE id = ? AND tenant_id = ? AND enabled = 1 AND next_run_at = ?`)
    .run(input.automationId, input.tenantId, input.nextRunAt).changes > 0;
}

export function processDueAutomations(store: SecretaryStore, now: Date = new Date(), limit = 20): number {
  const rows = store.db.prepare(`SELECT * FROM automations WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ? ORDER BY next_run_at ASC LIMIT ?`).all(now.toISOString(), Math.min(100, Math.max(1, limit))) as Array<Record<string, unknown>>;
  let processed = 0;
  for (const automation of rows) {
    const automationId = String(automation.id);
    const tenantId = String(automation.tenant_id);
    const userId = String(automation.user_id);
    const trigger = parseJsonRecord(automation.trigger_json);
    const triggerType = String(automation.trigger_type ?? "manual");
    let oneOffTriggered = false;
    if (triggerType === "one_off") {
      if (!claimOneOffAutomation(store, { automationId, tenantId, nextRunAt: String(automation.next_run_at) })) continue;
      oneOffTriggered = true;
    } else if (triggerType === "schedule" && typeof trigger.cron === "string") {
      try {
        const next = nextCronTime(trigger.cron, now, String(automation.timezone ?? "Europe/Moscow"));
        const claimed = store.db
          .prepare(`UPDATE automations SET next_run_at = ? WHERE id = ? AND tenant_id = ? AND enabled = 1 AND next_run_at = ?`)
          .run(next.toISOString(), automationId, tenantId, automation.next_run_at).changes;
        if (!claimed) continue;
      } catch {
        store.setAutomationEnabled(automationId, tenantId, false);
        store.setAutomationNextRun(automationId, tenantId, null);
      }
    } else {
      store.setAutomationNextRun(automationId, tenantId, null);
    }
    const result = triggerAutomation(store, { automation, tenantId, userId, triggerSource: oneOffTriggered ? "one_off" : "schedule" });
    if (oneOffTriggered && result.run) {
      store.setAutomationEnabled(automationId, tenantId, false);
      store.setAutomationNextRun(automationId, tenantId, null);
    }
    store.appendAudit({ tenantId, userId, action: "automation.scheduled_trigger", targetType: "automation", targetId: automationId, meta: { runId: result.run?.id ?? null, skipped: result.skipped ?? null } });
    if (result.run) processed += 1;
  }
  return processed;
}

export function verifyAutomationWebhook(input: { store: SecretaryStore; vault?: AppSecretVault; automation: Record<string, unknown>; rawBody: string; headers: Record<string, string | undefined> }): { ok: true; eventId: string } | { ok: false; error: string } {
  const signature = input.headers["x-griha-signature"] ?? "";
  const timestamp = input.headers["x-griha-timestamp"] ?? "";
  const eventId = input.headers["x-griha-event-id"] ?? "";
  if (!signature || !timestamp || !eventId) return { ok: false, error: "signature_headers_required" };
  const tsMs = Number(timestamp) * 1000;
  if (!Number.isFinite(tsMs) || Math.abs(Date.now() - tsMs) > 300_000) return { ok: false, error: "signature_timestamp_invalid" };
  const keys = input.store.listAutomationWebhookKeys(String(input.automation.id), String(input.automation.tenant_id));
  if (keys.length === 0) return { ok: false, error: "webhook_key_missing" };
  const expected = signature.startsWith("sha256=") ? signature.slice(7) : "";
  if (!expected) return { ok: false, error: "signature_format_invalid" };
  for (const key of keys) {
    const ref = String(key.secret_ref ?? "");
    const secret = input.vault?.resolveRef({ tenantId: String(input.automation.tenant_id), userId: String(input.automation.user_id), ref });
    if (!secret) continue;
    const mac = createHmac("sha256", secret).update(`${timestamp}.${input.rawBody}`).digest("hex");
    const a = Buffer.from(expected, "utf8");
    const b = Buffer.from(mac, "utf8");
    if (a.length === b.length && timingSafeEqual(a, b)) {
      if (input.store.hasAutomationWebhookEvent(String(input.automation.id), eventId)) return { ok: false, error: "webhook_replay" };
      input.store.recordAutomationWebhookEvent(String(input.automation.id), String(input.automation.tenant_id), eventId);
      return { ok: true, eventId };
    }
  }
  return { ok: false, error: "signature_invalid" };
}
