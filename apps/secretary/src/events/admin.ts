/** Domain action handlers: jobs/devices/workflows/connectors/skills/admin/settings. */
import { state } from "../state.js";
import type { AppUser, AssignmentEvent, AssistantStyle, PermissionMode, Screen, SkillImportPreview } from "../types.js";

export interface AdminActionContext {
  apiFetch: <T>(path: string, options?: RequestInit) => Promise<T>;
  render: () => void;
  toast: (text: string, kind?: "ok" | "error") => void;
  readValue: (id: string) => string;
  kickDevWorker: () => Promise<void>;
  openScreen: (screen: Screen) => Promise<void>;
  openWidget: (id: string) => Promise<void>;
  loadTrace: (traceId: string) => Promise<void>;
  loadJobs: () => Promise<void>;
  loadDevices: () => Promise<void>;
  loadHost: () => Promise<void>;
  loadConnectors: () => Promise<void>;
  loadEnvironments: () => Promise<void>;
  loadSkills: () => Promise<void>;
  loadApprovals: () => Promise<void>;
  loadInbox: () => Promise<void>;
  loadUsage: () => Promise<void>;
  loadSearch: () => Promise<void>;
  loadDigest: () => Promise<void>;
  loadFinance: () => Promise<void>;
  loadMembers: () => Promise<void>;
  loadAssignments: () => Promise<void>;
  loadWidgets: () => Promise<void>;
  loadActionCenter: () => Promise<void>;
  loadRunDetail: (runId: string) => Promise<void>;
  openRunDetail: (runId: string) => Promise<void>;
  loadArtifactsList: () => Promise<void>;
  showArtifact: (id: string) => Promise<void>;
  deleteArtifact: (id: string) => Promise<void>;
  createKernelRun: (toolName: string) => Promise<void>;
}

