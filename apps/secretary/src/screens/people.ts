/** Space people directory: list, filters, person sheet, add-existing and invite flows. */
import { esc, fmtDate, icon } from "../lib/html.js";
import type { PeopleCandidate, PeopleData, PeopleFilter, PeopleInviteResult, PersonItem } from "../types.js";

export interface PeopleScreenModel {
  data: PeopleData | null;
  loading: boolean;
  search: string;
  filter: PeopleFilter;
  currentUserId: string;
  modal: "add" | "invite" | "invite-result" | "person" | null;
  selectedPersonId: string | null;
  candidates: PeopleCandidate[];
  inviteResult: PeopleInviteResult | null;
}

const SPACE_ROLE_LABELS: Record<string, string> = {
  space_owner: "Владелец пространства",
  space_admin: "Администратор",
  member: "Пользователь",
  viewer: "Наблюдатель",
  guest: "Гость",
};

const TENANT_ROLE_LABELS: Record<string, string> = {
  owner: "Суперадмин",
  admin: "Администратор",
  employee: "Сотрудник",
  member: "Пользователь",
  viewer: "Наблюдатель",
};

const FILTERS: Array<{ key: PeopleFilter; label: string }> = [
  { key: "all", label: "Все" },
  { key: "admins", label: "Админы" },
  { key: "members", label: "Пользователи" },
  { key: "viewers", label: "Наблюдатели" },
  { key: "no_rooms", label: "Без комнат" },
];

function roleLabel(role: string): string {
  return SPACE_ROLE_LABELS[role] ?? role;
}

function tenantRoleLabel(role: string): string {
  return TENANT_ROLE_LABELS[role] ?? role;
}

function personInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  return parts.slice(0, 2).map((part) => part[0]!.toUpperCase()).join("");
}

function avatarHue(userId: string): number {
  let hash = 0;
  for (let i = 0; i < userId.length; i++) hash = (hash * 31 + userId.charCodeAt(i)) % 360;
  return hash;
}

function personAvatar(person: Pick<PersonItem, "userId" | "displayName">): string {
  return `<span class="person-avatar" style="--avatar-hue:${avatarHue(person.userId)}" aria-hidden="true">${esc(personInitials(person.displayName))}</span>`;
}

function matchesFilter(person: PersonItem, filter: PeopleFilter): boolean {
  if (filter === "admins") return person.role === "space_owner" || person.role === "space_admin";
  if (filter === "members") return person.role === "member";
  if (filter === "viewers") return person.role === "viewer";
  if (filter === "no_rooms") return person.rooms.length === 0;
  return true;
}

function matchesSearch(person: PersonItem, query: string): boolean {
  const needle = query.trim().toLowerCase();
  return needle.length === 0 || person.displayName.toLowerCase().includes(needle);
}

function roomSummary(person: PersonItem): string {
  if (person.rooms.length === 0) return "Без комнат";
  const icons = person.rooms.slice(0, 3).map((room) => esc(room.icon || "💬")).join(" ");
  return `${icons} · ${person.rooms.length} ${person.rooms.length === 1 ? "комната" : person.rooms.length < 5 ? "комнаты" : "комнат"}`;
}

function personCardHtml(person: PersonItem, currentUserId: string): string {
  const admin = person.role === "space_owner" || person.role === "space_admin";
  const isSelf = person.userId === currentUserId;
  return `<button class="person-card" type="button" data-action="person-open" data-id="${esc(person.userId)}" data-person-row data-search="${esc(person.displayName.toLowerCase())}" data-role="${esc(person.role)}" data-rooms="${person.rooms.length}">
    ${personAvatar(person)}
    <span class="person-card-main">
      <span class="person-card-title">${esc(person.displayName)}${isSelf ? ` <span class="chip">вы</span>` : ""}</span>
      <span class="person-card-meta">${roomSummary(person)} · в пространстве с ${esc(fmtDate(person.joinedAt))}</span>
    </span>
    <span class="person-card-side">
      <span class="chip${admin ? " ok" : ""}">${esc(roleLabel(person.role))}</span>
      <span class="person-card-chevron" aria-hidden="true">›</span>
    </span>
  </button>`;
}

