/** Spaces and rooms listing screen with create sheet (pure renderer). */
import { esc, fmtDate, icon } from "../lib/html.js";
import { isFlagEnabled } from "../lib/flags.js";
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
  /** 2027: мобильная раскладка .ph-* (прототип, строки 360–380). */
  mobile?: boolean;
}

const VARIANT_BY_INDEX = ["v", "a", "b", "t", "o"] as const;
function roomVariant(room: RoomsRoomRow, index: number): string {
  if (room.type === "direct") return "a";
  if (room.postingMode === "owners_only") return "t";
  return VARIANT_BY_INDEX[index % VARIANT_BY_INDEX.length] ?? "v";
}
function roomPreview(room: RoomsRoomRow): string {
  return room.lastMessage?.preview || room.description || "Рабочая комната";
}
function roomTime(room: RoomsRoomRow): string {
  const ts = Date.parse(room.updatedAt);
  if (!Number.isFinite(ts)) return "";
  return new Date(ts).toLocaleDateString("ru-RU", { day: "numeric", month: "short" });
}

/** Прототипная строка комнаты (`.chat-item` / `.ph-chat`). */
function roomIconSvg(variant: string): string {
  if (variant === "a" || variant === "o") return `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 6l4 6-4 6M13 6l4 6-4 6"/></svg>`;
  if (variant === "v" || variant === "t") return `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l7 3v6c0 4-3 7-7 9-4-2-7-5-7-9V6l7-3z"/><path d="M9 12l2 2 4-4"/></svg>`;
  return `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l7 3v6c0 4-3 7-7 9-4-2-7-5-7-9V6l7-3z"/></svg>`;
}
function roomRowHtml(room: RoomsRoomRow, index: number, mobile = false): string {
  const variant = roomVariant(room, index);
  const badge = room.unreadCount ? `<span class="unread">${esc(room.unreadCount)}</span>` : "";
  const iconHtml = room.persona?.avatar
    ? `<img src="${esc(room.persona.avatar)}" alt="" width="${mobile ? 18 : 20}" height="${mobile ? 18 : 20}" style="border-radius:50%;object-fit:cover" />`
    : roomIconSvg(variant);
  if (mobile) {
    return `<a class="ph-chat" href="/rooms/${esc(room.id)}" data-action="open-room" data-id="${esc(room.id)}"><span class="ci ${variant}">${iconHtml}</span><span class="tx"><b>${esc(room.title)}</b><small>${esc(roomPreview(room))}</small></span><span class="mt"><time>${esc(roomTime(room))}</time></span>${badge}</a>`;
  }
  return `<a class="chat-item room-card" href="/rooms/${esc(room.id)}" data-action="open-room" data-id="${esc(room.id)}"><span class="ci ${variant}">${iconHtml}</span><span class="txt"><b>${esc(room.persona?.name ? `${room.persona.name} · ` : "")}${esc(room.title)}${room.type === "direct" ? ` <span class="chip">личная</span>` : ""}${room.postingMode === "owners_only" ? ` <span class="chip">объявления</span>` : ""}${room.role ? ` <span class="chip">${esc(room.role)}</span>` : ""}</b><small>${esc(roomPreview(room))}</small></span><span class="side-meta"><time>${esc(roomTime(room))}</time>${badge}</span></a>`;
}

/** W-P6: строки комнат (вынесено, чтобы фильтр перерисовывал только список). */
export function roomsListHtml(rooms: readonly RoomsRoomRow[]): string {
  return rooms.map((room, index) => roomRowHtml(room, index)).join("");
}

/** W-P6: фильтр комнат по запросу (без учёта регистра, ё = е). */
export function filterRooms(rooms: readonly RoomsRoomRow[], query: string): RoomsRoomRow[] {
  const q = query.trim().toLowerCase().replace(/ё/g, "е");
  if (!q) return [...rooms];
  return rooms.filter((room) => `${room.title} ${room.description ?? ""} ${room.lastMessage?.preview ?? ""} ${room.persona?.name ?? ""}`.toLowerCase().replace(/ё/g, "е").includes(q));
}

