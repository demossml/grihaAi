import { esc, fmtDate } from "../lib/html.js";

export interface ControlAutomation {
  id: string;
  name: string;
  description?: string;
  trigger_type?: string;
  trigger_json?: string;
  timezone?: string;
  enabled?: number | boolean;
  next_run_at?: string | null;
  created_at?: string;
}
export interface ControlGoal {
  id: string;
  title: string;
  objective: string;
  status: string;
  tokens_used?: number;
  max_tokens?: number | null;
  no_progress_count?: number;
  updated_at?: string;
}
export interface ControlProgress {
  tasks: { total: number; open: number };
  goals: { total: number; active: number };
  automations: { total: number; enabled: number };
  usage: { calls: number; inputTokens: number; cacheHitRate: number; totalCostUsd: number; retries: number };
}
export interface ControlPlan {
  id: string;
  title: string;
  goal: string;
  status: string;
  conversation_id?: string;
  created_at?: string;
  updated_at?: string;
}
export interface ControlAgentProfile {
  id: string;
  name: string;
  description?: string;
  instructions?: string;
  model_role?: string;
  enabled?: number | boolean;
}
export interface ControlWorkspace {
  id: string;
  name: string;
  path: string;
  status?: string;
}
export interface ControlHook {
  id: string;
  name: string;
  event: string;
  matcher?: string | null;
  handler_json?: string;
  enabled?: number | boolean;
  created_at?: string;
}
export interface ControlPlugin {
  id?: string;
  name: string;
  version: string;
  status?: string;
  source?: string;
  source_ref?: string;
  capabilities_json?: string;
}
export interface ControlPermissionProfile {
  id: string;
  name: string;
  mode: string;
  max_risk_auto: string;
}
export interface ControlGuardianReview {
  id: string;
  approval_id: string;
  mode: string;
  decision: string;
  confidence: number;
  reason?: string;
  created_at?: string;
}
export interface ControlRuntimeProfile {
  id: string;
  name: string;
  enabled?: number | boolean;
  policy_json?: string;
}
export interface ControlPolicySet {
  id: string;
  name: string;
  scope_type?: string;
  version: number;
  enabled?: number | boolean;
  checksum?: string;
}
export interface ControlCachePolicy {
  id: string;
  provider_kind: string;
  model_pattern?: string;
  version: number;
  enabled?: number | boolean;
}
export interface ControlKanbanTask {
  id: string;
  workspace_id: string;
  title: string;
  status: string;
  branch?: string | null;
  worktree_path?: string | null;
}
export interface ControlWatchRule {
  id: string;
  workspace_id: string;
  path_glob: string;
  marker: string;
  enabled?: number | boolean;
  created_at?: string;
}
export interface ControlCheckpoint {
  id: string;
  kind?: string;
  file_count?: number;
  created_at?: string;
  git_ref?: string;
}

export interface ControlQaRun {
  id: string;
  skill: string;
  target: string;
  status: string;
  error_message?: string | null;
  created_at?: string;
}
export interface ControlState {
  automations: ControlAutomation[];
  goals: ControlGoal[];
  progress: ControlProgress | null;
  plans: ControlPlan[];
  agentProfiles: ControlAgentProfile[];
  workspaces: ControlWorkspace[];
  hooks: ControlHook[];
  plugins: ControlPlugin[];
  permissionProfiles: ControlPermissionProfile[];
  guardianReviews: ControlGuardianReview[];
  runtimeProfiles: ControlRuntimeProfile[];
  policySets: ControlPolicySet[];
  cachePolicies: ControlCachePolicy[];
  kanbanTasks: ControlKanbanTask[];
  watchRules: ControlWatchRule[];
  qaRuns: ControlQaRun[];
  checkpoints?: ControlCheckpoint[];
  selectedWorkspaceId: string | null;
}

export function emptyControlState(): ControlState {
  return {
    automations: [],
    goals: [],
    progress: null,
    plans: [],
    agentProfiles: [],
    workspaces: [],
    hooks: [],
    plugins: [],
    permissionProfiles: [],
    guardianReviews: [],
    runtimeProfiles: [],
    policySets: [],
    cachePolicies: [],
    kanbanTasks: [],
    watchRules: [],
    qaRuns: [],
    checkpoints: [],
    selectedWorkspaceId: null,
  };
}

