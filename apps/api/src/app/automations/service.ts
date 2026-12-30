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
  recipe: {
    prompt: string;
    conversationId?: string;
    operationMode?: "act" | "plan";
    context?: "isolated" | "conversation";
    attachHistory?: boolean;
    delivery?: {
      to?: Array<{ type: "conversation"; id: string }>;
      notify?: "always" | "on_condition";
      condition?: string;
    };
  };
  timezone?: string;
  mode?: "exclusive" | "concurrent";
  maxBudgetUsd?: number | null;
  maxIterations?: number;
}

function parseJsonRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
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
  const delivery = input.data.recipe.delivery;
  if (delivery?.notify === "on_condition" && !delivery.condition?.trim()) throw new Error("automation_condition_required");
  const context = input.data.recipe.context ?? "isolated";
  if (input.data.recipe.attachHistory === true && context === "isolated") throw new Error("automation_attach_history_requires_conversation");
  const nextRunAt = computeNextRun(input.data.triggerType, trigger, timezone);
  const recipe = {
    prompt: input.data.recipe.prompt,
    ...(input.data.recipe.conversationId ? { conversationId: input.data.recipe.conversationId } : {}),
    operationMode: input.data.recipe.operationMode ?? "act",
    context,
    ...(input.data.recipe.attachHistory !== undefined ? { attachHistory: input.data.recipe.attachHistory } : {}),
    ...(delivery ? { delivery } : {}),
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

export function updateAutomation(
  store: SecretaryStore,
  input: {
    automationId: string;
    tenantId: string;
    userId: string;
    data: { name?: string; cron?: string; timezone?: string; prompt?: string };
  },
): Record<string, unknown> | null {
  const existing = store.getAutomation(input.automationId, input.tenantId);
  if (!existing) return null;
  return store.db.transaction(() => {
    const recipe = parseJsonRecord(existing.recipe_json);
    const trigger = parseJsonRecord(existing.trigger_json);
    const timezone = input.data.timezone ?? String(existing.timezone ?? "Europe/Moscow");
    let nextRunAt = typeof existing.next_run_at === "string" ? existing.next_run_at : null;
    if (input.data.cron !== undefined) {
      trigger.cron = input.data.cron;
      nextRunAt = computeNextRun("schedule", trigger, timezone);
    } else if (input.data.timezone !== undefined && String(existing.trigger_type) === "schedule" && typeof trigger.cron === "string") {
      nextRunAt = computeNextRun("schedule", trigger, timezone);
    }
    if (input.data.prompt !== undefined) recipe.prompt = input.data.prompt;
    const name = input.data.name ?? String(existing.name ?? "");
    store.db
      .prepare(`UPDATE automations SET name = ?, trigger_json = ?, recipe_json = ?, timezone = ?, next_run_at = ?, updated_at = ? WHERE id = ? AND tenant_id = ?`)
      .run(name, JSON.stringify(trigger), JSON.stringify(recipe), timezone, nextRunAt, new Date().toISOString(), input.automationId, input.tenantId);
    store.appendAudit({ tenantId: input.tenantId, userId: input.userId, action: "automation.updated", targetType: "automation", targetId: input.automationId, meta: { fields: Object.keys(input.data) } });
    return store.getAutomation(input.automationId, input.tenantId);
  })();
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
  const rawPrompt = typeof recipe.prompt === "string" ? recipe.prompt.trim() : "";
  const triggerPrompt = typeof input.triggerInput?.prompt === "string" ? input.triggerInput.prompt.trim() : "";
  const prompt = triggerPrompt || rawPrompt;
  if (!prompt) return { skipped: "automation_prompt_missing" };
  const delivery = parseJsonRecord(recipe.delivery);
  const deliveryTo = Array.isArray(delivery.to)
    ? (delivery.to as Array<Record<string, unknown>>).filter((item) => item && item.type === "conversation" && typeof item.id === "string").map((item) => String(item.id))
    : [];
  for (const targetId of deliveryTo) {
    const target = store.getConversation(targetId);
    if (!target || target.tenantId !== input.tenantId || !store.canAccessConversation(targetId, input.tenantId, input.userId)) {
      return { skipped: "automation_delivery_forbidden" };
    }
  }
  const contextMode = recipe.context === "conversation" ? "conversation" : "isolated";
  let conversationId = "";
  if (contextMode === "conversation") {
    conversationId = typeof input.automation.conversation_id === "string" && input.automation.conversation_id
      ? input.automation.conversation_id
      : typeof recipe.conversationId === "string" && recipe.conversationId
        ? recipe.conversationId
        : "";
    if (!conversationId) {
      const conversation = store.createConversation({ tenantId: input.tenantId, userId: input.userId, channel: "pwa", title: `Automation: ${String(input.automation.name ?? automationId)}` });
      conversationId = conversation.id;
      store.db.prepare(`UPDATE automations SET conversation_id = ? WHERE id = ? AND tenant_id = ?`).run(conversationId, automationId, input.tenantId);
    }
  } else {
    const conversation = store.createConversation({ tenantId: input.tenantId, userId: input.userId, channel: "pwa", title: `Automation run: ${String(input.automation.name ?? automationId)}` });
    conversationId = conversation.id;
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
  const effectivePrompt = contextMode === "isolated"
    ? `Фоновый запуск автоматизации: истории чата нет, опирайся на инструкцию и память.\n\n${prompt}`
    : prompt;
  store.appendMessage({ conversationId, role: "user", content: effectivePrompt, authorId: input.userId });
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
    const mappedRun = mapDeliveryFields(run);
    if (!turnId || (run.status !== "queued" && run.status !== "running")) return mappedRun;
    const turn = store.getTurn(turnId);
    if (!turn) return mappedRun;
    const mapped = turn.status === "completed" ? "completed" : turn.status === "failed" || turn.status === "cancelled" || turn.status === "interrupted" ? "failed" : turn.status === "running" ? "running" : "queued";
    if (mapped === run.status) return mappedRun;
    store.finishAutomationRun(String(run.id), tenantId, { status: mapped, ...(turn.error ? { error: turn.error } : {}) });
    return { ...mappedRun, status: mapped };
  });
}