function pendingInvitesHtml(data: PeopleData, canInvite: boolean): string {
  if (data.pendingInvites.length === 0) return "";
  const roomTitles = new Map(data.rooms.map((room) => [room.id, room.title]));
  const rows = data.pendingInvites
    .map((invite) => {
      const rooms = invite.roomIds.map((id) => roomTitles.get(id) ?? id);
      return `<div class="pending-invite-row">
        <div class="pending-invite-main">
          <b>${esc(roleLabel(invite.role))} · приглашённый</b>
          <div class="tiny">До ${esc(fmtDate(invite.expiresAt))}${rooms.length ? ` · комнаты: ${esc(rooms.join(", "))}` : ""}</div>
        </div>
        ${canInvite ? `<button class="btn small sec" type="button" data-action="people-invite-revoke" data-id="${esc(invite.id)}">Отозвать</button>` : ""}
      </div>`;
    })
    .join("");
  return `<section class="people-pending" aria-label="Ожидают входа">
    <div class="people-section-title">Ожидают входа <span class="chip">${data.pendingInvites.length}</span></div>
    ${rows}
  </section>`;
}

function roomsTogglesHtml(person: PersonItem, data: PeopleData): string {
  if (data.rooms.length === 0) return `<div class="tiny">В пространстве пока нет комнат.</div>`;
  return data.rooms
    .map((room) => {
      const membership = person.rooms.find((item) => item.id === room.id);
      const checked = Boolean(membership);
      const isSpace = room.visibility === "space";
      if (isSpace) {
        return `<div class="person-room-row">
          <span class="person-room-name">${esc(room.icon || "💬")} ${esc(room.title)}</span>
          <span class="chip">Всё пространство</span>
        </div>`;
      }
      const owner = membership?.explicitRole === "owner";
      const disabled = !room.canManageMembers || owner;
      const note = owner ? "Владелец комнаты" : !room.canManageMembers ? "Нет прав" : "";
      return `<label class="person-room-row${disabled ? " muted" : ""}">
        <input type="checkbox" data-change="person-room-toggle" data-user-id="${esc(person.userId)}" data-room-id="${esc(room.id)}" ${checked ? "checked" : ""} ${disabled ? "disabled" : ""} />
        <span class="person-room-name">${esc(room.icon || "💬")} ${esc(room.title)}</span>
        ${note ? `<span class="tiny">${esc(note)}</span>` : ""}
      </label>`;
    })
    .join("");
}

function personSheetHtml(person: PersonItem, input: PeopleScreenModel): string {
  const data = input.data!;
  const editableRole = person.role === "member" || person.role === "viewer" || person.role === "guest";
  const roleControl = editableRole
    ? `<label class="field-label" for="person-role">Роль в пространстве</label>
      <div class="row" style="gap:8px;align-items:center">
        <select id="person-role" class="search" style="margin:0;flex:1">
          <option value="member" ${person.role === "member" ? "selected" : ""}>Пользователь</option>
          <option value="viewer" ${person.role === "viewer" ? "selected" : ""}>Наблюдатель</option>
        </select>
        <button class="btn small" type="button" data-action="person-role-save" data-id="${esc(person.userId)}">Сохранить</button>
      </div>`
    : `<div class="tiny">Роль: <span class="chip${person.role === "space_owner" || person.role === "space_admin" ? " ok" : ""}">${esc(roleLabel(person.role))}</span></div>`;
  const isSelf = person.userId === input.currentUserId;
  return `<dialog class="ui-sheet modal-card people-sheet" data-native-dialog data-backdrop="person" data-modal="person" aria-label="Профиль участника">
    <div class="row between">
      <div class="row" style="gap:10px;align-items:center">${personAvatar(person)}<div><b>${esc(person.displayName)}</b><div class="tiny">${esc(roleLabel(person.role))}${person.hasTelegram ? " · Telegram подключён" : " · Telegram не подключён"}</div></div></div>
      <button class="icon-btn" type="button" data-action="people-close-modal" aria-label="Закрыть">${icon("close")}</button>
    </div>
    <div class="tiny" style="margin-top:8px">В пространстве с ${esc(fmtDate(person.joinedAt))}. ${roomSummary(person)}.</div>
    <div style="margin-top:12px">${roleControl}</div>
    <div class="people-section-title" style="margin-top:14px">Комнаты</div>
    <div class="person-rooms">${roomsTogglesHtml(person, data)}</div>
    <div class="btn-row" style="margin-top:14px">
      ${isSelf ? "" : `<button class="btn small sec" type="button" data-action="person-direct" data-id="${esc(person.userId)}">${icon("send")} Открыть личную комнату</button>`}
      ${isSelf || person.role === "space_owner" ? "" : `<button class="btn small sec danger" type="button" data-action="person-remove" data-id="${esc(person.userId)}">${icon("trash")} Удалить из пространства</button>`}
    </div>
  </dialog>`;
}