function chip(status: string): string {
  const ok = ["active", "enabled", "completed", "consolidated", "approved", "done", "running"].includes(status);
  const bad = ["failed", "denied", "rejected", "blocked", "cancelled"].includes(status);
  return `<span class="chip ${ok ? "ok" : bad ? "danger" : "warn"}">${esc(status)}</span>`;
}

function workspaceOptions(workspaces: ControlWorkspace[], selectedId: string | null): string {
  if (workspaces.length === 0) return `<option value="">Нет workspace — добавьте в «Доступ к машине»</option>`;
  return workspaces.map((workspace) => `<option value="${esc(workspace.id)}"${selectedId === workspace.id ? " selected" : ""}>${esc(workspace.name)} · ${esc(workspace.path)}</option>`).join("");
}

export function automationsScreenHtml(input: {
  automations: ControlAutomation[];
  goals: ControlGoal[];
  progress: ControlProgress | null;
  draft?: { name?: string; cron?: string; prompt?: string; tz?: string; notify?: "always" | "on_condition" };
  conversations?: Array<{ id: string; title?: string }>;
}): string {
  const progress = input.progress;
  const draft = input.draft;
  const targetOptions = [
    `<option value="">Здесь (чат автоматизации)</option>`,
    ...(input.conversations ?? []).map((conv) => `<option value="${esc(conv.id)}">${esc(conv.title ?? conv.id)}</option>`),
  ].join("");
  const progressCard = progress
    ? `<div class="card">
        <div class="card-title">Прогресс и расход</div>
        <div class="tiny">Задачи: открыто ${progress.tasks.open} из ${progress.tasks.total} · Цели активны: ${progress.goals.active} из ${progress.goals.total} · Автоматизации включены: ${progress.automations.enabled} из ${progress.automations.total}</div>
        <div class="tiny">LLM-вызовы: ${progress.usage.calls} · input tokens: ${progress.usage.inputTokens} · cache hit: ${(progress.usage.cacheHitRate * 100).toFixed(1)}% · стоимость: $${progress.usage.totalCostUsd.toFixed(4)} · retries: ${progress.usage.retries}</div>
      </div>`
    : "";
  const automationRows = input.automations.length
    ? input.automations.map((automation) => `<div class="provider-item">
        <div class="row between"><b>${esc(automation.name)}</b>${chip(Number(automation.enabled ?? 1) === 1 ? "enabled" : "disabled")}</div>
        <div class="tiny">${esc(automation.trigger_type ?? "manual")} · ${esc(automation.timezone ?? "—")}${automation.next_run_at ? ` · следующий: ${esc(fmtDate(automation.next_run_at))}` : ""}</div>
        <div class="row-actions">
          <button class="btn small" type="button" data-action="control-automation-action" data-id="${esc(automation.id)}" data-op="trigger">Запустить</button>
          <button class="btn small sec" type="button" data-action="control-automation-action" data-id="${esc(automation.id)}" data-op="${Number(automation.enabled ?? 1) === 1 ? "pause" : "resume"}">${Number(automation.enabled ?? 1) === 1 ? "Пауза" : "Включить"}</button>
          <button class="btn small sec" type="button" data-action="control-automation-share" data-id="${esc(automation.id)}">Поделиться шаблоном</button>
          <button class="btn small sec" type="button" data-action="control-automation-delete" data-id="${esc(automation.id)}">Удалить</button>
        </div>
      </div>`).join("")
    : `<div class="empty"><div class="tiny">Автоматизаций пока нет</div></div>`;
  const goalRows = input.goals.length
    ? input.goals.map((goal) => `<div class="provider-item">
        <div class="row between"><b>${esc(goal.title)}</b>${chip(goal.status)}</div>
        <div class="tiny">${esc(goal.objective)}</div>
        <div class="tiny">Токены: ${goal.tokens_used ?? 0}${goal.max_tokens ? ` / ${goal.max_tokens}` : ""} · no-progress: ${goal.no_progress_count ?? 0}</div>
        <div class="row-actions">
          <button class="btn small sec" type="button" data-action="control-goal-action" data-id="${esc(goal.id)}" data-op="pause">Пауза</button>
          <button class="btn small" type="button" data-action="control-goal-action" data-id="${esc(goal.id)}" data-op="resume">Продолжить</button>
          <button class="btn small sec" type="button" data-action="control-goal-action" data-id="${esc(goal.id)}" data-op="complete">Завершить</button>
        </div>
      </div>`).join("")
    : `<div class="empty"><div class="tiny">Целей пока нет</div></div>`;
  return `${progressCard}
    <div class="card">
      <div class="card-title">Новая автоматизация</div>
      <label class="field-label">Название</label><input id="ctrl-auto-name" type="text" placeholder="Утренняя сводка" value="${esc(draft?.name ?? "")}" />
      <label class="field-label">Cron (5 полей)</label><input id="ctrl-auto-cron" type="text" placeholder="0 9 * * 1-5" value="${esc(draft?.cron ?? "")}" />
      <label class="field-label">Timezone</label><input id="ctrl-auto-tz" type="text" placeholder="Europe/Moscow" value="${esc(draft?.tz ?? "")}" />
      <label class="field-label">Prompt</label><textarea id="ctrl-auto-prompt" rows="2" placeholder="Собери сводку задач и напоминаний">${esc(draft?.prompt ?? "")}</textarea>
      <label class="field-label">Доставка</label>
      <select id="ctrl-auto-delivery-to">${targetOptions}</select>
      <label class="field-label">Уведомлять</label>
      <select id="ctrl-auto-delivery-notify">
        <option value="always"${draft?.notify === "on_condition" ? "" : " selected"}>Уведомлять всегда</option>
        <option value="on_condition"${draft?.notify === "on_condition" ? " selected" : ""}>Только если есть что сообщить</option>
      </select>
      <label class="field-label">Условие уведомления</label><textarea id="ctrl-auto-delivery-condition" rows="2" placeholder="Обязательно при «Только если есть что сообщить»"></textarea>
      <div class="btn-row"><button class="btn small" type="button" data-action="control-automation-create">Создать</button><button class="btn small sec" type="button" data-action="control-refresh">Обновить</button></div>
    </div>
    <div class="section-title">Автоматизации (${input.automations.length})</div><div class="card">${automationRows}</div>
    <div class="card">
      <div class="card-title">Новая цель</div>
      <label class="field-label">Название</label><input id="ctrl-goal-title" type="text" placeholder="Подготовить отчёт" />
      <label class="field-label">Objective</label><textarea id="ctrl-goal-objective" rows="2" placeholder="Что нужно сделать"></textarea>
      <label class="field-label">Definition of done</label><input id="ctrl-goal-done" type="text" placeholder="Критерий готовности" />
      <div class="btn-row"><button class="btn small" type="button" data-action="control-goal-create">Создать цель</button></div>
    </div>
    <div class="section-title">Цели (${input.goals.length})</div><div class="card">${goalRows}</div>`;
}