export async function handleAdminAction(action: string, el: HTMLElement, ctx: AdminActionContext): Promise<boolean> {
  const {
    apiFetch,
    render,
    toast,
    readValue,
    kickDevWorker,
    openScreen,
    openWidget,
    loadTrace,
    loadJobs,
    loadDevices,
    loadHost,
    loadConnectors,
    loadEnvironments,
    loadSkills,
    loadApprovals,
    loadInbox,
    loadUsage,
    loadSearch,
    loadDigest,
    loadFinance,
    loadMembers,
    loadAssignments,
    loadWidgets,
    loadActionCenter,
    loadRunDetail,
    openRunDetail,
    loadArtifactsList,
    showArtifact,
    deleteArtifact,
    createKernelRun,
  } = ctx;
  switch (action) {
    case "job-create": {
      const kind = readValue("job-kind") || "digest";
      const prompt = readValue("job-prompt");
      await apiFetch("/jobs", { method: "POST", body: JSON.stringify({ kind, ...(kind === "subagent" ? { input: { prompt } } : {}) }) });
      toast("Задача поставлена");
      if (state.meta?.devLogin) kickDevWorker();
      await loadJobs();
      render();
      return true;
    }
    case "job-refresh": {
      await loadJobs();
      render();
      return true;
    }
    case "job-cancel": {
      const id = el.dataset.id;
      if (!id) return true;
      await apiFetch(`/jobs/${encodeURIComponent(id)}/cancel`, { method: "POST", body: "{}" });
      toast("Отменено");
      await loadJobs();
      render();
      return true;
    }
    case "device-pair-create":
    case "device-pair-start": {
      const res = await apiFetch<{ code: string; expiresAt: string }>("/devices/pair/start", { method: "POST", body: "{}" });
      state.devicesPairCode = res.code;
      state.devicesPairCodeExpiresAt = res.expiresAt;
      await loadDevices();
      render();
      toast("Код подключения создан");
      return true;
    }
    case "device-pair-confirm": {
      const decision = el.dataset.decision === "deny" ? "deny" : "approve";
      let code = state.devicesPairCode;
      if (!code) {
        const entered = window.prompt("Введите 6-значный код подтверждения");
        code = entered ? entered.trim() : null;
      }
      if (!code) return true;
      await apiFetch("/devices/pair/confirm", {
        method: "POST",
        body: JSON.stringify({ code, decision }),
      });
      if (state.devicesPairCode === code) {
        state.devicesPairCode = null;
        state.devicesPairCodeExpiresAt = null;
      }
      await loadDevices();
      render();
      toast(decision === "deny" ? "Подключение отклонено" : "Устройство подтверждено");
      return true;
    }
    case "device-revoke": {
      const id = el.dataset.id;
      if (!id) return true;
      await apiFetch(`/devices/${encodeURIComponent(id)}`, { method: "DELETE" });
      await loadDevices();
      render();
      toast("Устройство отозвано");
      return true;
    }
    case "workflow-cancel": {
      const id = el.dataset.id;
      if (!id) return true;
      await apiFetch(`/workflows/${encodeURIComponent(id)}/cancel`, { method: "POST", body: "{}" });
      await loadHost();
      render();
      toast("Workflow отменён");
      return true;
    }
    case "connector-connect": {
      const provider = el.dataset.provider ?? "";
      const res = await apiFetch<{ url: string }>(`/connectors/${encodeURIComponent(provider)}/connect`, { method: "POST", body: "{}" });
      window.location.href = res.url;
      return true;
    }
    case "connector-disconnect": {
      const provider = el.dataset.provider ?? "";
      if (!provider) return true;
      state.confirm = {
        title: "Отключить коннектор?",
        text: "Синхронизация по этому коннектору остановится, пока вы не подключите его снова.",
        confirmLabel: "Отключить",
        action: "connector-disconnect-confirm",
        payload: { provider },
        tone: "danger",
      };
      render();
      return true;
    }
    case "connector-disconnect-confirm": {
      const provider = el.dataset.provider ?? "";
      state.confirm = null;
      if (!provider) return true;
      await apiFetch(`/connectors/${encodeURIComponent(provider)}/disconnect`, { method: "POST", body: "{}" });
      await loadConnectors();
      render();
      toast("Коннектор отключён");
      return true;
    }
    case "connector-calendar": {
      const provider = el.dataset.provider ?? "";
      const res = await apiFetch<{ events: Array<{ title: string; start: string; end: string; location?: string }> }>(`/connectors/${encodeURIComponent(provider)}/calendar/events`);
      state.connectorResult = {
        title: "События календаря",
        lines: res.events.length ? res.events.map((event) => `${event.title} · ${event.start}${event.location ? ` · ${event.location}` : ""}`) : ["Событий нет"],
      };
      render();
      return true;
    }
    case "connector-email": {
      const provider = el.dataset.provider ?? "";
      const res = await apiFetch<{ messages: Array<{ subject: string; from: string; date: string }> }>(`/connectors/${encodeURIComponent(provider)}/email/summary`);
      state.connectorResult = {
        title: "Последние письма",
        lines: res.messages.length ? res.messages.map((message) => `${message.subject} · ${message.from}`) : ["Писем нет"],
      };
      render();
      return true;
    }
    case "environment-add": {
      const name = readValue("env-name");
      const baseUrl = readValue("env-url");
      const token = readValue("env-token");
      const modeCeiling = readValue("env-mode") || "standard";
      if (!name || !baseUrl || !token) {
        toast("Заполните название, URL и token", "error");
        return true;
      }
      await apiFetch("/environments", { method: "POST", body: JSON.stringify({ name, baseUrl, token, modeCeiling }) });
      await loadEnvironments();
      render();
      toast("Окружение добавлено");
      return true;
    }
    case "environment-revoke": {
      await apiFetch(`/environments/${encodeURIComponent(el.dataset.id ?? "")}`, { method: "DELETE" });
      await loadEnvironments();
      render();
      toast("Окружение отключено");
      return true;
    }
    case "skill-delete": {
      await apiFetch(`/skills/${encodeURIComponent(el.dataset.name ?? "")}`, { method: "DELETE" });
      await loadSkills();
      render();
      toast("Скилл удалён");
      return true;
    }
    case "skill-import-preview": {
      const repo = readValue("skill-import-repo");
      const skillPath = readValue("skill-import-path");
      const ref = readValue("skill-import-ref");
      const res = await apiFetch<{ plan: SkillImportPreview }>("/skills/import/preview", {
        method: "POST",
        body: JSON.stringify({ source: "github", repo, path: skillPath, ...(ref ? { ref } : {}) }),
      });
      state.skillImportPreview = res.plan;
      state.skillImportApprovalId = null;
      render();
      return true;
    }
    case "skill-import-request": {
      const preview = state.skillImportPreview;
      if (!preview) return true;
      const allowScripts = Boolean((document.getElementById("skill-import-allow-scripts") as HTMLInputElement | null)?.checked);
      const res = await apiFetch<{ approval: { id: string } }>("/skills/import/approvals", {
        method: "POST",
        body: JSON.stringify({ planId: preview.planId, planHash: preview.planHash, allowScripts }),
      });
      state.skillImportApprovalId = res.approval.id;
      render();
      toast("Approval создан — подтвердите в «Подтверждения»");
      return true;
    }
    case "skill-import-apply": {
      const preview = state.skillImportPreview;
      if (!preview || !state.skillImportApprovalId) return true;
      const allowScripts = Boolean((document.getElementById("skill-import-allow-scripts") as HTMLInputElement | null)?.checked);
      await apiFetch("/skills/import/apply", {
        method: "POST",
        body: JSON.stringify({ planId: preview.planId, planHash: preview.planHash, allowScripts, approvalId: state.skillImportApprovalId }),
      });
      state.skillImportPreview = null;
      state.skillImportApprovalId = null;
      await loadSkills();
      render();
      toast("Скилл импортирован");
      return true;
    }
    case "skill-pack-apply": {
      if (!state.skillSpaceId) return true;
      const packId = el.dataset.pack ?? "";
      const enabled = el.dataset.mode === "enable";
      const res = await apiFetch<{ pack: { id: string; skills: string[] } }>(`/skills/packs/${encodeURIComponent(packId)}/apply`, {
        method: "POST",
        body: JSON.stringify({ spaceId: state.skillSpaceId, enabled }),
      });
      await loadSkills();
      render();
      toast(`${enabled ? "Набор включён" : "Набор выключен"}: ${res.pack.skills.length} skills`);
      return true;
    }
    case "toggle-space-skill": {
      if (!state.skillSpaceId) return true;
      const name = el.dataset.name ?? "";
      const current = state.skills.find((skill) => skill.name === name);
      if (!current) return true;
      const nextEnabled = current.spaceEnabled !== false;
      await apiFetch(`/skills/${encodeURIComponent(name)}/space`, {
        method: "PATCH",
        body: JSON.stringify({ spaceId: state.skillSpaceId, enabled: !nextEnabled }),
      });
      await loadSkills();
      render();
      toast(!nextEnabled ? "Skill включён для пространства" : "Skill выключен для пространства");
      return true;
    }
    case "toggle-room-skill": {
      if (!state.skillRoomId) return true;
      const name = el.dataset.name ?? "";
      const current = state.skills.find((skill) => skill.name === name);
      if (!current) return true;
      const nextEnabled = current.roomEnabled !== false;
      await apiFetch(`/skills/${encodeURIComponent(name)}/room`, {
        method: "PATCH",
        body: JSON.stringify({ roomId: state.skillRoomId, enabled: !nextEnabled }),
      });
      await loadSkills();
      render();
      toast(!nextEnabled ? "Skill включён для комнаты" : "Skill выключен для комнаты");
      return true;
    }
    case "cli-skill-test": {
      const name = el.dataset.name ?? "";
      if (!name) return true;
      await apiFetch(`/skills/cli-skills/${encodeURIComponent(name)}/test`, { method: "POST", body: "{}" });
      await loadSkills();
      render();
      toast(`Навык ${name} проверен`);
      return true;
    }
    case "cli-skill-activate": {
      const name = el.dataset.name ?? "";
      if (!name) return true;
      await apiFetch(`/skills/cli-skills/${encodeURIComponent(name)}/activate`, { method: "POST", body: "{}" });
      await loadSkills();
      render();
      toast(`Навык ${name} активирован`);
      return true;
    }
    case "cli-exec-approve": {
      const id = el.dataset.id ?? "";
      if (!id) return true;
      await apiFetch(`/skills/cli-skills/executions/${encodeURIComponent(id)}/approve`, { method: "POST", body: "{}" });
      await loadSkills();
      render();
      toast("Исполнение подтверждено");
      return true;
    }
    case "cli-exec-reject": {
      const id = el.dataset.id ?? "";
      if (!id) return true;
      await apiFetch(`/skills/cli-skills/executions/${encodeURIComponent(id)}/reject`, { method: "POST", body: JSON.stringify({ reason: "rejected in PWA" }) });
      await loadSkills();
      render();
      toast("Исполнение отклонено");
      return true;
    }
    case "toggle-skill": {
      const name = el.dataset.name ?? "";
      const current = state.skills.find((skill) => skill.name === name);
      if (!current) return true;
      const res = await apiFetch<{ skill: { name: string; enabled: boolean } }>(`/skills/${encodeURIComponent(name)}`, {
        method: "PATCH",
        body: JSON.stringify({ enabled: !(current.enabled !== false) }),
      });
      const item = state.skills.find((skill) => skill.name === res.skill.name);
      if (item) item.enabled = res.skill.enabled;
      render();
      toast(res.skill.enabled ? "Скилл включён" : "Скилл выключен");
      return true;
    }
    case "open-trace": {
      const id = el.dataset.id;
      if (!id) return true;
      await loadTrace(id);
      render();
      return true;
    }
    case "inbox-tab": {
      const tab = el.dataset.tab;
      if (tab === "pending" || tab === "history") state.inboxFilter = tab;
      render();
      return true;
    }
    case "inbox-answer": {
      const id = el.dataset.id;
      const status = el.dataset.status;
      if (!id || !status) return true;
      await apiFetch(`/inbox/${encodeURIComponent(id)}/answer`, { method: "POST", body: JSON.stringify({ status, response: {} }) });
      await loadInbox();
      render();
      toast("Ответ отправлен");
      return true;
    }
    case "approval-approve": {
      await apiFetch(`/approvals/${encodeURIComponent(el.dataset.id ?? "")}/decide`, { method: "POST", body: JSON.stringify({ decision: "approve" }) });
      await loadApprovals();
      if (state.screen === "action-center") await loadActionCenter();
      render();
      toast("Подтверждено");
      return true;
    }
    case "approval-approve-chat": {
      await apiFetch(`/approvals/${encodeURIComponent(el.dataset.id ?? "")}/decide`, { method: "POST", body: JSON.stringify({ decision: "approve", scope: "conversation" }) });
      await loadApprovals();
      if (state.screen === "action-center") await loadActionCenter();
      render();
      toast("Разрешено в этом чате");
      return true;
    }
    case "approval-reject": {
      await apiFetch(`/approvals/${encodeURIComponent(el.dataset.id ?? "")}/decide`, { method: "POST", body: JSON.stringify({ decision: "reject" }) });
      await loadApprovals();
      if (state.screen === "action-center") await loadActionCenter();
      render();
      toast("Отклонено");
      return true;
    }
    case "action-center-refresh": {
      await loadActionCenter();
      render();
      return true;
    }
    case "action-center-tab": {
      const tab = el.dataset.tab;
      if (tab === "all" || tab === "runs" || tab === "approvals" || tab === "artifacts") state.actionCenterTab = tab;
      render();
      return true;
    }
    case "action-center-open": {
      await openScreen("action-center");
      return true;
    }
    case "run-open": {
      const id = el.dataset.id;
      if (id) await openRunDetail(id);
      return true;
    }
    case "run-refresh": {
      const id = el.dataset.id ?? state.selectedRunId;
      if (id) await loadRunDetail(id);
      render();
      return true;
    }
    case "run-pause": {
      const id = el.dataset.id;
      if (!id) return true;
      await apiFetch(`/runs/${encodeURIComponent(id)}/pause`, { method: "POST" });
      if (state.screen === "action-center") await loadActionCenter();
      else await loadRunDetail(id);
      render();
      toast("Запуск на паузе");
      return true;
    }
    case "run-resume": {
      const id = el.dataset.id;
      if (!id) return true;
      await apiFetch(`/runs/${encodeURIComponent(id)}/resume`, { method: "POST" });
      if (state.screen === "action-center") await loadActionCenter();
      else await loadRunDetail(id);
      render();
      toast("Запуск продолжен");
      return true;
    }
    case "run-cancel": {
      const id = el.dataset.id;
      if (!id) return true;
      await apiFetch(`/runs/${encodeURIComponent(id)}/cancel`, { method: "POST" });
      if (state.screen === "action-center") await loadActionCenter();
      else await loadRunDetail(id);
      render();
      toast("Запуск отменён");
      return true;
    }
    case "run-create": {
      await createKernelRun(readValue("run-create-tool") || "task_list");
      return true;
    }
    case "artifact-open": {
      const id = el.dataset.id;
      if (id) await showArtifact(id);
      return true;
    }
    case "artifact-delete": {
      const id = el.dataset.id;
      if (!id) return true;
      await deleteArtifact(id);
      if (state.screen === "artifacts") await loadArtifactsList();
      else if (state.screen === "action-center") await loadActionCenter();
      render();
      return true;
    }
    case "save-budget": {
      const budget = Number(readValue("daily-budget") || "0");
      const res = await apiFetch<{ dailyTokenBudget: number }>("/me", { method: "PATCH", body: JSON.stringify({ dailyTokenBudget: Number.isFinite(budget) ? budget : 0 }) });
      state.dailyTokenBudget = res.dailyTokenBudget;
      await loadUsage();
      render();
      toast("Лимит сохранён");
      return true;
    }
    case "save-voice-settings": {
      const voice = readValue("tts-voice");
      const speedRaw = Number(readValue("tts-speed") || "1");
      const speed = Number.isFinite(speedRaw) ? Math.min(2, Math.max(0.5, speedRaw)) : 1;
      const res = await apiFetch<{ settings: { voice?: string; speed?: number } }>("/voice/settings", {
        method: "PATCH",
        body: JSON.stringify({ ...(voice ? { voice } : {}), speed }),
      });
      state.voiceSettings = { ...state.voiceSettings, ...res.settings };
      render();
      toast("Голос сохранён");
      return true;
    }
    case "save-permission-mode": {
      const mode = readValue("perm-mode") || "default";
      const res = await apiFetch<{ permissionMode: PermissionMode }>("/me", { method: "PATCH", body: JSON.stringify({ permissionMode: mode }) });
      state.permissionMode = res.permissionMode;
      render();
      toast("Режим сохранён");
      return true;
    }
    case "search-run": {
      state.searchQuery = readValue("search-input");
      await loadSearch();
      render();
      return true;
    }
    case "save-secretary-cross-room-access": {
      const enabled = (document.getElementById("secretary-cross-room-access") as HTMLInputElement | null)?.checked === true;
      const res = await apiFetch<{ ok: boolean; enabled: boolean }>("/settings/secretary-access", {
        method: "PATCH",
        body: JSON.stringify({ enabled }),
      });
      state.secretaryCrossRoomAccess = res.enabled === true;
      toast(res.enabled ? "Доступ Гриши к комнатам включён (read-only)" : "Доступ Гриши к комнатам выключен");
      render();
      return true;
    }
    case "search-add-filter": {
      const token = (el.dataset.token ?? "").trim();
      if (!token) return true;
      const tokens = state.searchQuery.split(/\s+/).filter(Boolean);
      if (!tokens.includes(token)) tokens.push(token);
      state.searchQuery = tokens.join(" ");
      await loadSearch();
      render();
      return true;
    }
    case "search-filter-remove": {
      const token = (el.dataset.token ?? "").trim();
      if (!token) return true;
      state.searchQuery = state.searchQuery.split(/\s+/).filter((part) => part && part !== token).join(" ");
      await loadSearch();
      render();
      return true;
    }
    case "search-filter-reset": {
      state.searchQuery = state.searchQuery
        .split(/\s+/)
        .filter((part) => part && !/^(?:tag|folder|source|-source):/i.test(part))
        .join(" ");
      await loadSearch();
      render();
      return true;
    }
    case "search-open": {
      const kind = el.dataset.kind ?? "";
      const id = el.dataset.id ?? "";
      if (kind === "conversation" || kind === "message") {
        state.conversationId = id;
        await openScreen("chat");
      } else if (kind === "task") {
        await openScreen("tasks");
      } else if (kind === "memory") {
        await openScreen("memory");
      } else if (kind === "widget") {
        await openScreen("widgets");
      }
      return true;
    }
    case "digest-refresh": {
      await loadDigest();
      render();
      return true;
    }
    case "finance-refresh": {
      await loadFinance();
      render();
      return true;
    }
    case "finance-add-expense": {
      const date = (document.getElementById("fin-date") as HTMLInputElement | null)?.value ?? "";
      const vendor = (document.getElementById("fin-vendor") as HTMLInputElement | null)?.value.trim() ?? "";
      const amount = Number((document.getElementById("fin-amount") as HTMLInputElement | null)?.value ?? "");
      const currency = (document.getElementById("fin-currency") as HTMLInputElement | null)?.value.trim() || "RUB";
      const category = (document.getElementById("fin-category") as HTMLInputElement | null)?.value.trim();
      if (!vendor || !Number.isFinite(amount) || amount <= 0) {
        toast("Укажите поставщика и положительную сумму", "error");
        return true;
      }
      await apiFetch("/finance/expenses", { method: "POST", body: JSON.stringify({ date, vendor, amount, currency, ...(category ? { category } : {}) }) });
      await loadFinance();
      render();
      toast("Расход записан");
      return true;
    }
    case "member-save": {
      const id = el.dataset.id ?? "";
      const select = document.getElementById(`member-role-${id}`) as HTMLSelectElement | null;
      if (!id || !select) return true;
      const budgetInput = document.getElementById(`member-budget-${id}`) as HTMLInputElement | null;
      const budget = budgetInput ? Number(budgetInput.value) : Number.NaN;
      await apiFetch(`/members/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: JSON.stringify({ role: select.value, ...(Number.isFinite(budget) && budget >= 0 ? { dailyTokenBudget: Math.floor(budget) } : {}) }),
      });
      await loadMembers();
      render();
      toast("Права обновлены");
      return true;
    }
    case "invite-employee": {
      const res = await apiFetch<{ invite: { code: string } }>("/invites", { method: "POST", body: JSON.stringify({ role: "employee", ttlHours: 24 }) });
      state.shareInviteUrl = `${location.origin}/app/#invite=${res.invite.code}`;
      state.shareTelegramUrl = state.meta?.botUsername ? `https://t.me/${state.meta.botUsername}?start=inv_${res.invite.code}` : null;
      try { await navigator.clipboard.writeText(state.shareInviteUrl); toast("Приглашение сотруднику скопировано"); } catch { toast("Приглашение готово"); }
      render();
      return true;
    }
    case "assignment-create": {
      const assignee = (document.getElementById("assignment-assignee") as HTMLSelectElement | null)?.value ?? "";
      const title = (document.getElementById("assignment-title") as HTMLInputElement | null)?.value.trim() ?? "";
      const instructions = (document.getElementById("assignment-instructions") as HTMLTextAreaElement | null)?.value.trim() ?? "";
      const toolsRaw = (document.getElementById("assignment-tools") as HTMLInputElement | null)?.value ?? "";
      if (!assignee || !title || !instructions) { toast("Заполните сотрудника, название и инструкцию", "error"); return true; }
      const allowedTools = toolsRaw.split(",").map((s) => s.trim()).filter(Boolean);
      await apiFetch("/assignments", { method: "POST", body: JSON.stringify({ assigneeUserId: assignee, title, instructions, allowedTools }) });
      await loadAssignments();
      render();
      toast("Поручение создано");
      return true;
    }
    case "assignment-status": {
      const id = el.dataset.id ?? "";
      const status = el.dataset.status ?? "active";
      await apiFetch(`/assignments/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ status }) });
      await loadAssignments();
      render();
      toast("Статус обновлён");
      return true;
    }
    case "assignment-events": {
      const id = el.dataset.id ?? "";
      const res = await apiFetch<{ events: AssignmentEvent[] }>(`/assignments/${encodeURIComponent(id)}/events`);
      state.assignmentEvents = res.events;
      state.assignmentEventsTitle = el.dataset.title ?? "";
      render();
      return true;
    }
    case "widget-open": {
      await openWidget(el.dataset.id ?? "");
      return true;
    }
    case "widget-close": {
      state.widgetDoc = null;
      render();
      return true;
    }
    case "widget-delete": {
      await apiFetch(`/widgets/${encodeURIComponent(el.dataset.id ?? "")}`, { method: "DELETE" });
      if (state.widgetDoc?.id === el.dataset.id) state.widgetDoc = null;
      await loadWidgets();
      render();
      return true;
    }
    case "profile-save": {
      const displayName = readValue("profile-name");
      const timezone = readValue("profile-tz");
      const res = await apiFetch<{ user: AppUser }>("/me", { method: "PATCH", body: JSON.stringify({ displayName, timezone }) });
      if (state.me) state.me = { ...state.me, user: res.user };
      render();
      toast("Профиль сохранён");
      return true;
    }
    case "save-assistant-style": {
      const style = {
        tone: readValue("style-tone"),
        length: readValue("style-length"),
        language: readValue("style-language"),
        emoji: readValue("style-emoji"),
        address: readValue("style-address"),
      };
      const res = await apiFetch<{ style: AssistantStyle }>("/assistant-style", { method: "PATCH", body: JSON.stringify(style) });
      state.assistantStyle = res.style;
      render();
      toast("Стиль сохранён");
      return true;
    }
    default:
      return false;
  }
}