function addModalHtml(input: PeopleScreenModel): string {
  const data = input.data!;
  const candidates = input.candidates;
  const candidateRows = candidates
    .map((candidate) => `<label class="people-candidate-row" data-people-candidate data-search="${esc(candidate.displayName.toLowerCase())}">
      <input type="checkbox" name="people-candidate" value="${esc(candidate.userId)}" />
      <span class="people-candidate-main"><b>${esc(candidate.displayName)}</b><span class="tiny">${esc(tenantRoleLabel(candidate.role))}${candidate.hasTelegram ? " · Telegram подключён" : ""}</span></span>
    </label>`)
    .join("");
  const manageableRooms = data.rooms.filter((room) => room.visibility === "members" && room.canManageMembers);
  const roomsBlock = manageableRooms.length
    ? `<div class="people-section-title">Добавить в комнаты</div>
      <div class="people-room-options">${manageableRooms.map((room) => `<label class="people-room-option"><input type="checkbox" name="people-add-room" value="${esc(room.id)}" /><span>${esc(room.icon || "💬")} ${esc(room.title)}</span></label>`).join("")}</div>`
    : "";
  return `<dialog class="ui-sheet modal-card people-modal" data-native-dialog data-backdrop="people-add" data-modal="people-add" aria-label="Добавить в пространство">
    <div class="row between"><b>Добавить в «${esc(data.space.name)}»</b><button class="icon-btn" type="button" data-action="people-close-modal" aria-label="Закрыть">${icon("close")}</button></div>
    ${candidates.length
      ? `<div class="people-modal-search"><input id="people-add-search" type="search" data-input="people-add-search" placeholder="Поиск по имени" aria-label="Поиск пользователей" /></div>
        <div class="people-candidate-list" id="people-candidate-list">${candidateRows}</div>
        <div class="empty tiny" id="people-add-empty" hidden>Никого не нашли</div>
        <div class="people-section-title">Роль в пространстве</div>
        <select id="people-add-role" class="search" style="margin:0;width:100%">
          <option value="member">Пользователь — общается в назначенных комнатах</option>
          <option value="viewer">Наблюдатель — только читает</option>
        </select>
        ${roomsBlock}
        <div class="btn-row" style="margin-top:12px"><button class="btn" type="button" data-action="people-add-submit">Добавить выбранных</button></div>`
      : `<div class="empty tiny">Все участники Гриши уже в этом пространстве.</div>
        <div class="btn-row" style="margin-top:12px">${data.canInvite ? `<button class="btn" type="button" data-action="people-invite-open">Пригласить нового</button>` : ""}<button class="btn small sec" type="button" data-action="people-close-modal">Закрыть</button></div>`}
  </dialog>`;
}