export function plansScreenHtml(input: { plans: ControlPlan[]; profiles: ControlAgentProfile[]; workspaces: ControlWorkspace[] }): string {
  const planRows = input.plans.length
    ? input.plans.map((plan) => `<div class="provider-item">
        <div class="row between"><b>${esc(plan.title)}</b>${chip(plan.status)}</div>
        <div class="tiny">${esc(plan.goal)}</div>
        ${plan.status === "pending_approval" ? `<div class="row-actions">
          <button class="btn small" type="button" data-action="control-plan-action" data-id="${esc(plan.id)}" data-op="approve">Утвердить</button>
          <button class="btn small sec" type="button" data-action="control-plan-action" data-id="${esc(plan.id)}" data-op="reject">Отклонить</button>
        </div>` : ""}
      </div>`).join("")
    : `<div class="empty"><div class="tiny">Планов пока нет</div></div>`;
  const profileRows = input.profiles.length
    ? input.profiles.map((profile) => `<div class="provider-item"><div class="row between"><b>${esc(profile.name)}</b>${chip(Number(profile.enabled ?? 1) === 1 ? "enabled" : "disabled")}</div><div class="tiny">${esc(profile.description ?? "")} · роль: ${esc(profile.model_role ?? "main")}</div><div class="tiny">${esc((profile.instructions ?? "").slice(0, 220))}</div></div>`).join("")
    : `<div class="empty"><div class="tiny">Профилей агентов пока нет</div></div>`;
  return `<div class="card">
      <div class="card-title">Новый профиль агента</div>
      <label class="field-label">Имя</label><input id="ctrl-profile-name" type="text" placeholder="Аналитик" />
      <label class="field-label">Модель-роль</label><select id="ctrl-profile-model"><option value="main">main</option><option value="fast">fast</option><option value="architect">architect</option><option value="editor">editor</option><option value="weak">weak</option><option value="vision">vision</option></select>
      <label class="field-label">Инструкции</label><textarea id="ctrl-profile-instructions" rows="3" placeholder="Ты специалист по налогам..."></textarea>
      <div class="btn-row"><button class="btn small" type="button" data-action="control-profile-create">Создать профиль</button></div>
    </div>
    <div class="section-title">Профили агентов (${input.profiles.length})</div><div class="card">${profileRows}</div>
    <div class="section-title">Планы (${input.plans.length})</div><div class="card">${planRows}</div>
    <div class="card flat"><div class="muted">Workspaces доступны в разделе «Доступ к машине»: ${input.workspaces.length}</div></div>`;
}

