import { buildAutomationTemplateUrl } from "../lib/automation-deeplink.js";

export interface ControlActionContext {
  apiFetch: <T>(path: string, options?: RequestInit) => Promise<T>;
  render: () => void;
  toast: (text: string, kind?: "ok" | "error") => void;
  readValue: (id: string) => string;
  loadCurrent: () => Promise<void>;
}

export async function handleControlAction(action: string, el: HTMLElement, ctx: ControlActionContext): Promise<boolean> {
  const { apiFetch, render, toast, readValue, loadCurrent } = ctx;
  const reload = async (): Promise<void> => {
    await loadCurrent();
    render();
  };
  switch (action) {
    case "control-refresh": {
      await reload();
      return true;
    }
    case "control-automation-create": {
      const name = readValue("ctrl-auto-name");
      const cron = readValue("ctrl-auto-cron");
      const timezone = readValue("ctrl-auto-tz") || "Europe/Moscow";
      const prompt = readValue("ctrl-auto-prompt");
      const notify = readValue("ctrl-auto-delivery-notify") === "on_condition" ? "on_condition" : "always";
      const condition = readValue("ctrl-auto-delivery-condition");
      const target = readValue("ctrl-auto-delivery-to");
      if (!name || !cron || !prompt) {
        toast("Укажите название, cron и prompt", "error");
        return true;
      }
      if (notify === "on_condition" && !condition) {
        toast("Укажите условие уведомления", "error");
        return true;
      }
      await apiFetch("/automations", {
        method: "POST",
        body: JSON.stringify({
          name,
          triggerType: "schedule",
          trigger: { cron },
          timezone,
          recipe: {
            prompt,
            operationMode: "act",
            delivery: {
              ...(target ? { to: [{ type: "conversation", id: target }] } : {}),
              notify,
              ...(notify === "on_condition" ? { condition } : {}),
            },
          },
        }),
      });
      toast("Автоматизация создана");
      await reload();
      return true;
    }
    case "control-automation-action": {
      const id = el.dataset.id ?? "";
      const op = el.dataset.op ?? "";
      if (!id || !op) return true;
      await apiFetch(`/automations/${encodeURIComponent(id)}/${encodeURIComponent(op)}`, { method: "POST", body: "{}" });
      toast("Готово");
      await reload();
      return true;
    }
    case "control-automation-delete": {
      const id = el.dataset.id ?? "";
      if (!id) return true;
      await apiFetch(`/automations/${encodeURIComponent(id)}`, { method: "DELETE" });
      toast("Удалено");
      await reload();
      return true;
    }
    case "control-automation-share": {
      const id = el.dataset.id ?? "";
      if (!id) return true;
      try {
        const res = await apiFetch<{ automation: { name: string; trigger_json?: string; recipe_json?: string; timezone?: string } }>(
          `/automations/${encodeURIComponent(id)}`,
        );
        const trigger = res.automation.trigger_json ? JSON.parse(res.automation.trigger_json) as Record<string, unknown> : {};
        const recipe = res.automation.recipe_json ? JSON.parse(res.automation.recipe_json) as Record<string, unknown> : {};
        const delivery = recipe.delivery && typeof recipe.delivery === "object" ? recipe.delivery as Record<string, unknown> : {};
        const url = buildAutomationTemplateUrl(
          { origin: location.origin, pathname: location.pathname },
          {
            name: res.automation.name ?? "",
            ...(typeof trigger.cron === "string" ? { cron: trigger.cron } : {}),
            prompt: typeof recipe.prompt === "string" ? recipe.prompt : "",
            ...(typeof res.automation.timezone === "string" ? { tz: res.automation.timezone } : {}),
            ...(delivery.notify === "on_condition" ? { notify: "on_condition" as const } : { notify: "always" as const }),
          },
        );
        try {
          await navigator.clipboard?.writeText(url);
        } catch {
          // clipboard may be unavailable on non-secure origins
        }
        toast("Ссылка-шаблон скопирована");
      } catch {
        toast("Не удалось создать ссылку-шаблон", "error");
      }
      return true;
    }
    case "control-goal-create": {
      const title = readValue("ctrl-goal-title");
      const objective = readValue("ctrl-goal-objective");
      const definitionOfDone = readValue("ctrl-goal-done");
      if (!title || !objective) {
        toast("Укажите название и objective", "error");
        return true;
      }
      await apiFetch("/goals", { method: "POST", body: JSON.stringify({ title, objective, ...(definitionOfDone ? { definitionOfDone } : {}) }) });
      toast("Цель создана");
      await reload();
      return true;
    }
    case "control-goal-action": {
      const id = el.dataset.id ?? "";
      const op = el.dataset.op ?? "";
      if (!id || !op) return true;
      await apiFetch(`/goals/${encodeURIComponent(id)}/${encodeURIComponent(op)}`, { method: "POST", body: "{}" });
      toast("Статус цели обновлён");
      await reload();
      return true;
    }
    case "control-plan-action": {
      const id = el.dataset.id ?? "";
      const op = el.dataset.op ?? "";
      if (!id || !op) return true;
      await apiFetch(`/plans/${encodeURIComponent(id)}/${encodeURIComponent(op)}`, { method: "POST", body: "{}" });
      toast(op === "approve" ? "План утверждён" : "План отклонён");
      await reload();
      return true;
    }
    case "control-profile-create": {
      const name = readValue("ctrl-profile-name");
      const instructions = readValue("ctrl-profile-instructions");
      const modelRole = readValue("ctrl-profile-model") || "main";
      if (!name || !instructions) {
        toast("Укажите имя и инструкции", "error");
        return true;
      }
      await apiFetch("/agent-profiles", { method: "POST", body: JSON.stringify({ name, instructions, modelRole }) });
      toast("Профиль создан");
      await reload();
      return true;
    }
    case "control-hook-create": {
      const name = readValue("ctrl-hook-name");
      const event = readValue("ctrl-hook-event");
      const matcher = readValue("ctrl-hook-matcher");
      const hookAction = readValue("ctrl-hook-action") || "allow";
      const reason = readValue("ctrl-hook-reason");
      if (!name || !event) {
        toast("Укажите имя и событие hook", "error");
        return true;
      }
      await apiFetch("/hooks", {
        method: "POST",
        body: JSON.stringify({ name, event, ...(matcher ? { matcher } : {}), handler: { type: "builtin", action: hookAction, ...(reason ? { reason } : {}) } }),
      });
      toast("Hook создан");
      await reload();
      return true;
    }
    case "control-hook-delete": {
      const id = el.dataset.id ?? "";
      if (!id) return true;
      await apiFetch(`/hooks/${encodeURIComponent(id)}`, { method: "DELETE" });
      toast("Hook удалён");
      await reload();
      return true;
    }
    case "control-plugin-install": {
      const sourcePath = readValue("ctrl-plugin-path");
      if (!sourcePath) {
        toast("Укажите путь к плагину", "error");
        return true;
      }
      await apiFetch("/plugins/install", { method: "POST", body: JSON.stringify({ sourcePath }) });
      toast("Плагин установлен");
      await reload();
      return true;
    }
    case "control-plugin-toggle": {
      const name = el.dataset.name ?? "";
      const op = el.dataset.op ?? "";
      if (!name || !op) return true;
      await apiFetch(`/plugins/${encodeURIComponent(name)}/${encodeURIComponent(op)}`, { method: "POST", body: "{}" });
      toast(op === "enable" ? "Плагин включён" : "Плагин выключен");
      await reload();
      return true;
    }
    case "control-permission-create": {
      const name = readValue("ctrl-perm-name");
      const mode = readValue("ctrl-perm-mode") || "smart";
      const maxRiskAuto = readValue("ctrl-perm-risk") || "low";
      if (!name) {
        toast("Укажите имя профиля прав", "error");
        return true;
      }
      await apiFetch("/permissions/profiles", { method: "POST", body: JSON.stringify({ name, mode, maxRiskAuto, rules: {} }) });
      toast("Профиль прав создан");
      await reload();
      return true;
    }
    case "control-guardian-run": {
      const approvalId = readValue("ctrl-guardian-approval");
      const mode = readValue("ctrl-guardian-mode") || "shadow";
      if (!approvalId) {
        toast("Укажите approval id", "error");
        return true;
      }
      const res = await apiFetch<{ guardian: { decision: string; reason: string; confidence: number } }>(`/permissions/approvals/${encodeURIComponent(approvalId)}/guardian`, {
        method: "POST",
        body: JSON.stringify({ mode }),
      });
      toast(`Guardian: ${res.guardian.decision} (${res.guardian.reason}, confidence ${res.guardian.confidence})`);
      await reload();
      return true;
    }
    case "control-runtime-create": {
      const name = readValue("ctrl-runtime-name");
      const mode = readValue("ctrl-runtime-mode") || "workspace_write";
      const roots = readValue("ctrl-runtime-roots").split(",").map((item) => item.trim()).filter(Boolean);
      if (!name || roots.length === 0) {
        toast("Укажите имя и workspace roots", "error");
        return true;
      }
      await apiFetch("/runtime/profiles", {
        method: "POST",
        body: JSON.stringify({
          name,
          policy: {
            version: 1,
            mode,
            workspaceRoots: roots,
            network: { mode: "deny" },
            limits: { wallMs: 60_000, memoryMb: 512, pids: 128, maxOutputBytes: 1_000_000 },
          },
        }),
      });
      toast("Runtime profile создан");
      await reload();
      return true;
    }
    case "control-policy-create": {
      const name = readValue("ctrl-policy-name");
      const raw = readValue("ctrl-policy-json");
      if (!name || !raw) {
        toast("Укажите имя и JSON политики", "error");
        return true;
      }
      let document: unknown;
      try {
        document = JSON.parse(raw) as unknown;
      } catch {
        toast("JSON политики некорректен", "error");
        return true;
      }
      await apiFetch("/policy/exec-policy/sets", { method: "POST", body: JSON.stringify({ name, document }) });
      toast("Exec policy создана");
      await reload();
      return true;
    }
    case "control-cache-create": {
      const providerKind = readValue("ctrl-cache-kind");
      const modelPattern = readValue("ctrl-cache-model") || "*";
      const mode = readValue("ctrl-cache-mode") || "auto";
      if (!providerKind) {
        toast("Укажите provider kind", "error");
        return true;
      }
      await apiFetch("/policy/cache-policies", { method: "POST", body: JSON.stringify({ providerKind, modelPattern, policy: { mode } }) });
      toast("Cache policy создана");
      await reload();
      return true;
    }
    case "control-task-create": {
      const workspaceId = readValue("ctrl-workspace-id");
      const title = readValue("ctrl-task-title");
      if (!workspaceId || !title) {
        toast("Выберите workspace и задачу", "error");
        return true;
      }
      await apiFetch("/kanban/tasks", { method: "POST", body: JSON.stringify({ workspaceId, title }) });
      toast("Kanban-задача создана");
      await reload();
      return true;
    }
    case "control-task-status": {
      const id = el.dataset.id ?? "";
      const status = el.dataset.status ?? "";
      if (!id || !status) return true;
      await apiFetch(`/kanban/tasks/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ status }) });
      toast("Статус обновлён");
      await reload();
      return true;
    }
    case "control-checkpoint-create": {
      const workspaceId = readValue("ctrl-workspace-id");
      if (!workspaceId) {
        toast("Выберите workspace", "error");
        return true;
      }
      await apiFetch(`/workspaces/${encodeURIComponent(workspaceId)}/checkpoints`, { method: "POST", body: JSON.stringify({}) });
      toast("Checkpoint создан");
      await reload();
      return true;
    }
    case "control-checkpoint-restore": {
      const workspaceId = readValue("ctrl-workspace-id");
      const checkpointId = el.dataset.id ?? "";
      if (!workspaceId || !checkpointId) {
        toast("Выберите workspace и checkpoint", "error");
        return true;
      }
      await apiFetch(`/workspaces/${encodeURIComponent(workspaceId)}/checkpoints/${encodeURIComponent(checkpointId)}/restore`, { method: "POST", body: JSON.stringify({ mode: "files", confirm: true }) });
      toast("Файлы восстановлены");
      await reload();
      return true;
    }
    case "control-watch-create": {
      const workspaceId = readValue("ctrl-workspace-id");
      const pathGlob = readValue("ctrl-watch-glob") || "**/*";
      const marker = readValue("ctrl-watch-marker") || "AI!";
      if (!workspaceId) {
        toast("Выберите workspace", "error");
        return true;
      }
      await apiFetch("/watch/rules", { method: "POST", body: JSON.stringify({ workspaceId, pathGlob, marker }) });
      toast("Watch-правило создано");
      await reload();
      return true;
    }
    case "control-watch-scan": {
      const workspaceId = readValue("ctrl-workspace-id");
      if (!workspaceId) {
        toast("Выберите workspace", "error");
        return true;
      }
      const res = await apiFetch<{ triggered: unknown[] }>("/watch/scan", { method: "POST", body: JSON.stringify({ workspaceId }) });
      toast(`Найдено триггеров: ${res.triggered.length}`);
      await reload();
      return true;
    }
    case "control-qa-run": {
      const target = readValue("ctrl-qa-target");
      const skill = readValue("ctrl-qa-skill") || "qa";
      if (!target) {
        toast("Укажите target для QA", "error");
        return true;
      }
      await apiFetch("/qa/runs", { method: "POST", body: JSON.stringify({ target, skill }) });
      toast("QA запущен");
      await reload();
      return true;
    }
    default:
      return false;
  }
}
