/** Spaces and rooms listing screen (pure renderer). */
import { esc, fmtDate } from "../lib/html.js";

export interface RoomsSpaceRow {
  id: string;
  name: string;
  icon?: string;
  role?: string;
}

export interface RoomsRoomRow {
  id: string;
  title: string;
  icon?: string;
  type: string;
  postingMode: string;
  unreadCount?: number;
  role?: string | null;
  description?: string;
  updatedAt: string;
  lastMessage?: { preview: string };
}

export interface RoomsMemberRow {
  userId: string;
  displayName?: string;
  role: string;
}

export interface RoomsScreenModel {
  spaces: RoomsSpaceRow[];
  activeSpaceId: string | null;
  spacesLoading: boolean;
  rooms: RoomsRoomRow[];
  spaceMembers: RoomsMemberRow[];
  currentUserId: string | undefined;
}

export function roomsScreenHtml(input: RoomsScreenModel): string {
  const spaces = input.spaces;
  const rooms = [...input.rooms].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  const activeSpace = spaces.find((space) => space.id === input.activeSpaceId);
  const canCreate = activeSpace?.role === "space_owner" || activeSpace?.role === "space_admin" || activeSpace?.role === "member";
  const canManageSpace = activeSpace?.role === "space_owner" || activeSpace?.role === "space_admin";
  const spaceOptions = spaces
    .map((space) => `<option value="${esc(space.id)}" ${space.id === input.activeSpaceId ? "selected" : ""}>${esc(space.icon || "🏠")} ${esc(space.name)}${space.role === "guest" ? " (гость)" : ""}</option>`)
    .join("");
  const cards = rooms.length
    ? rooms
        .map((room) => `<button class="room-card" type="button" data-action="open-room" data-id="${esc(room.id)}">
          <span class="room-card-icon">${esc(room.icon || "💬")}</span>
          <span class="room-card-body">
            <span class="room-card-title">${esc(room.title)}${room.type === "direct" ? ` <span class="chip">личная</span>` : ""}${room.postingMode === "owners_only" ? ` <span class="chip">объявления</span>` : ""}${room.unreadCount ? ` <span class="chip warn">${room.unreadCount}</span>` : ""}${room.role ? ` <span class="chip">${esc(room.role)}</span>` : ""}</span>
            <span class="room-card-desc">${esc(room.lastMessage?.preview || room.description || "Рабочая комната")}</span>
            <span class="room-card-meta">${esc(fmtDate(room.updatedAt))}</span>
          </span>
        </button>`)
        .join("")
    : `<div class="empty"><div class="tiny">Комнат пока нет</div></div>`;
  const memberOptions = input.spaceMembers
    .filter((member) => member.userId !== input.currentUserId && member.role !== "guest")
    .map((member) => `<option value="${esc(member.userId)}">${esc(member.displayName || member.userId)}</option>`)
    .join("");
  return `<div class="rooms-page">
    <div class="rooms-intro">
      <div class="card-title">Пространства и комнаты</div>
      <div class="tiny">Пространство объединяет комнаты. Внутри комнаты можно отвечать в ветке, прикреплять файлы и звать Гришу через «Гриша, ...».</div>
      <div class="btn-row" style="margin-top:8px">
        <select id="space-select" data-change="select-space" aria-label="Пространство" ${spaces.length ? "" : "disabled"}>${spaceOptions || `<option value="">Нет пространств</option>`}</select>
      </div>
    </div>
    ${input.spacesLoading ? `<div class="skeleton short"></div>` : ""}
    <div class="rooms-grid">${cards}</div>
    ${canCreate ? `<div class="card">
      <div class="card-title">Новая комната</div>
      <div class="room-create-row">
        <input id="room-icon" type="text" maxlength="8" placeholder="💬" aria-label="Иконка" style="max-width:72px" />
        <input id="room-title" type="text" maxlength="80" placeholder="Название комнаты" aria-label="Название" />
      </div>
      <input id="room-description" type="text" maxlength="240" placeholder="Для чего эта комната" aria-label="Описание" style="margin-top:8px" />
      <div class="room-create-row" style="margin-top:8px">
        <select id="room-visibility" aria-label="Видимость"><option value="members">Только участники</option><option value="space">Всё пространство</option></select>
        <select id="room-posting" aria-label="Публикация"><option value="all_members">Все участники</option><option value="owners_only">Только владельцы</option></select>
        <select id="room-ai" aria-label="Гриша"><option value="mention_only">По упоминанию</option><option value="always">Всегда</option><option value="off">Выкл</option></select>
      </div>
      <div class="btn-row" style="margin-top:8px"><button class="btn small" type="button" data-action="create-room">Создать комнату</button></div>
    </div>` : ""}
    ${canCreate && memberOptions ? `<div class="card">
      <div class="card-title">Личная комната</div>
      <div class="room-create-row"><select id="direct-user" aria-label="Сотрудник">${memberOptions}</select><button class="btn small sec" type="button" data-action="create-direct">Написать</button></div>
    </div>` : ""}
    <div class="card">
      <div class="card-title">Новое пространство</div>
      <div class="room-create-row">
        <input id="space-icon" type="text" maxlength="8" placeholder="🏠" aria-label="Иконка" style="max-width:72px" />
        <input id="space-name" type="text" maxlength="80" placeholder="Название пространства" aria-label="Название" />
      </div>
      <div class="room-create-row" style="margin-top:8px">
        <select id="space-kind" aria-label="Тип"><option value="business">Бизнес</option><option value="family">Семья</option><option value="personal">Личное</option><option value="other">Другое</option></select>
        <label class="tiny" style="display:flex;align-items:center;gap:6px"><input id="space-default-rooms" type="checkbox" checked /> Создать базовые комнаты</label>
        <button class="btn small" type="button" data-action="create-space">Создать пространство</button>
      </div>
      ${canManageSpace && input.activeSpaceId ? `<div class="btn-row" style="margin-top:8px"><button class="btn small sec" type="button" data-action="create-room-templates">Добавить шаблонные комнаты</button></div>` : ""}
    </div>
  </div>`;
}