export function governanceScreenHtml(input: {
  hooks: ControlHook[];
  plugins: ControlPlugin[];
  permissionProfiles: ControlPermissionProfile[];
  guardianReviews: ControlGuardianReview[];
  runtimeProfiles: ControlRuntimeProfile[];
  policySets: ControlPolicySet[];
  cachePolicies: ControlCachePolicy[];
}): string {
  const hookRows = input.hooks.length
    ? input.hooks.map((hook) => `<div class="provider-item"><div class="row between"><b>${esc(hook.name)}</b><span class="chip">${esc(hook.event)}</span></div><div class="tiny">${esc(hook.handler_json ?? "")}</div><button class="btn small sec" type="button" data-action="control-hook-delete" data-id="${esc(hook.id)}">Удалить</button></div>`).join("")
    : `<div class="empty"><div class="tiny">Hooks пока нет</div></div>`;
  const pluginRows = input.plugins.length
    ? input.plugins.map((plugin) => `<div class="provider-item"><div class="row between"><b>${esc(plugin.name)} v${esc(plugin.version)}</b>${chip(plugin.status ?? "enabled")}</div><div class="tiny">${esc(plugin.source ?? "")} ${esc(plugin.source_ref ?? "")}</div><div class="row-actions"><button class="btn small sec" type="button" data-action="control-plugin-toggle" data-name="${esc(plugin.name)}" data-op="${String(plugin.status ?? "enabled") === "enabled" ? "disable" : "enable"}">${String(plugin.status ?? "enabled") === "enabled" ? "Выключить" : "Включить"}</button></div></div>`).join("")
    : `<div class="empty"><div class="tiny">Плагинов пока нет</div></div>`;
  const permissionRows = input.permissionProfiles.length
    ? input.permissionProfiles.map((profile) => `<div class="provider-item"><div class="row between"><b>${esc(profile.name)}</b><span class="chip">${esc(profile.mode)}</span></div><div class="tiny">auto max risk: ${esc(profile.max_risk_auto)}</div></div>`).join("")
    : `<div class="empty"><div class="tiny">Профилей прав пока нет</div></div>`;
  const reviewRows = input.guardianReviews.length
    ? input.guardianReviews.slice(0, 10).map((review) => `<div class="provider-item"><div class="row between"><b>${esc(review.approval_id)}</b>${chip(review.decision)}</div><div class="tiny">${esc(review.mode)} · confidence ${review.confidence} · ${esc(review.reason ?? "")}</div></div>`).join("")
    : `<div class="empty"><div class="tiny">Guardian-проверок пока нет</div></div>`;
  const runtimeRows = input.runtimeProfiles.length
    ? input.runtimeProfiles.map((profile) => `<div class="provider-item"><div class="row between"><b>${esc(profile.name)}</b>${chip(Number(profile.enabled ?? 1) === 1 ? "enabled" : "disabled")}</div><div class="tiny">${esc((profile.policy_json ?? "").slice(0, 260))}</div></div>`).join("")
    : `<div class="empty"><div class="tiny">Runtime-профилей пока нет</div></div>`;
  const policyRows = input.policySets.length
    ? input.policySets.map((set) => `<div class="provider-item"><div class="row between"><b>${esc(set.name)} v${set.version}</b>${chip(Number(set.enabled ?? 1) === 1 ? "enabled" : "disabled")}</div><div class="tiny">${esc(set.scope_type ?? "tenant")} · ${esc(set.checksum ?? "")}</div></div>`).join("")
    : `<div class="empty"><div class="tiny">Exec-policy наборов нет</div></div>`;
  const cacheRows = input.cachePolicies.length
    ? input.cachePolicies.map((policy) => `<div class="provider-item"><div class="row between"><b>${esc(policy.provider_kind)} · ${esc(policy.model_pattern ?? "*")}</b><span class="chip">v${policy.version}</span></div></div>`).join("")
    : `<div class="empty"><div class="tiny">Cache-политики не заданы (используются defaults)</div></div>`;
  return `<div class="section-title">Hooks (${input.hooks.length})</div>
    <div class="card">${hookRows}</div>
    <div class="card"><div class="card-title">Новый hook</div>
      <input id="ctrl-hook-name" placeholder="Имя" /><input id="ctrl-hook-event" placeholder="PreToolUse" />
      <input id="ctrl-hook-matcher" placeholder="regex matcher (опционально)" />
      <select id="ctrl-hook-action"><option value="allow">allow</option><option value="require_approval">require_approval</option><option value="deny">deny</option></select>
      <input id="ctrl-hook-reason" placeholder="Причина" />
      <button class="btn small" type="button" data-action="control-hook-create">Создать hook</button>
    </div>
    <div class="section-title">Плагины (${input.plugins.length})</div><div class="card">${pluginRows}</div>
    <div class="card"><div class="card-title">Установить локальный плагин</div><input id="ctrl-plugin-path" placeholder="/path/to/plugin" /><button class="btn small" type="button" data-action="control-plugin-install">Установить</button></div>
    <div class="section-title">Права и guardian (${input.permissionProfiles.length})</div><div class="card">${permissionRows}</div>
    <div class="card"><div class="card-title">Новый permission profile</div><input id="ctrl-perm-name" placeholder="Имя" /><select id="ctrl-perm-mode"><option value="smart">smart</option><option value="manual">manual</option><option value="auto">auto</option></select><select id="ctrl-perm-risk"><option value="low">max risk: low</option><option value="medium">max risk: medium</option></select><button class="btn small" type="button" data-action="control-permission-create">Создать</button></div>
    <div class="card"><div class="card-title">Проверить approval через guardian</div><input id="ctrl-guardian-approval" placeholder="approval id" /><select id="ctrl-guardian-mode"><option value="shadow">shadow</option><option value="enforce">enforce</option></select><button class="btn small" type="button" data-action="control-guardian-run">Проверить</button></div>
    <div class="card">${reviewRows}</div>
    <div class="section-title">Runtime/sandbox (${input.runtimeProfiles.length})</div><div class="card">${runtimeRows}</div>
    <div class="card"><div class="card-title">Новый runtime profile</div><input id="ctrl-runtime-name" placeholder="Имя" /><select id="ctrl-runtime-mode"><option value="workspace_write">workspace_write</option><option value="read_only">read_only</option><option value="host">host</option></select><input id="ctrl-runtime-roots" placeholder="workspace roots через запятую" /><button class="btn small" type="button" data-action="control-runtime-create">Создать</button></div>
    <div class="section-title">Exec policy (${input.policySets.length})</div><div class="card">${policyRows}</div>
    <div class="card"><div class="card-title">Новый exec policy set</div><input id="ctrl-policy-name" placeholder="Имя" /><textarea id="ctrl-policy-json" rows="3" placeholder='{"version":1,"defaultDecision":"prompt","rules":[]}'></textarea><button class="btn small" type="button" data-action="control-policy-create">Создать</button></div>
    <div class="section-title">Cache policy (${input.cachePolicies.length})</div><div class="card">${cacheRows}</div>
    <div class="card"><input id="ctrl-cache-kind" placeholder="provider kind (deepseek)" /><input id="ctrl-cache-model" placeholder="model pattern (*)" /><select id="ctrl-cache-mode"><option value="auto">auto</option><option value="breakpoints">breakpoints</option><option value="none">none</option></select><button class="btn small" type="button" data-action="control-cache-create">Создать cache policy</button></div>`;
}

