/** Skills catalog, space/room policy, packs and GitHub import screen (pure renderer). */
import { esc, fmtDate } from "../lib/html.js";
import { cliSkillsPanelHtml, type CliSkillsPanelModel } from "./cli-skills.js";

export interface SkillSummary {
  name: string;
  description: string;
  version?: string;
  tags?: string[];
  commands?: string[];
  autoCreated?: boolean;
  enabled?: boolean;
  spaceEnabled?: boolean;
  roomEnabled?: boolean;
  trustTier?: string;
  license?: string;
  compatibility?: string;
  requiredCapabilities?: string[];
  allowedTools?: string[];
  scripts?: string[];
  provenance?: { source?: string; repo?: string; commit?: string; path?: string; importedAt?: string };
  api?: { risk: string; schemaVersion: number; operations: Array<{ id: string; method: string; path: string; risk: string }> };
}

export interface SkillPack {
  id: string;
  name: string;
  description: string;
  skills: string[];
  missing?: string[];
}

export interface SkillImportPreview {
  planId: string;
  planHash: string;
  name: string;
  version?: string;
  trustTier: string;
  files: Array<{ path: string; sha256: string }>;
  scripts: string[];
  requiredCapabilities: string[];
  allowedTools: string[];
  warnings: string[];
  repo: string;
  commit: string;
}

export interface SkillsScreenModel {
  owner: boolean;
  canManage: boolean;
  spaces: Array<{ id: string; name: string; icon?: string }>;
  spaceId: string | null;
  rooms: Array<{ id: string; title: string; icon?: string }>;
  roomId: string | null;
  skills: SkillSummary[];
  packs: SkillPack[];
  importPreview: SkillImportPreview | null;
  importApprovalId: string | null;
  cliSkills?: CliSkillsPanelModel;
  catalog?: Array<{ name: string; version: string; status: string; source: string; description?: string }>;
}

function effectiveEnabled(skill: SkillSummary): boolean {
  if (skill.spaceEnabled === false) return false;
  if (skill.spaceEnabled === true) return true;
  return skill.enabled !== false;
}