function inviteModalHtml(input: PeopleScreenModel): string {
  const data = input.data!;
  const manageableRooms = data.rooms.filter((room) => room.visibility === "members" && room.canManageMembers);
  const roomsBlock = manageableRooms.length
    ? `<div class="people-section-title">Сразу добавить в комнаты</div>
      <div class="people-room-options">${manageableRooms.map((room) => `<label class="people-room-option"><input type="checkbox" name="people-invite-room" value="${esc(room.id)}" /><span>${esc(room.icon || "💬")} ${esc(room.title)}</span></label>`).join("")}</div>`
    : "";
  return `<dialog class="ui-sheet modal-card people-modal" data-native-dialog data-backdrop="people-invite" data-modal="people-invite" aria-label="Пригласить в пространство">
    <div class="row between"><b>Пригласить в «${esc(data.space.name)}»</b><button class="icon-btn" type="button" data-action="people-close-modal" aria-label="Закрыть">${icon("close")}</button></div>
    <div class="tiny" style="margin-top:6px">Код создаёт суперадмин. Человек откроет ссылку в браузере, введёт код и имя — и сразу попадёт в пространство.</div>
    <label class="field-label" for="people-invite-role" style="margin-top:12px">Роль в Грише</label>
    <select id="people-invite-role" class="search" style="margin:0;width:100%">
      <option value="member">Пользователь</option>
      <option value="admin">Администратор</option>
    </select>
    ${roomsBlock}
    <label class="field-label" for="people-invite-ttl" style="margin-top:12px">Срок действия кода</label>
    <select id="people-invite-ttl" class="search" style="margin:0;width:100%">
      <option value="24" selected>24 часа</option>
      <option value="1">1 час</option>
      <option value="168">7 дней</option>
    </select>
    <div class="btn-row" style="margin-top:12px"><button class="btn" type="button" data-action="people-invite-create">Создать приглашение</button></div>
  </dialog>`;
}

function inviteResultModalHtml(result: PeopleInviteResult): string {
  const role = SPACE_ROLE_LABELS[result.role] ?? result.role;
  return `<dialog class="ui-sheet modal-card people-modal" data-native-dialog data-backdrop="people-invite-result" data-modal="people-invite-result" aria-label="Приглашение создано">
    <div class="row between"><b>Приглашение создано</b><button class="icon-btn" type="button" data-action="people-close-modal" aria-label="Закрыть">${icon("close")}</button></div>
    <div class="invite-result-box">
      <div class="tiny">Код</div>
      <code class="invite-code">${esc(result.code)}</code>
      <div class="tiny" style="margin-top:8px">Ссылка</div>
      <code class="invite-link">${esc(result.url)}</code>
      <div class="btn-row" style="margin-top:10px">
        <button class="btn small" type="button" data-action="people-copy" data-kind="link">${icon("copy")} Копировать ссылку</button>
        <button class="btn small sec" type="button" data-action="people-copy" data-kind="code">Копировать код</button>
      </div>
    </div>
    <div class="tiny" style="margin-top:10px">Роль: ${esc(role)} · пространство: «${esc(result.spaceName)}»${result.roomCount ? ` · комнат: ${result.roomCount}` : ""} · действует до ${esc(fmtDate(result.expiresAt))}. Код одноразовый.</div>
    <div class="btn-row" style="margin-top:12px"><button class="btn small sec" type="button" data-action="people-close-modal">Готово</button></div>
  </dialog>`;
}

function modalsHtml(input: PeopleScreenModel): string {
  if (!input.data || !input.modal) return "";
  if (input.modal === "person") {
    const person = input.data.members.find((item) => item.userId === input.selectedPersonId);
    return person ? personSheetHtml(person, input) : "";
  }
  if (input.modal === "add") return addModalHtml(input);
  if (input.modal === "invite") return input.data.canInvite ? inviteModalHtml(input) : "";
  if (input.modal === "invite-result") return input.inviteResult ? inviteResultModalHtml(input.inviteResult) : "";
  return "";
}

