/** Space people directory: contacts-style rows, profile sheet, add-existing and invite flows. */
import { esc, fmtDate, icon } from "../lib/html.js";
import { qrSvg } from "../lib/qr.js";
import type { PeopleAccessLinkResult, PeopleCandidate, PeopleData, PeopleFilter, PeopleInviteResult, PersonItem } from "../types.js";

export interface PeopleScreenModel {
  data: PeopleData | null;
  loading: boolean;
  search: string;
  filter: PeopleFilter;
  currentUserId: string;
  modal: "add" | "invite" | "invite-result" | "reentry-result" | "person" | null;
  selectedPersonId: string | null;
  candidates: PeopleCandidate[];
  inviteResult: PeopleInviteResult | null;
  reentryResult: PeopleAccessLinkResult | null;
}

const SPACE_ROLE_LABELS: Record<string, string> = {
  owner: "Суперадмин",
  admin: "Администратор",
  employee: "Сотрудник",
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

function isAdminRole(role: string): boolean {
  return role === "space_owner" || role === "space_admin";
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

function personAvatar(person: Pick<PersonItem, "userId" | "displayName">, className = ""): string {
  return `<span class="person-avatar${className ? ` ${className}` : ""}" style="--avatar-hue:${avatarHue(person.userId)}" aria-hidden="true">${esc(personInitials(person.displayName))}</span>`;
}

function pendingAvatar(): string {
  return `<span class="person-avatar person-avatar-pending" aria-hidden="true">${icon("userPlus")}</span>`;
}

function matchesFilter(person: PersonItem, filter: PeopleFilter): boolean {
  if (filter === "admins") return isAdminRole(person.role);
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
  const word = person.rooms.length === 1 ? "комната" : person.rooms.length < 5 ? "комнаты" : "комнат";
  return `${icons} · ${person.rooms.length} ${word}`;
}

function personCardHtml(person: PersonItem, currentUserId: string): string {
  const admin = isAdminRole(person.role);
  const isSelf = person.userId === currentUserId;
  return `<button class="person-card" type="button" data-action="person-open" data-id="${esc(person.userId)}" data-person-row data-search="${esc(person.displayName.toLowerCase())}" data-role="${esc(person.role)}" data-rooms="${person.rooms.length}">
    ${personAvatar(person)}
    <span class="person-card-main">
      <span class="person-card-title">${esc(person.displayName)}${isSelf ? ` <span class="chip">вы</span>` : ""}</span>
      <span class="person-card-meta"><span class="person-role${admin ? " admin" : ""}">${esc(roleLabel(person.role))}</span> · ${roomSummary(person)}</span>
    </span>
    <span class="person-card-side">
      ${person.hasTelegram ? `<span class="person-tg" title="Telegram подключён" aria-label="Telegram подключён">✈</span>` : ""}
      <span class="person-card-chevron" aria-hidden="true">${icon("chevronRight")}</span>
    </span>
  </button>`;
}

function pendingInvitesHtml(data: PeopleData, canInvite: boolean): string {
  if (data.pendingInvites.length === 0) return "";
  const roomTitles = new Map(data.rooms.map((room) => [room.id, room.title]));
  const rows = data.pendingInvites
    .map((invite) => {
      const rooms = invite.roomIds.map((id) => roomTitles.get(id) ?? id);
      return `<div class="pending-invite-row" data-pending-invite>
        ${pendingAvatar()}
        <div class="pending-invite-main">
          <b>${esc(roleLabel(invite.role))} · приглашённый</b>
          <div class="tiny">Ожидает входа · до ${esc(fmtDate(invite.expiresAt))}${rooms.length ? ` · ${esc(rooms.join(", "))}` : ""}</div>
        </div>
        ${canInvite ? `<div class="pending-invite-actions"><button class="btn small ghost people-invite-revoke" type="button" data-action="people-invite-replace" data-id="${esc(invite.id)}">Заменить</button><button class="btn small ghost people-invite-revoke" type="button" data-action="people-invite-revoke" data-id="${esc(invite.id)}" aria-label="Отозвать приглашение">Отозвать</button></div>` : ""}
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
          <span class="person-room-icon" aria-hidden="true">${esc(room.icon || "💬")}</span>
          <span class="person-room-name">${esc(room.title)}</span>
          <span class="chip">Всё пространство</span>
        </div>`;
      }
      const owner = membership?.explicitRole === "owner";
      const disabled = !room.canManageMembers || owner;
      const note = owner ? "Владелец комнаты" : !room.canManageMembers ? "Нет прав" : "";
      return `<label class="person-room-row${disabled ? " muted" : ""}">
        <input type="checkbox" data-change="person-room-toggle" data-user-id="${esc(person.userId)}" data-room-id="${esc(room.id)}" ${checked ? "checked" : ""} ${disabled ? "disabled" : ""} />
        <span class="person-room-icon" aria-hidden="true">${esc(room.icon || "💬")}</span>
        <span class="person-room-name">${esc(room.title)}</span>
        ${note ? `<span class="tiny">${esc(note)}</span>` : ""}
      </label>`;
    })
    .join("");
}

function chatAccessHtml(person: PersonItem): string {
  if (person.tenantRole === "viewer") {
    return `<div class="people-sheet-section"><div class="people-section-title">Личный чат</div><div class="tiny">Наблюдателю личный чат недоступен — только чтение.</div></div>`;
  }
  if (person.tenantRole !== "member") {
    const available = person.chatAccess ?? ["owner", "admin", "employee"].includes(person.tenantRole);
    return `<div class="people-sheet-section"><div class="people-section-title">Личный чат</div><div class="tiny">${available ? "Доступен по роли." : "Недоступен."}</div></div>`;
  }
  const editable = person.chatAccessEditable === true;
  return `<div class="people-sheet-section">
      <div class="people-section-title">Личный чат</div>
      <label class="person-room-row">
        <input type="checkbox" data-change="person-chat-access" data-user-id="${esc(person.userId)}" ${person.chatAccess ? "checked" : ""} ${editable ? "" : "disabled"} />
        <span class="person-room-name">Дать доступ к личному чату</span>
      </label>
      <div class="tiny">Появится вкладка «Чат» — личная переписка с Гришей. Комнаты и остальные права не меняются.</div>
    </div>`;
}

function personSheetHtml(person: PersonItem, input: PeopleScreenModel): string {
  const data = input.data!;
  const editableRole = person.role === "member" || person.role === "viewer" || person.role === "guest";
  const admin = isAdminRole(person.role);
  const roleControl = editableRole
    ? `<label class="field-label" for="person-role">Роль в пространстве</label>
      <div class="person-role-row">
        <select id="person-role" class="search">
          <option value="member" ${person.role === "member" ? "selected" : ""}>Пользователь — общается в комнатах</option>
          <option value="viewer" ${person.role === "viewer" ? "selected" : ""}>Наблюдатель — только читает</option>
        </select>
        <button class="btn small" type="button" data-action="person-role-save" data-id="${esc(person.userId)}">Сохранить</button>
      </div>`
    : `<div class="person-role-static"><span class="tiny">Роль в пространстве</span><span class="chip${admin ? " ok" : ""}">${esc(roleLabel(person.role))}</span></div>`;
  const isSelf = person.userId === input.currentUserId;
  return `<dialog class="ui-sheet modal-card people-sheet" data-native-dialog data-backdrop="person" data-modal="person" aria-label="Профиль участника">
    <div class="people-sheet-top">
      ${personAvatar(person, "person-avatar-lg")}
      <div class="people-sheet-identity">
        <b class="people-sheet-name">${esc(person.displayName)}</b>
        <div class="tiny">${esc(roleLabel(person.role))}${person.hasTelegram ? " · Telegram подключён" : " · Telegram не подключён"}</div>
      </div>
      <button class="icon-btn" type="button" data-action="people-close-modal" aria-label="Закрыть">${icon("close")}</button>
    </div>
    <div class="people-sheet-summary">В пространстве с ${esc(fmtDate(person.joinedAt))} · ${roomSummary(person)}</div>
    <div class="people-sheet-actions">
      ${isSelf ? "" : `<button class="btn" type="button" data-action="person-direct" data-id="${esc(person.userId)}">${icon("message")} Написать</button>`}
      ${isSelf || person.tenantRole === "owner" ? "" : `<button class="btn small sec" type="button" data-action="person-reentry-link" data-id="${esc(person.userId)}">${icon("link")} Ссылка для входа</button>`}
      <button class="btn small sec" type="button" data-action="person-rooms-focus">${icon("chat")} Комнаты</button>
    </div>
    <div class="people-sheet-section">
      ${roleControl}
    </div>
    ${chatAccessHtml(person)}
    <div class="people-sheet-section">
      <div class="people-section-title">Комнаты в пространстве</div>
      <div class="person-rooms">${roomsTogglesHtml(person, data)}</div>
    </div>
    ${isSelf || person.role === "space_owner" ? "" : `<div class="people-sheet-danger">
      <button class="btn small ghost danger" type="button" data-action="person-remove" data-id="${esc(person.userId)}">${icon("trash")} Удалить из пространства</button>
    </div>`}
  </dialog>`;
}

function addModalHtml(input: PeopleScreenModel): string {
  const data = input.data!;
  const candidates = input.candidates;
  const candidateRows = candidates
    .map((candidate) => `<label class="people-candidate-row" data-people-candidate data-search="${esc(candidate.displayName.toLowerCase())}">
      ${personAvatar({ userId: candidate.userId, displayName: candidate.displayName })}
      <span class="people-candidate-main"><b>${esc(candidate.displayName)}</b><span class="tiny">${esc(tenantRoleLabel(candidate.role))}${candidate.hasTelegram ? " · Telegram подключён" : ""}</span></span>
      <input type="checkbox" name="people-candidate" value="${esc(candidate.userId)}" aria-label="Выбрать ${esc(candidate.displayName)}" />
    </label>`)
    .join("");
  const manageableRooms = data.rooms.filter((room) => room.visibility === "members" && room.canManageMembers);
  const roomsBlock = manageableRooms.length
    ? `<div class="people-section-title">Добавить в комнаты</div>
      <div class="people-room-options">${manageableRooms.map((room) => `<label class="people-room-option"><input type="checkbox" name="people-add-room" value="${esc(room.id)}" /><span>${esc(room.icon || "💬")} ${esc(room.title)}</span></label>`).join("")}</div>`
    : "";
  return `<dialog class="ui-sheet modal-card people-modal" data-native-dialog data-backdrop="people-add" data-modal="people-add" aria-label="Добавить в пространство">
    <div class="people-modal-head"><b>Добавить в «${esc(data.space.name)}»</b><button class="icon-btn" type="button" data-action="people-close-modal" aria-label="Закрыть">${icon("close")}</button></div>
    ${candidates.length
      ? `<div class="people-modal-search"><span class="people-search-icon" aria-hidden="true">${icon("search")}</span><input id="people-add-search" type="search" data-input="people-add-search" placeholder="Поиск по имени" aria-label="Поиск пользователей" /></div>
        <div class="people-candidate-list" id="people-candidate-list">${candidateRows}</div>
        <div class="empty tiny" id="people-add-empty" hidden>Никого не нашли</div>
        <div class="people-modal-footer">
          <label class="field-label" for="people-add-role">Роль в пространстве</label>
          <select id="people-add-role" class="search">
            <option value="member">Пользователь — общается в комнатах</option>
            <option value="viewer">Наблюдатель — только читает</option>
          </select>
          ${roomsBlock}
          <div class="btn-row"><button class="btn" id="people-add-submit" type="button" data-action="people-add-submit" disabled>Добавить выбранных</button></div>
        </div>`
      : `<div class="empty tiny people-modal-empty"><b>Все участники Гриши уже здесь</b><span>Осталось только пригласить нового человека.</span></div>
        <div class="btn-row people-modal-footer">${data.canInvite ? `<button class="btn" type="button" data-action="people-invite-open">Пригласить нового</button>` : ""}<button class="btn small ghost" type="button" data-action="people-close-modal">Закрыть</button></div>`}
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
    <div class="people-modal-head"><b>Пригласить в «${esc(data.space.name)}»</b><button class="icon-btn" type="button" data-action="people-close-modal" aria-label="Закрыть">${icon("close")}</button></div>
    <div class="people-invite-note">${icon("shield")}<span>Код создаёт суперадмин. Человек откроет ссылку, введёт код и имя — и сразу попадёт в пространство. Код одноразовый.</span></div>
    <div class="people-form-grid">
      <label class="field-label" for="people-invite-role">Роль в Грише</label>
      <select id="people-invite-role" class="search">
        <option value="member">Пользователь — только комнаты</option>
        <option value="admin">Администратор — всё, кроме кодов</option>
      </select>
      <label class="field-label" for="people-invite-ttl">Срок действия кода</label>
      <select id="people-invite-ttl" class="search">
        <option value="1">1 час</option>
        <option value="24" selected>24 часа — по умолчанию</option>
        <option value="168">7 дней</option>
      </select>
    </div>
    ${roomsBlock}
    <div class="btn-row people-modal-actions"><button class="btn" type="button" data-action="people-invite-create">${icon("userPlus")} Создать приглашение</button></div>
  </dialog>`;
}

function inviteResultModalHtml(result: PeopleInviteResult): string {
  const role = SPACE_ROLE_LABELS[result.role] ?? result.role;
  const qr = qrSvg(result.url, "QR-код приглашения");
  return `<dialog class="ui-sheet modal-card people-modal people-invite-result" data-native-dialog data-backdrop="people-invite-result" data-modal="people-invite-result" aria-label="Приглашение создано">
    <div class="people-modal-head"><b>Приглашение создано</b><button class="icon-btn" type="button" data-action="people-close-modal" aria-label="Закрыть">${icon("close")}</button></div>
    <div class="invite-result-box">
      <div class="invite-result-head">
        <div>
          <div class="tiny">Код приглашения</div>
          <code class="invite-code">${esc(result.code)}</code>
        </div>
        ${qr ? `<div class="invite-qr">${qr}</div>` : ""}
      </div>
      <div class="tiny">Ссылка</div>
      <code class="invite-link">${esc(result.url)}</code>
      <div class="btn-row">
        <button class="btn small" type="button" data-action="people-share" data-kind="link">${icon("share")} Поделиться</button>
        <button class="btn small sec" type="button" data-action="people-copy" data-kind="link">${icon("copy")} Ссылка</button>
        <button class="btn small ghost" type="button" data-action="people-copy" data-kind="code">Код</button>
      </div>
    </div>
    <div class="tiny invite-result-meta">Роль: ${esc(role)} · пространство: «${esc(result.spaceName)}»${result.roomCount ? ` · комнат: ${result.roomCount}` : ""} · действует до ${esc(fmtDate(result.expiresAt))}.</div>
    <div class="btn-row people-modal-actions"><button class="btn small sec" type="button" data-action="people-close-modal">Готово</button></div>
  </dialog>`;
}

function reentryResultModalHtml(result: PeopleAccessLinkResult): string {
  const qr = qrSvg(result.url, "QR-код для входа");
  return `<dialog class="ui-sheet modal-card people-modal people-invite-result" data-native-dialog data-backdrop="people-reentry-result" data-modal="reentry-result" aria-label="Ссылка для входа готова">
    <div class="people-modal-head"><b>Ссылка для входа готова</b><button class="icon-btn" type="button" data-action="people-close-modal" aria-label="Закрыть">${icon("close")}</button></div>
    <div class="invite-result-box">
      <div class="invite-result-head">
        <div>
          <div class="tiny">Для: ${esc(result.displayName || "участник")}</div>
          <div class="invite-code" style="font-size:13px">Откройте ссылку — вход выполнится автоматически</div>
        </div>
        ${qr ? `<div class="invite-qr">${qr}</div>` : ""}
      </div>
      <div class="tiny">Персональная ссылка</div>
      <code class="invite-link">${esc(result.url)}</code>
      <div class="btn-row">
        <button class="btn small" type="button" data-action="people-share" data-kind="link">${icon("share")} Отправить</button>
        <button class="btn small sec" type="button" data-action="people-copy" data-kind="link">${icon("copy")} Копировать</button>
      </div>
    </div>
    <div class="tiny invite-result-meta">Действует до ${esc(fmtDate(result.expiresAt))} · входов: до ${result.maxUses} · человек попадёт в свой аккаунт, новый не создаётся.</div>
    <div class="btn-row people-modal-actions"><button class="btn small sec" type="button" data-action="people-close-modal">Готово</button></div>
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
  if (input.modal === "reentry-result") return input.reentryResult ? reentryResultModalHtml(input.reentryResult) : "";
  return "";
}

export function peopleContentHtml(input: PeopleScreenModel): string {
  if (input.loading && !input.data) {
    return `<div class="people-page"><div class="skeleton"></div><div class="skeleton short"></div></div>`;
  }
  const data = input.data;
  if (!data) {
    return `<div class="people-page"><div class="empty"><div class="people-empty-icon" aria-hidden="true">${icon("users")}</div><div class="tiny">Нет данных о людях пространства. Выберите пространство или обновите список.</div></div></div>`;
  }
  const visibleMembers = data.members.filter((person) => matchesFilter(person, input.filter) && matchesSearch(person, input.search));
  const counts: Record<PeopleFilter, number> = {
    all: data.members.length,
    admins: data.members.filter((person) => matchesFilter(person, "admins")).length,
    members: data.members.filter((person) => matchesFilter(person, "members")).length,
    viewers: data.members.filter((person) => matchesFilter(person, "viewers")).length,
    no_rooms: data.members.filter((person) => matchesFilter(person, "no_rooms")).length,
  };
  const filterButtons = FILTERS.map((filter) => `<button type="button" class="chip people-filter-chip${input.filter === filter.key ? " active" : ""}" data-action="people-filter" data-filter="${filter.key}">${esc(filter.label)}${counts[filter.key] ? ` <span>${counts[filter.key]}</span>` : ""}</button>`).join("");
  const sorted = [...visibleMembers].sort((a, b) => a.displayName.localeCompare(b.displayName, "ru", { sensitivity: "base" }));
  const groups: Array<{ key: string; title: string; rows: PersonItem[] }> = [
    { key: "admins", title: "Администраторы", rows: sorted.filter((person) => isAdminRole(person.role)) },
    { key: "members", title: "Участники", rows: sorted.filter((person) => !isAdminRole(person.role)) },
  ];
  const groupHtml = groups
    .filter((group) => group.rows.length > 0)
    .map((group) => `<section class="people-group" data-people-group="${group.key}">
      <div class="people-section-title">${esc(group.title)} <span class="chip">${group.rows.length}</span></div>
      <div class="people-group-rows">${group.rows.map((person) => personCardHtml(person, input.currentUserId)).join("")}</div>
    </section>`)
    .join("");
  const hasMembers = data.members.length > 0;
  const ownCount = data.members.filter((person) => person.userId === input.currentUserId).length;
  const onlySelf = hasMembers && data.members.length === 1 && ownCount === 1;
  const totalRooms = data.rooms.length;
  return `<div class="people-page" data-people-page>
    <div class="people-toolbar">
      <div class="people-search"><span class="people-search-icon" aria-hidden="true">${icon("search")}</span><input id="people-search" type="search" data-input="people-search" value="${esc(input.search)}" placeholder="Поиск по имени" aria-label="Поиск людей" autocomplete="off" /></div>
      <div class="people-filters" role="tablist" aria-label="Фильтр людей">${filterButtons}</div>
      <div class="people-count" aria-live="polite">${data.members.length} ${data.members.length === 1 ? "человек" : data.members.length < 5 ? "человека" : "человек"} · ${totalRooms} ${totalRooms === 1 ? "комната" : totalRooms < 5 ? "комнаты" : "комнат"}</div>
    </div>
    ${input.loading ? `<div class="tiny people-loading">Обновляем список…</div>` : ""}
    ${pendingInvitesHtml(data, data.canInvite)}
    ${hasMembers
      ? `<div class="people-list" id="people-rows" data-filter="${esc(input.filter)}">${groupHtml}</div>
        <div class="empty" id="people-no-results" ${visibleMembers.length ? "hidden" : ""}><div class="people-empty-icon" aria-hidden="true">${icon("users")}</div><div class="tiny">Никого не нашли. Измените фильтр или запрос.</div></div>`
      : `<div class="empty people-empty"><div class="people-empty-icon" aria-hidden="true">${icon("users")}</div><b>В этом пространстве пока никого нет</b><div class="tiny">Пригласите человека по коду или добавьте уже зарегистрированного из Гриши.</div><div class="btn-row">${data.canInvite ? `<button class="btn small" type="button" data-action="people-invite-open">${icon("userPlus")} Пригласить</button>` : ""}<button class="btn small sec" type="button" data-action="people-add-open">${icon("plus")} Добавить из Гриши</button></div></div>`}
    ${onlySelf ? `<div class="people-hint">В пространстве пока только вы. Добавьте людей или отправьте приглашение.</div>` : ""}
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
  list.querySelectorAll<HTMLElement>("[data-people-group]").forEach((group) => {
    group.hidden = group.querySelectorAll<HTMLElement>("[data-person-row]:not([hidden])").length === 0;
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