/** Q6: мобильный экран комнат по прототипу — .ph-listhead/.ph-search/.ph-chats/.ph-sec/.ph-chat. */
export function roomsMobileHtml(input: RoomsScreenModel): string {
  const rooms = [...input.rooms].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  const filtered = filterRooms(rooms, input.query ?? "");
  const rows = filtered.map((room, index) => roomRowHtml(room, index, true)).join("");
  const list = rows || `<div class="emptybox"><span class="orb" aria-hidden="true"></span><b>${rooms.length ? "Ничего не найдено" : "Комнат пока нет"}</b><small>${rooms.length ? "Попробуйте другой запрос." : "Создайте первую комнату кнопкой «+»."}</small></div>`;
  return `<div class="screen rooms-screen rooms-page rooms-full rooms-mobile" data-mobile="1">
    <div class="ph-listhead">
      <h1 class="ph-title">Комнаты</h1>
      <div class="grow"></div>
      <button class="iconb" type="button" data-action="open-command-palette" aria-label="Поиск и команды" data-tip="Поиск и команды">${icon("search")}</button>
      <button class="iconb" type="button" data-action="go-screen" data-screen="more" aria-label="Ещё" data-tip="Ещё">${icon("chevronRight")}</button>
      ${input.canManage ? `<button class="iconb" type="button" data-action="open-create-room" aria-label="Новая комната" data-tip="Новая комната">${icon("plus")}</button>` : ""}
      <button class="iconb" type="button" data-action="switch-rooms-tab" data-tab="${input.activeTab === "people" ? "rooms" : "people"}" aria-label="Меню" data-tip="Люди и комнаты">${icon("more")}</button>
    </div>
    <div class="ph-search"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/></svg><input type="search" data-input="rooms-query" value="${esc(input.query ?? "")}" placeholder="Поиск по комнатам" aria-label="Поиск по комнатам" autocomplete="off" /></div>
    ${input.activeTab === "people" && input.canManage && input.people ? peopleContentHtml(input.people) : `<div class="ph-chats" id="rooms-list-2027"><div class="ph-sec">Недавние</div>${list}</div>`}
    ${input.createRoomOpen && input.canManage ? `<div class="sheet-overlay" role="presentation" data-backdrop="create-room"><div class="sheet-card" role="dialog" aria-modal="true" aria-label="Создать комнату"><div class="row between"><b>Создать</b><button class="iconb" type="button" data-action="close-create-room" aria-label="Закрыть" data-tip="Закрыть">${icon("close")}</button></div><label class="field"><span>Название комнаты</span><input id="room-title" type="text" maxlength="80" placeholder="Название комнаты" aria-label="Название" /></label><label class="field"><span>Описание</span><input id="room-description" type="text" maxlength="240" placeholder="Для чего эта комната" aria-label="Описание" /></label><div class="sheet-actions"><button class="btn ghost" type="button" data-action="close-create-room">Отмена</button><button class="btn pri" type="button" data-action="create-room">Создать комнату</button></div></div></div>` : ""}
  </div>`;
}