function parseStringArray(value: unknown): string[] {
  const parsed = typeof value === "string" && value ? (() => { try { const v: unknown = JSON.parse(value); return Array.isArray(v) ? v.map(String) : []; } catch { return []; } })() : [];
  return parsed;
}

function mapDeliveryFields(run: Record<string, unknown>): Record<string, unknown> {
  const deliveredRaw = parseStringArray(run.delivered_to);
  return {
    ...run,
    quiet: Number(run.quiet ?? 0) === 1,
    notified: Number(run.notified ?? 0) === 1,
    deliveredTo: deliveredRaw,
  };
}

export function finalizeAutomationRuns(store: SecretaryStore): number {
  const runs = store.db
    .prepare(`SELECT * FROM automation_runs WHERE status IN ('queued','running') AND turn_id IS NOT NULL ORDER BY created_at ASC LIMIT 100`)
    .all() as Array<Record<string, unknown>>;
  let finalized = 0;
  for (const run of runs) {
    const tenantId = String(run.tenant_id);
    const turnId = String(run.turn_id);
    const turn = store.getTurn(turnId);
    if (!turn) continue;
    if (turn.status === "queued" || turn.status === "running" || turn.status === "waiting_approval") continue;
    const automation = store.getAutomation(String(run.automation_id), tenantId);
    if (!automation) continue;
    const recipe = parseJsonRecord(automation.recipe_json);
    const delivery = parseJsonRecord(recipe.delivery);
    const notify = delivery.notify === "on_condition" ? "on_condition" : "always";
    const messages = store.listMessages(turn.conversationId, { limit: 100 });
    const assistant = [...messages].reverse().find((message) => message.role === "assistant" && message.turnId === turn.id);
    const content = assistant?.content?.trim() ?? "";
    const firstLine = content.split("\n")[0]?.trim() ?? "";
    if (turn.status === "completed" && notify === "on_condition" && (!content || content.includes("[[NO_NOTIFY]]"))) {
      store.setAutomationRunDelivery(String(run.id), tenantId, { quiet: true, notified: false, deliveredTo: [] });
      store.finishAutomationRun(String(run.id), tenantId, { status: "completed", output: { quiet: true } });
      store.appendAudit({ tenantId, userId: String(automation.user_id), action: "automation.run.quiet", targetType: "automation_run", targetId: String(run.id), meta: { automationId: String(automation.id) } });
      finalized += 1;
      continue;
    }
    if (turn.status !== "completed") {
      store.finishAutomationRun(String(run.id), tenantId, { status: "failed", ...(turn.error ? { error: turn.error } : {}) });
      finalized += 1;
      continue;
    }
    const configuredTargets = Array.isArray(delivery.to)
      ? (delivery.to as Array<Record<string, unknown>>).filter((item) => item && item.type === "conversation" && typeof item.id === "string").map((item) => String(item.id))
      : [];
    const fallbackTarget = typeof automation.conversation_id === "string" && automation.conversation_id
      ? automation.conversation_id
      : typeof recipe.conversationId === "string" && recipe.conversationId
        ? recipe.conversationId
        : turn.conversationId;
    const targets = configuredTargets.length > 0 ? configuredTargets : [fallbackTarget];
    const deliveredTo: string[] = [];
    for (const targetId of targets) {
      const target = store.getConversation(targetId);
      if (!target || target.tenantId !== tenantId || !store.canAccessConversation(targetId, tenantId, String(automation.user_id ?? ""))) continue;
      if (targetId !== turn.conversationId) {
        const cleanContent = firstLine.includes("[[NO_NOTIFY]]") ? content.split("\n").slice(1).join("\n").trim() : content;
        store.appendMessage({
          conversationId: targetId,
          role: "assistant",
          authorType: "assistant",
          content: cleanContent || "Готово.",
          metadata: { automationId: String(automation.id), runId: String(run.id), sourceConversationId: turn.conversationId },
        });
      }
      deliveredTo.push(targetId);
    }
    store.setAutomationRunDelivery(String(run.id), tenantId, { quiet: false, notified: true, deliveredTo });
    store.finishAutomationRun(String(run.id), tenantId, { status: "completed", output: { notified: true } });
    finalized += 1;
  }
  return finalized;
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
  finalizeAutomationRuns(store);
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
