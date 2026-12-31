/** Spaces and rooms listing screen with create sheet (pure renderer). */
import { esc, fmtDate, icon } from "../lib/html.js";
import { peopleContentHtml, type PeopleScreenModel } from "./people.js";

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
  persona?: { name?: string; avatar?: string; color?: string; icon?: string };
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
  createRoomOpen: boolean;
  createRoomMode: "group" | "direct" | "space";
  /** Только администраторы видят участников пространства и управляют комнатами. */
  canManage: boolean;
  activeTab?: "rooms" | "people";
  people?: PeopleScreenModel | null;
  /** W-P6: поиск по комнатам. */
  query?: string;
}

/** W-P6: строки комнат (вынесено, чтобы фильтр перерисовывал только список). */
export function roomsListHtml(rooms: readonly RoomsRoomRow[]): string {
  return rooms
    .map((room) => `<button class="room-card" type="button" data-action="open-room" data-id="${esc(room.id)}">
      <span class="room-card-icon">${room.persona?.avatar ? `<img src="${esc(room.persona.avatar)}" alt="" width="24" height="24" style="border-radius:50%;object-fit:cover" />` : esc(room.persona?.icon || room.icon || "💬")}${room.persona?.color ? `<span class="room-persona-dot" data-color="${esc(room.persona.color)}" style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${esc(room.persona.color)};margin-left:3px" aria-hidden="true"></span>` : ""}</span>
      <span class="room-card-body">
        <span class="room-card-title">${room.persona?.name ? `${esc(room.persona.name)} · ` : ""}${esc(room.title)}${room.type === "direct" ? ` <span class="chip">личная</span>` : ""}${room.postingMode === "owners_only" ? ` <span class="chip">объявления</span>` : ""}${room.unreadCount ? ` <span class="chip warn">${esc(room.unreadCount)}</span>` : ""}${room.role ? ` <span class="chip">${esc(room.role)}</span>` : ""}</span>
        <span class="room-card-desc">${esc(room.lastMessage?.preview || room.description || "Рабочая комната")}</span>
        <span class="room-card-meta">${esc(fmtDate(room.updatedAt))}</span>
      </span>
    </button>`)
    .join("");
}

/** W-P6: фильтр комнат по запросу (без учёта регистра, ё = е). */
export function filterRooms(rooms: readonly RoomsRoomRow[], query: string): RoomsRoomRow[] {
  const q = query.trim().toLowerCase().replace(/ё/g, "е");
  if (!q) return [...rooms];
  return rooms.filter((room) => `${room.title} ${room.description ?? ""} ${room.lastMessage?.preview ?? ""} ${room.persona?.name ?? ""}`.toLowerCase().replace(/ё/g, "е").includes(q));
}

export function roomsScreenHtml(input: RoomsScreenModel): string {
  const spaces = input.spaces;
  const rooms = [...input.rooms].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  const activeSpace = spaces.find((space) => space.id === input.activeSpaceId);
  const canCreate = input.canManage && (activeSpace?.role === "space_owner" || activeSpace?.role === "space_admin" || activeSpace?.role === "member");
  const spaceOptions = spaces
    .map((space) => `<option value="${esc(space.id)}" ${space.id === input.activeSpaceId ? "selected" : ""}>${esc(space.icon || "🏠")} ${esc(space.name)}${space.role === "guest" ? " (гость)" : ""}</option>`)
    .join("");
  const filteredRooms = filterRooms(rooms, input.query ?? "");
  const cards = filteredRooms.length
    ? roomsListHtml(filteredRooms)
    : `<div class="empty"><div class="tiny">${rooms.length ? "Ничего не найдено" : "Комнат пока нет"}</div></div>`;
  const roomsSearch = `<div class="rooms-search-wrap"><input class="chats-search rooms-search" type="search" data-input="rooms-query" value="${esc(input.query ?? "")}" placeholder="Поиск по комнатам" aria-label="Поиск по комнатам" autocomplete="off"></div>`;
  const memberOptions = input.canManage
    ? input.spaceMembers
      .filter((member) => member.userId !== input.currentUserId && member.role !== "guest")
      .map((member) => `<option value="${esc(member.userId)}">${esc(member.displayName || member.userId)}</option>`)
      .join("")
    : "";
  const groupForm = canCreate
    ? `<div class="modal-form">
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
      <div class="tiny" style="margin-top:8px">После создания откройте комнату и нажмите «Правила Гриши» — там можно научить Гришу, что делать с фото и отчётами.</div>
      <div class="btn-row" style="margin-top:10px"><button class="btn small" type="button" data-action="create-room">Создать комнату</button></div>
    </div>`
    : `<div class="tiny">Создавать комнаты могут владелец, администратор или участник пространства.</div>`;
  const directForm = memberOptions
    ? `<div class="modal-form">
      <select id="direct-user" aria-label="Сотрудник">${memberOptions}</select>
      <div class="btn-row" style="margin-top:10px"><button class="btn small" type="button" data-action="create-direct">Открыть личную комнату</button></div>
    </div>`
    : `<div class="tiny">В пространстве пока нет других участников для личной комнаты.</div>`;
  const spaceForm = `<div class="modal-form">
    <div class="room-create-row">
      <input id="space-icon" type="text" maxlength="8" placeholder="🏠" aria-label="Иконка" style="max-width:72px" />
      <input id="space-name" type="text" maxlength="80" placeholder="Название пространства" aria-label="Название" />
    </div>
    <div class="room-create-row" style="margin-top:8px">
      <select id="space-kind" aria-label="Тип"><option value="business">Бизнес</option><option value="family">Семья</option><option value="personal">Личное</option><option value="other">Другое</option></select>
      <button class="btn small" type="button" data-action="create-space">Создать пространство</button>
    </div>
  </div>`;
  const isPeopleTab = input.canManage && input.activeTab === "people";
  const modalMode = activeSpace ? input.createRoomMode : "space";
  const createSheet = input.createRoomOpen && input.canManage
    ? `<dialog class="ui-sheet modal-card" data-native-dialog data-backdrop="create-room" data-modal="create-room" aria-label="Создать">
          <div class="row between"><b>Создать</b><button class="icon-btn" type="button" data-action="close-create-room" aria-label="Закрыть">${icon("close")}</button></div>
          ${activeSpace ? `<div class="screen-tabs modal-tabs">
            <button class="${modalMode === "group" ? "active" : ""}" type="button" data-action="set-create-room-mode" data-mode="group">Комната</button>
            <button class="${modalMode === "direct" ? "active" : ""}" type="button" data-action="set-create-room-mode" data-mode="direct">Личная</button>
            <button class="${modalMode === "space" ? "active" : ""}" type="button" data-action="set-create-room-mode" data-mode="space">Пространство</button>
          </div>` : `<div class="tiny" style="margin-top:8px">Сначала создайте пространство - комнаты живут внутри него.</div>`}
          ${modalMode === "group" ? groupForm : modalMode === "direct" ? directForm : spaceForm}
      </dialog>`
    : "";
  const peopleActions = isPeopleTab
    ? `${input.people?.data?.canInvite ? `<button class="btn small people-invite-cta" type="button" data-action="people-invite-open" aria-label="Пригласить" title="Пригласить">${icon("userPlus")}<span>Пригласить</span></button>` : ""}<button class="btn small sec people-add-cta" type="button" data-action="people-add-open" aria-label="Добавить" title="Добавить">${icon("plus")}<span>Добавить</span></button>`
    : input.canManage
      ? `<button class="icon-btn" type="button" data-action="open-create-room" aria-label="Создать комнату" title="Создать">${icon("plus")}</button>`
      : "";
  const headerSubtitle = activeSpace
    ? `${esc(activeSpace.icon || "🏠")} ${esc(activeSpace.name)}`
    : "Пространство";
  return `<div class="rooms-page rooms-full">
    <div class="rooms-header">
      <div class="rooms-header-title">${isPeopleTab ? "Люди" : "Комнаты"}<small>${headerSubtitle}</small></div>
      <div class="rooms-header-actions">
        ${spaces.length > 1 ? `<select id="space-select" data-change="select-space" aria-label="Пространство" ${spaces.length ? "" : "disabled"}>${spaceOptions || `<option value="">Нет пространств</option>`}</select>` : ""}
        ${peopleActions}
      </div>
    </div>
    ${input.canManage ? `<div class="screen-tabs room-module-tabs" role="tablist" aria-label="Разделы пространства">
      <button class="${!isPeopleTab ? "active" : ""}" type="button" role="tab" aria-selected="${!isPeopleTab}" data-action="switch-rooms-tab" data-tab="rooms">Комнаты</button>
      <button class="${isPeopleTab ? "active" : ""}" type="button" role="tab" aria-selected="${isPeopleTab}" data-action="switch-rooms-tab" data-tab="people">Люди</button>
    </div>` : ""}
    ${input.spacesLoading ? `<div class="skeleton short"></div>` : ""}
    ${isPeopleTab && input.people ? peopleContentHtml(input.people) : `${roomsSearch}${rooms.length ? `<div class="section-title">Недавние</div>` : ""}<div class="rooms-grid" id="rooms-list-2027">${cards}</div>${createSheet}`}
  </div>`;
}