export function roomsScreenHtml(input: RoomsScreenModel): string {
  const design = isFlagEnabled("design2027");
  if (design && input.mobile) return roomsMobileHtml(input);
  const spaces = input.spaces;
  const rooms = [...input.rooms].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  const activeSpace = spaces.find((space) => space.id === input.activeSpaceId);
  const canCreate = input.canManage && (activeSpace?.role === "space_owner" || activeSpace?.role === "space_admin" || activeSpace?.role === "member");
  const spaceOptions = spaces
    .map((space) => `<option value="${esc(space.id)}" ${space.id === input.activeSpaceId ? "selected" : ""}>${esc(space.icon || "🏠")} ${esc(space.name)}${space.role === "guest" ? " (гость)" : ""}</option>`)
    .join("");
  const filteredRooms = filterRooms(rooms, input.query ?? "");
  const cards = filteredRooms.length
    ? filteredRooms.map((room, index) => roomRowHtml(room, index)).join("")
    : `<div class="emptybox"><span class="orb" aria-hidden="true"></span><b>${rooms.length ? "Ничего не найдено" : "Комнат пока нет"}</b><small>${rooms.length ? "Попробуйте другой запрос." : "Создайте первую комнату."}</small></div>`;
  const roomsSearch = `<div class="chats-search rooms-search-wrap"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/></svg><input class="rooms-search" type="search" data-input="rooms-query" value="${esc(input.query ?? "")}" placeholder="Поиск по комнатам" aria-label="Поиск по комнатам" autocomplete="off" /></div>`;
  const memberOptions = input.canManage
    ? input.spaceMembers
      .filter((member) => member.userId !== input.currentUserId && member.role !== "guest")
      .map((member) => `<option value="${esc(member.userId)}">${esc(member.displayName || member.userId)}</option>`)
      .join("")
    : "";
  const groupForm = canCreate
    ? `<div class="modal-form form-grid">
      <label class="field"><span>Иконка</span><input id="room-icon" type="text" maxlength="8" placeholder="💬" aria-label="Иконка" /></label>
      <label class="field"><span>Название комнаты</span><input id="room-title" type="text" maxlength="80" placeholder="Название комнаты" aria-label="Название" /></label>
      <label class="field full"><span>Описание</span><input id="room-description" type="text" maxlength="240" placeholder="Для чего эта комната" aria-label="Описание" /></label>
      <label class="field"><span>Видимость</span><select id="room-visibility" aria-label="Видимость"><option value="members">Только участники</option><option value="space">Всё пространство</option></select></label>
      <label class="field"><span>Публикация</span><select id="room-posting" aria-label="Публикация"><option value="all_members">Все участники</option><option value="owners_only">Только владельцы</option></select></label>
      <label class="field"><span>Гриша</span><select id="room-ai" aria-label="Гриша"><option value="mention_only">По упоминанию</option><option value="always">Всегда</option><option value="off">Выкл</option></select></label>
      <div class="tiny full">После создания откройте комнату и нажмите «Правила Гриши» — там можно научить Гришу, что делать с фото и отчётами.</div>
      <div class="btn-row full"><button class="btn pri" type="button" data-action="create-room">Создать комнату</button></div>
    </div>`
    : `<div class="tiny">Создавать комнаты могут владелец, администратор или участник пространства.</div>`;
  const directForm = memberOptions
    ? `<div class="modal-form form-grid">
      <label class="field full"><span>Сотрудник</span><select id="direct-user" aria-label="Сотрудник">${memberOptions}</select></label>
      <div class="btn-row full"><button class="btn pri" type="button" data-action="create-direct">Открыть личную комнату</button></div>
    </div>`
    : `<div class="tiny">В пространстве пока нет других участников для личной комнаты.</div>`;
  const spaceForm = `<div class="modal-form form-grid">
    <label class="field"><span>Иконка</span><input id="space-icon" type="text" maxlength="8" placeholder="🏠" aria-label="Иконка" /></label>
    <label class="field"><span>Название пространства</span><input id="space-name" type="text" maxlength="80" placeholder="Название пространства" aria-label="Название" /></label>
    <label class="field"><span>Тип</span><select id="space-kind" aria-label="Тип"><option value="business">Бизнес</option><option value="family">Семья</option><option value="personal">Личное</option><option value="other">Другое</option></select></label>
    <div class="btn-row full"><button class="btn pri" type="button" data-action="create-space">Создать пространство</button></div>
  </div>`;
  const isPeopleTab = input.canManage && input.activeTab === "people";
  const modalMode = activeSpace ? input.createRoomMode : "space";
  const createSheet = input.createRoomOpen && input.canManage
    ? `<dialog class="ui-sheet modal-card sheet-card" data-native-dialog data-backdrop="create-room" data-modal="create-room" aria-label="Создать">
          <div class="row between"><b>Создать</b><button class="iconb" type="button" data-action="close-create-room" aria-label="Закрыть" data-tip="Закрыть">${icon("close")}</button></div>
          ${activeSpace ? `<div class="screen-tabs modal-tabs tabs">
            <button class="${modalMode === "group" ? "active" : ""}" type="button" data-action="set-create-room-mode" data-mode="group">Комната</button>
            <button class="${modalMode === "direct" ? "active" : ""}" type="button" data-action="set-create-room-mode" data-mode="direct">Личная</button>
            <button class="${modalMode === "space" ? "active" : ""}" type="button" data-action="set-create-room-mode" data-mode="space">Пространство</button>
          </div>` : `<div class="tiny" style="margin-top:8px">Сначала создайте пространство - комнаты живут внутри него.</div>`}
          ${modalMode === "group" ? groupForm : modalMode === "direct" ? directForm : spaceForm}
      </dialog>`
    : "";
  const peopleActions = isPeopleTab
    ? `${input.people?.data?.canInvite ? `<button class="btn small people-invite-cta" type="button" data-action="people-invite-open" aria-label="Пригласить" data-tip="Пригласить">${icon("userPlus")}<span>Пригласить</span></button>` : ""}<button class="btn small sec people-add-cta" type="button" data-action="people-add-open" aria-label="Добавить" data-tip="Добавить">${icon("plus")}<span>Добавить</span></button>`
    : input.canManage
      ? `<button class="iconb" type="button" data-action="open-create-room" aria-label="Создать комнату" data-tip="Создать комнату">${icon("plus")}</button>`
      : "";
  const headerSubtitle = activeSpace
    ? `${activeSpace.icon || "🏠"} ${activeSpace.name}`
    : "Пространство";
  const actions = `<div class="rooms-toolbar">
      ${spaces.length > 1 ? `<select id="space-select" data-change="select-space" aria-label="Пространство" ${spaces.length ? "" : "disabled"}>${spaceOptions || `<option value="">Нет пространств</option>`}</select>` : ""}
      ${peopleActions}
    </div>`;
  return `<div class="screen rooms-screen rooms-page rooms-full">
    ${design ? "" : `<div class="rooms-header">
      <div class="rooms-header-title">${isPeopleTab ? "Люди" : "Комнаты"}<small>${headerSubtitle}</small></div>
      <div class="rooms-header-actions">${actions}</div>
    </div>`}
    ${design ? actions : ""}
    ${input.canManage ? `<div class="screen-tabs room-module-tabs" role="tablist" aria-label="Разделы пространства">
      <button class="${!isPeopleTab ? "active" : ""}" type="button" role="tab" aria-selected="${!isPeopleTab}" data-action="switch-rooms-tab" data-tab="rooms">Комнаты</button>
      <button class="${isPeopleTab ? "active" : ""}" type="button" role="tab" aria-selected="${isPeopleTab}" data-action="switch-rooms-tab" data-tab="people">Люди</button>
    </div>` : ""}
    ${input.spacesLoading ? `<div class="skeleton short"></div>` : ""}
    ${isPeopleTab && input.people ? peopleContentHtml(input.people) : `${roomsSearch}${rooms.length ? `<div class="section-title">Недавние</div>` : ""}<div class="chats-list rooms-grid" id="rooms-list-2027">${cards}</div>${createSheet}`}
  </div>`;
}
