/** Host, self-changes and workflow runs screen (pure renderer). */
import { esc, fmtDate } from "../lib/html.js";

export interface HostProposalItem {
  id: string;
  title: string;
  goal: string;
  status: string;
  riskLevel: string;
  createdAt: string;
  branch: string;
}

export interface HostOperationItem {
  id: string;
  kind: string;
  status: string;
  riskLevel: string;
  createdAt: string;
  cwd?: string;
  errorMessage?: string;
}

export interface WorkflowRunItem {
  id: string;
  name: string;
  status: string;
  currentStep?: string | null;
  errorMessage?: string | null;
  createdAt: string;
  completedAt?: string | null;
}

export function workflowsScreenHtml(input: { workflowRuns: WorkflowRunItem[] }): string {
  const rows = input.workflowRuns.length
    ? input.workflowRuns.map((item) => `<div class="provider-item"><div class="row between"><b>${esc(item.name)}</b><span class="chip ${item.status === "completed" ? "ok" : item.status === "failed" ? "warn" : ""}">${esc(item.status)}</span></div><div class="tiny">${esc(item.id)} · ${esc(fmtDate(item.createdAt))}</div>${item.currentStep ? `<div class="tiny">Шаг: ${esc(item.currentStep)}</div>` : ""}${item.errorMessage ? `<div class="tiny">${esc(item.errorMessage)}</div>` : ""}${item.status === "queued" || item.status === "running" ? `<div class="row-actions"><button class="btn small sec" data-action="workflow-cancel" data-id="${esc(item.id)}">Отменить</button></div>` : ""}</div>`).join("")
    : `<div class="empty"><div class="tiny">Workflow пока не запускались</div></div>`;
  return `<div class="section-title">Workflows</div><div class="card">${rows}</div>`;
}

export function hostScreenHtml(input: {
  proposals: HostProposalItem[];
  operations: HostOperationItem[];
  workflowRuns: WorkflowRunItem[];
}): string {
  const proposals = input.proposals.length
    ? input.proposals.map((item) => `<div class="provider-item"><div class="row between"><b>${esc(item.title)}</b><span class="chip ${item.status === "proposed" ? "warn" : "ok"}">${esc(item.status)}</span></div><div class="tiny">${esc(item.goal)}</div><div class="tiny">${esc(item.branch)} · риск ${esc(item.riskLevel)} · ${esc(fmtDate(item.createdAt))}</div></div>`).join("")
    : `<div class="empty"><div class="tiny">Предложений изменений пока нет</div></div>`;
  const operations = input.operations.length
    ? input.operations.slice(0, 30).map((item) => `<div class="provider-item"><div class="row between"><b>${esc(item.kind)}</b><span class="chip ${item.status === "failed" ? "warn" : "ok"}">${esc(item.status)}</span></div><div class="tiny">${esc(item.cwd ?? "")} · риск ${esc(item.riskLevel)} · ${esc(fmtDate(item.createdAt))}</div>${item.errorMessage ? `<div class="tiny">${esc(item.errorMessage)}</div>` : ""}</div>`).join("")
    : `<div class="empty"><div class="tiny">Операций на машине пока нет</div></div>`;
  const workflows = input.workflowRuns.length
    ? input.workflowRuns.slice(0, 30).map((item) => `<div class="provider-item"><div class="row between"><b>${esc(item.name)}</b><span class="chip ${item.status === "completed" ? "ok" : item.status === "failed" ? "warn" : ""}">${esc(item.status)}</span></div><div class="tiny">${esc(item.id)} · ${esc(fmtDate(item.createdAt))}</div>${item.currentStep ? `<div class="tiny">Шаг: ${esc(item.currentStep)}</div>` : ""}${item.errorMessage ? `<div class="tiny">${esc(item.errorMessage)}</div>` : ""}${item.status === "queued" || item.status === "running" ? `<div class="row-actions"><button class="btn small sec" data-action="workflow-cancel" data-id="${esc(item.id)}">Отменить</button></div>` : ""}</div>`).join("")
    : `<div class="empty"><div class="tiny">Workflow пока не запускались</div></div>`;
  return `<div class="section-title">Workflows</div><div class="card">${workflows}</div><div class="section-title">Self-changes</div><div class="card">${proposals}</div><div class="section-title">Операции на машине</div><div class="card">${operations}</div>`;
}