export function workspaceOpsScreenHtml(input: {
  workspaces: ControlWorkspace[];
  selectedWorkspaceId: string | null;
  tasks: ControlKanbanTask[];
  watchRules: ControlWatchRule[];
  qaRuns: ControlQaRun[];
  checkpoints?: ControlCheckpoint[];
}): string {
  const options = workspaceOptions(input.workspaces, input.selectedWorkspaceId);
  const taskRows = input.tasks.length
    ? input.tasks.map((task) => `<div class="provider-item"><div class="row between"><b>${esc(task.title)}</b>${chip(task.status)}</div><div class="tiny">${esc(task.branch ?? "")} ${esc(task.worktree_path ?? "")}</div><div class="row-actions"><button class="btn small sec" type="button" data-action="control-task-status" data-id="${esc(task.id)}" data-status="in_progress">В работу</button><button class="btn small" type="button" data-action="control-task-status" data-id="${esc(task.id)}" data-status="done">Готово</button><button class="btn small sec" type="button" data-action="control-task-status" data-id="${esc(task.id)}" data-status="blocked">Блок</button></div></div>`).join("")
    : `<div class="empty"><div class="tiny">Kanban-задач нет</div></div>`;
  const watchRows = input.watchRules.length
    ? input.watchRules.map((rule) => `<div class="provider-item"><div class="row between"><b>${esc(rule.path_glob)}</b><span class="chip">${esc(rule.marker)}</span></div><div class="tiny">workspace: ${esc(rule.workspace_id)} · ${esc(fmtDate(rule.created_at ?? ""))}</div></div>`).join("")
    : `<div class="empty"><div class="tiny">Watch-правил нет</div></div>`;
  const checkpointRows = (input.checkpoints ?? []).length
    ? (input.checkpoints ?? []).map((checkpoint) => `<div class="provider-item"><div class="row between"><b>${esc(checkpoint.id)}</b><span class="chip">${esc(checkpoint.kind ?? "files")}</span></div><div class="tiny">${esc(fmtDate(checkpoint.created_at ?? ""))} · файлов: ${checkpoint.file_count ?? 0}</div><div class="row-actions"><button class="btn small sec" type="button" data-action="control-checkpoint-restore" data-id="${esc(checkpoint.id)}">Восстановить файлы</button></div></div>`).join("")
    : `<div class="empty"><div class="tiny">Чекпоинтов нет</div></div>`;
  const qaRows = input.qaRuns.length
    ? input.qaRuns.map((run) => `<div class="provider-item"><div class="row between"><b>${esc(run.target)}</b>${chip(run.status)}</div><div class="tiny">${esc(run.skill)} · ${esc(fmtDate(run.created_at ?? ""))}${run.error_message ? ` · ${esc(run.error_message)}` : ""}</div></div>`).join("")
    : `<div class="empty"><div class="tiny">QA-запусков нет</div></div>`;
  return `<div class="card">
      <div class="card-title">Workspace для операций</div>
      <select id="ctrl-workspace-id">${options}</select>
      <div class="btn-row"><button class="btn small sec" type="button" data-action="control-refresh">Обновить</button></div>
    </div>
    <div class="card"><div class="card-title">Новая Kanban-задача</div><input id="ctrl-task-title" placeholder="Задача" /><button class="btn small" type="button" data-action="control-task-create">Создать (git worktree)</button></div>
    <div class="section-title">Kanban (${input.tasks.length})</div><div class="card">${taskRows}</div>
    <div class="section-title">Checkpoints (${(input.checkpoints ?? []).length})</div>
    <div class="card"><div class="row-actions"><button class="btn small" type="button" data-action="control-checkpoint-create">Создать checkpoint</button></div>${checkpointRows}</div>
    <div class="section-title">Watch (${input.watchRules.length})</div><div class="card">${watchRows}</div>
    <div class="card"><div class="card-title">Новое watch-правило</div><input id="ctrl-watch-glob" placeholder="**/*.ts" /><input id="ctrl-watch-marker" placeholder="AI!" /><div class="btn-row"><button class="btn small" type="button" data-action="control-watch-create">Создать</button><button class="btn small sec" type="button" data-action="control-watch-scan">Сканировать</button></div></div>
    <div class="section-title">QA (${input.qaRuns.length})</div><div class="card">${qaRows}</div>
    <div class="card"><div class="card-title">Запуск QA</div><input id="ctrl-qa-target" placeholder="http://localhost:3000 или app://..." /><input id="ctrl-qa-skill" placeholder="qa" /><button class="btn small" type="button" data-action="control-qa-run">Запустить</button><div class="tiny">Требует GRIHA_QA_RUNNER=1 и GRIHA_QA_HARNESS.</div></div>`;
}