export function skillsScreenHtml(model: SkillsScreenModel): string {
  const { owner, spaceId, roomId, importPreview: preview, importApprovalId } = model;
  const canManage = model.canManage;
  const spaceOptions = model.spaces.map((space) => `<option value="${esc(space.id)}"${spaceId === space.id ? " selected" : ""}>${esc(space.icon || "🏠")} ${esc(space.name)}</option>`).join("");
  const roomOptions = model.rooms.map((room) => `<option value="${esc(room.id)}"${roomId === room.id ? " selected" : ""}>${esc(room.icon || "💬")} ${esc(room.title)}</option>`).join("");
  const spacePolicy = `<div class="card" style="margin-bottom:8px">
    <div class="card-title">Политика skill для пространства</div>
    <div class="tiny">Если выбрать пространство, можно включить или выключить skill для всех его комнат. Любой явный запрет (пользователь, комната или пространство) выключает skill; явное включение не обходит запрет.</div>
    <select id="skill-space-select" data-change="skill-space" style="margin-top:8px" aria-label="Пространство skill-политики">
      <option value="">Не ограничено</option>${spaceOptions}
    </select>
    ${spaceId ? `<div class="card-title" style="margin-top:12px">Политика skill для комнаты</div>
    <div class="tiny">Комната может уточнить политику пространства: выключить skill в конкретной комнате или включить его там, где пространство не задаёт запрет.</div>
    <select id="skill-room-select" data-change="skill-room" style="margin-top:8px" aria-label="Комната skill-политики">
      <option value="">Не ограничено</option>${roomOptions}
    </select>` : ""}
  </div>`;
  const packCards = model.packs.map((pack) => {
    const packSkills = pack.skills
      .map((name) => model.skills.find((skill) => skill.name === name))
      .filter((skill): skill is SkillSummary => Boolean(skill));
    const enabledCount = packSkills.filter(effectiveEnabled).length;
    const disabledCount = packSkills.length - enabledCount;
    return `<div class="card flat" style="margin-bottom:8px">
      <div class="row between"><b>${esc(pack.name)}</b><span class="tiny">${enabledCount} вкл · ${disabledCount} выкл из ${packSkills.length}</span></div>
      <div class="tiny">${esc(pack.description)}</div>
      <div class="tiny" style="margin-top:4px">${esc(pack.skills.join(", "))}</div>
      ${pack.missing?.length ? `<div class="tiny warn">Нет в каталоге: ${esc(pack.missing.join(", "))}</div>` : ""}
      ${canManage ? `<div class="btn-row" style="margin-top:6px">
        <button class="btn small" type="button" data-action="skill-pack-apply" data-pack="${esc(pack.id)}" data-mode="enable">Включить в пространстве</button>
        <button class="btn small sec" type="button" data-action="skill-pack-apply" data-pack="${esc(pack.id)}" data-mode="disable">Выключить в пространстве</button>
      </div>` : `<div class="tiny" style="margin-top:6px">Управлять набором может владелец или администратор пространства.</div>`}
    </div>`;
  }).join("");
  const packsCard = spaceId
    ? `<div class="card" style="margin-bottom:8px">
    <div class="card-title">Наборы skills для пространства</div>
    <div class="tiny">Одним действием включите или выключите набор skills для выбранного пространства.</div>
    <div style="margin-top:10px">${packCards || `<div class="tiny">Наборы недоступны</div>`}</div>
  </div>`
    : "";
  const cards = model.skills.map((skill) => {
    const spaceControls = spaceId
      ? `<span class="chip ${skill.spaceEnabled === false ? "warn" : skill.spaceEnabled === true ? "ok" : ""}">пространство: ${skill.spaceEnabled === false ? "выкл" : skill.spaceEnabled === true ? "вкл" : "по умолчанию"}</span>${canManage ? `<button class="btn small sec" type="button" data-action="toggle-space-skill" data-name="${esc(skill.name)}">${skill.spaceEnabled === false ? "Включить в пространстве" : "Выключить в пространстве"}</button>` : ""}`
      : "";
    const roomControls = roomId
      ? `<span class="chip ${skill.roomEnabled === false ? "warn" : skill.roomEnabled === true ? "ok" : ""}">комната: ${skill.roomEnabled === false ? "выкл" : skill.roomEnabled === true ? "вкл" : "по умолчанию"}</span>${canManage ? `<button class="btn small sec" type="button" data-action="toggle-room-skill" data-name="${esc(skill.name)}">${skill.roomEnabled === false ? "Включить в комнате" : "Выключить в комнате"}</button>` : ""}`
      : "";
    return `<div class="card flat" style="margin-bottom:8px">
    <div class="row between"><b>${esc(skill.name)}</b><span class="row" style="gap:6px;align-items:center">${skill.trustTier ? `<span class="chip ${skill.trustTier === "unreviewed" ? "warn" : ""}">${esc(skill.trustTier)}</span>` : ""}<span class="chip ${skill.enabled === false ? "warn" : "ok"}">${skill.enabled === false ? "выключен" : "включён"}</span>${spaceControls}${roomControls}<button class="btn small ${skill.enabled === false ? "" : "sec"}" type="button" data-action="toggle-skill" data-name="${esc(skill.name)}">${skill.enabled === false ? "Включить" : "Выключить"}</button>${skill.version ? `<span class="chip">v${esc(skill.version)}</span>` : ""}${owner && skill.trustTier && skill.trustTier !== "bundled" ? `<button class="btn small sec" type="button" data-action="skill-delete" data-name="${esc(skill.name)}">Удалить</button>` : ""}</span></div>
    <div class="tiny">${esc(skill.description)}</div>
    ${skill.provenance?.repo ? `<div class="tiny" style="margin-top:4px">${esc(skill.provenance.repo)}${skill.provenance.commit ? ` @ ${esc(skill.provenance.commit.slice(0, 8))}` : ""}${skill.provenance.importedAt ? ` · ${esc(fmtDate(skill.provenance.importedAt))}` : ""}</div>` : ""}
    ${skill.requiredCapabilities?.length ? `<div class="tiny" style="margin-top:4px">Нужны capabilities: ${esc(skill.requiredCapabilities.join(", "))}</div>` : ""}
    ${skill.allowedTools?.length ? `<div class="tiny" style="margin-top:4px">Только инструменты: ${esc(skill.allowedTools.join(", "))}</div>` : ""}
    ${skill.scripts?.length ? `<div class="tiny warn" style="margin-top:4px">Содержит scripts: ${esc(skill.scripts.join(", "))}</div>` : ""}
    ${skill.commands?.length ? `<div class="tiny" style="margin-top:6px">Команды: ${esc(skill.commands.join(", "))}</div>` : ""}
    ${skill.api ? `<div class="tiny" style="margin-top:6px">API-навык: ${esc(skill.api.risk)} · операций: ${skill.api.operations.length} (${esc(skill.api.operations.map((op) => `${op.method} ${op.path}`).join(", "))})</div>` : ""}
    ${skill.tags?.length ? `<div class="chips" style="margin-top:6px">${skill.tags.map((tag) => `<span class="chip">${esc(tag)}</span>`).join("")}</div>` : ""}
  </div>`;
  }).join("");
  const importForm = owner ? `<div class="card">
    <div class="card-title">Импорт скилла из GitHub</div>
    <div class="tiny">Только owner. Импорт привязывается к commit SHA, проходит approval и по умолчанию не копирует scripts.</div>
    <div class="row" style="gap:6px;flex-wrap:wrap;margin-top:8px">
      <input id="skill-import-repo" type="text" placeholder="owner/repo" />
      <input id="skill-import-path" type="text" placeholder="skills/my-skill" />
      <input id="skill-import-ref" type="text" placeholder="main (optional)" />
      <button class="btn small" type="button" data-action="skill-import-preview">Preview</button>
    </div>
    ${preview ? `<div class="card flat" style="margin-top:8px">
      <div><b>${esc(preview.name)}</b> <span class="chip">${esc(preview.trustTier)}</span> <span class="tiny">${esc(preview.repo)} @ ${esc(preview.commit.slice(0, 8))}</span></div>
      <div class="tiny">Файлы: ${esc(preview.files.map((file) => file.path).join(", "))}</div>
      ${preview.scripts.length ? `<div class="tiny warn">scripts: ${esc(preview.scripts.join(", "))} (копировать только с явным разрешением)</div>` : ""}
      ${preview.requiredCapabilities.length ? `<div class="tiny">capabilities: ${esc(preview.requiredCapabilities.join(", "))}</div>` : ""}
      ${preview.allowedTools.length ? `<div class="tiny">allowedTools: ${esc(preview.allowedTools.join(", "))}</div>` : ""}
      ${preview.warnings.length ? `<div class="tiny warn">${esc(preview.warnings.join("; "))}</div>` : ""}
      <label class="tiny" style="display:block;margin-top:6px"><input id="skill-import-allow-scripts" type="checkbox" /> Разрешить scripts</label>
      <div class="btn-row" style="margin-top:8px">
        <button class="btn small" type="button" data-action="skill-import-request">Запросить approval</button>
        ${importApprovalId ? `<button class="btn small" type="button" data-action="skill-import-apply">Применить</button>` : ""}
      </div>
      ${importApprovalId ? `<div class="tiny">Approval создан. Подтвердите его в «Подтверждения», затем нажмите «Применить».</div>` : ""}
    </div>` : ""}
  </div>` : "";
  const catalogHtml = `<div class="card" data-tab="catalog"><div class="card-title">Каталог</div><div class="tiny">Установленные скиллы (read-only)</div><div style="margin-top:10px">${(model.catalog ?? []).length ? (model.catalog ?? []).map((item) => `<div class="provider-item"><div class="row between"><b>${esc(item.name)}</b><span class="chip">${esc(item.version)}</span></div><div class="tiny">${esc(item.status)} · ${esc(item.source)}${item.description ? ` · ${esc(item.description)}` : ""}</div></div>`).join("") : `<div class="tiny">Каталог пуст</div>`}</div></div>`;
  return `${spacePolicy}${packsCard}${importForm}${model.cliSkills ? cliSkillsPanelHtml(model.cliSkills) : ""}${catalogHtml}<div class="card">
    <div class="card-title">Доступные скиллы</div>
    <div class="tiny">Bundled-скиллы включены; unreviewed включаются только явно и требуют нужных capabilities.</div>
    <div style="margin-top:10px">${cards || `<div class="tiny">Скиллы не найдены</div>`}</div>
  </div>`;
}
