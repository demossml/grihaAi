/** Q7: панель задачи с табами «Обзор / Активность / Файлы». */
import { esc } from "../lib/html.js";

export type TaskDetailTab = "overview" | "activity" | "files";

export interface TaskDetailInput {
  id: string;
  title: string;
  status: string;
  details?: string;
  dueDate?: string;
  assigneeName?: string;
  tab: TaskDetailTab;
  files?: ReadonlyArray<{ name: string }>;
}

const LABELS: Record<string, string> = { open: "открыто", accepted: "принято", in_progress: "в работе", done: "готово", declined: "отклонено", cancelled: "отменено" };

export function taskDetailHtml(input: TaskDetailInput | null): string {
  if (!input) return "";
  const tabButton = (tab: TaskDetailTab, label: string): string => `<button type="button" role="tab" aria-selected="${input.tab === tab}" class="${input.tab === tab ? "active" : ""}" data-action="task-detail-tab" data-tab="${tab}">${label}</button>`;
  let body = "";
  if (input.tab === "overview") {
    body = `<div class="td-overview"><div class="tiny">Статус: ${esc(LABELS[input.status] ?? input.status)}${input.dueDate ? ` · срок ${esc(input.dueDate)}` : ""}${input.assigneeName ? ` · исполнитель ${esc(input.assigneeName)}` : ""}</div>${input.details ? `<p>${esc(input.details)}</p>` : `<div class="insp-empty">Описание не задано</div>`}<div class="row-actions"><button class="btn small sec" type="button" data-action="task-detail-close">Закрыть</button></div></div>`;
  } else if (input.tab === "activity") {
    body = `<div class="td-activity"><div class="insp-row"><span>Задача создана</span><time>${esc(input.dueDate ? `срок ${input.dueDate}` : "—")}</time></div><div class="insp-row"><span>Текущий статус</span><time>${esc(LABELS[input.status] ?? input.status)}</time></div></div>`;
  } else {
    const files = input.files ?? [];
    body = files.length === 0
      ? `<div class="insp-empty">Файлов пока нет</div>`
      : files.map((file) => `<div class="insp-row"><span>${esc(file.name)}</span></div>`).join("");
  }
  return `<div class="task-detail" role="dialog" aria-modal="true" aria-label="Задача ${esc(input.title)}"><div class="task-detail-card"><div class="row between"><b>${esc(input.title)}</b><button class="icon-btn" type="button" data-action="task-detail-close" aria-label="Закрыть">✕</button></div><div class="task-detail-tabs tabs" role="tablist">${tabButton("overview", "Обзор")}${tabButton("activity", "Активность")}${tabButton("files", "Файлы")}</div>${body}</div></div>`;
}
