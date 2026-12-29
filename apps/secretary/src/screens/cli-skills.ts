/** Self-authored CLI skills panel: list, test/activate, approve or reject paused write executions. */
import { esc } from "../lib/html.js";

export interface CliSkillItem {
  skill_name: string;
  version: string;
  display_name?: string | null;
  status: string;
  risk?: string;
  operation_count?: number;
}

export interface CliSkillExecutionItem {
  execution_id: string;
  skill_name: string;
  version?: string;
  status: string;
  created_at?: string;
  user_id?: string;
}

export interface CliSkillsPanelModel {
  skills: CliSkillItem[];
  executions: CliSkillExecutionItem[];
  /** owner/admin: видят кнопки у всех исполнений. */
  canManage: boolean;
  /** D7: член команды видит кнопки только у своих исполнений (владелец исполнения). */
  viewerId?: string | null;
}

export function cliSkillsPanelHtml(model: CliSkillsPanelModel): string {
  const canDecide = (item: CliSkillExecutionItem) =>
    model.canManage || Boolean(model.viewerId && item.user_id && item.user_id === model.viewerId);
  const skills = model.skills
    .map(
      (skill) => `<div class="card flat" style="margin-bottom:8px">
       <div class="row between"><b>${esc(skill.skill_name)}</b><span class="row" style="gap:6px;align-items:center"><span class="chip">v${esc(skill.version)}</span><span class="chip ${skill.status === "active" ? "ok" : skill.status === "rejected" ? "warn" : ""}">${esc(skill.status)}</span>${skill.risk ? `<span class="chip">${esc(skill.risk)}</span>` : ""}</span></div>
       ${skill.display_name ? `<div class="tiny">${esc(skill.display_name)}</div>` : ""}
       <div class="tiny">операций: ${esc(String(skill.operation_count ?? 0))}</div>
       ${model.canManage ? `<div class="btn-row" style="margin-top:6px">
         <button class="btn small sec" type="button" data-action="cli-skill-test" data-name="${esc(skill.skill_name)}">Проверить</button>
         <button class="btn small" type="button" data-action="cli-skill-activate" data-name="${esc(skill.skill_name)}">Активировать</button>
       </div>` : ""}
     </div>`,
    )
    .join("");
  const executions = model.executions
    .map(
      (item) => `<div class="card flat" style="margin-bottom:8px">
       <div class="row between"><b>${esc(item.skill_name)}</b><span class="chip ${item.status === "paused" ? "warn" : item.status === "completed" ? "ok" : ""}">${esc(item.status)}</span></div>
       <div class="tiny">${esc(item.execution_id)}${item.created_at ? ` · ${esc(item.created_at)}` : ""}</div>
       ${item.status === "paused" && canDecide(item) ? `<div class="btn-row" style="margin-top:6px">
         <button class="btn small" type="button" data-action="cli-exec-approve" data-id="${esc(item.execution_id)}">Подтвердить</button>
         <button class="btn small sec" type="button" data-action="cli-exec-reject" data-id="${esc(item.execution_id)}">Отклонить</button>
       </div>` : ""}
     </div>`,
    )
    .join("");
  return `<div class="card" style="margin-bottom:8px">
       <div class="card-title">CLI-навыки (self-authored)</div>
       <div class="tiny">Навыки, которые Гриша создал сам для внешних API. Черновик становится активным после «Проверить» → «Активировать». Write-операции ждут подтверждения.</div>
       <div style="margin-top:10px">${skills || `<div class="tiny">CLI-навыков пока нет</div>`}</div>
       <div class="card-title" style="margin-top:12px">Исполнения</div>
       <div>${executions || `<div class="tiny">Исполнений нет</div>`}</div>
     </div>`;
}