export function peopleContentHtml(input: PeopleScreenModel): string {
  if (input.loading && !input.data) {
    return `<div class="people-page"><div class="skeleton"></div><div class="skeleton short"></div></div>`;
  }
  const data = input.data;
  if (!data) {
    return `<div class="people-page"><div class="empty"><div class="tiny">Не удалось загрузить людей пространства.</div></div></div>`;
  }
  const visibleMembers = data.members.filter((person) => matchesFilter(person, input.filter) && matchesSearch(person, input.search));
  const counts: Record<PeopleFilter, number> = {
    all: data.members.length,
    admins: data.members.filter((person) => matchesFilter(person, "admins")).length,
    members: data.members.filter((person) => matchesFilter(person, "members")).length,
    viewers: data.members.filter((person) => matchesFilter(person, "viewers")).length,
    no_rooms: data.members.filter((person) => matchesFilter(person, "no_rooms")).length,
  };
  const filterButtons = FILTERS.map((filter) => `<button type="button" class="chip people-filter-chip${input.filter === filter.key ? " active" : ""}" data-action="people-filter" data-filter="${filter.key}">${esc(filter.label)} ${counts[filter.key]}</button>`).join("");
  const rows = visibleMembers.map((person) => personCardHtml(person, input.currentUserId)).join("");
  const hasMembers = data.members.length > 0;
  return `<div class="people-page" data-people-page>
    <div class="people-toolbar">
      <div class="people-search"><span class="people-search-icon" aria-hidden="true">${icon("search")}</span><input id="people-search" type="search" data-input="people-search" value="${esc(input.search)}" placeholder="Поиск по имени" aria-label="Поиск людей" /></div>
      <div class="people-filters" role="tablist" aria-label="Фильтр людей">${filterButtons}</div>
    </div>
    ${input.loading ? `<div class="tiny people-loading">Обновляем список…</div>` : ""}
    ${pendingInvitesHtml(data, data.canInvite)}
    ${hasMembers
      ? `<div class="people-list" id="people-rows" data-filter="${esc(input.filter)}">${rows}</div>
        <div class="empty" id="people-no-results" ${visibleMembers.length ? "hidden" : ""}><div class="tiny">Никого не нашли. Измените фильтр или запрос.</div></div>`
      : `<div class="empty people-empty"><div class="people-empty-icon" aria-hidden="true">${icon("users")}</div><b>В этом пространстве пока никого нет</b><div class="tiny">Пригласите человека по коду или добавьте уже зарегистрированного из Гриши.</div></div>`}
    ${modalsHtml(input)}
  </div>`;
}

/** Live client-side filtering for already rendered person rows (keeps search focus). */
export function filterPeopleRows(): void {
  const list = document.getElementById("people-rows");
  if (!list) return;
  const query = (document.getElementById("people-search") as HTMLInputElement | null)?.value.trim().toLowerCase() ?? "";
  const filter = (list.dataset.filter ?? "all") as PeopleFilter;
  let visible = 0;
  list.querySelectorAll<HTMLElement>("[data-person-row]").forEach((row) => {
    const matchesRole =
      filter === "all" ||
      (filter === "admins" && (row.dataset.role === "space_owner" || row.dataset.role === "space_admin")) ||
      (filter === "members" && row.dataset.role === "member") ||
      (filter === "viewers" && row.dataset.role === "viewer") ||
      (filter === "no_rooms" && Number(row.dataset.rooms ?? "0") === 0);
    const matchesQuery = !query || (row.dataset.search ?? "").includes(query);
    const show = matchesRole && matchesQuery;
    row.hidden = !show;
    if (show) visible++;
  });
  const empty = document.getElementById("people-no-results");
  if (empty) empty.hidden = visible > 0;
}

/** Live client-side filtering for candidates in the add-existing modal. */
export function filterPeopleCandidates(): void {
  const list = document.getElementById("people-candidate-list");
  if (!list) return;
  const query = (document.getElementById("people-add-search") as HTMLInputElement | null)?.value.trim().toLowerCase() ?? "";
  let visible = 0;
  list.querySelectorAll<HTMLElement>("[data-people-candidate]").forEach((row) => {
    const show = !query || (row.dataset.search ?? "").includes(query);
    row.hidden = !show;
    if (show) visible++;
  });
  const empty = document.getElementById("people-add-empty");
  if (empty) empty.hidden = visible > 0;
}
