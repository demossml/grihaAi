import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { peopleContentHtml, type PeopleScreenModel } from "./people.js";
import type { PeopleData } from "../types.js";

function model(overrides: Partial<PeopleScreenModel> = {}): PeopleScreenModel {
  const data: PeopleData = {
    space: { id: "s1", name: "Основное", icon: "🏠" },
    rooms: [
      { id: "r1", title: "Общая", icon: "💬", visibility: "members", canManageMembers: true },
      { id: "r2", title: "Флудилка", visibility: "space", canManageMembers: false },
    ],
    members: [
      {
        userId: "u1",
        displayName: "Анна Петрова",
        role: "member",
        tenantRole: "member",
        joinedAt: "2026-01-01T00:00:00.000Z",
        hasTelegram: false,
        rooms: [{ id: "r1", title: "Общая", icon: "💬", visibility: "members", explicitRole: "editor" }],
      },
      {
        userId: "u2",
        displayName: "Иван Админ",
        role: "space_admin",
        tenantRole: "admin",
        joinedAt: "2026-01-02T00:00:00.000Z",
        hasTelegram: true,
        rooms: [],
      },
    ],
    pendingInvites: [{ id: "inv1", role: "member", expiresAt: "2026-12-31T00:00:00.000Z", createdAt: "2026-12-01T00:00:00.000Z", roomIds: ["r1"] }],
    canInvite: true,
  };
  return {
    data,
    loading: false,
    search: "",
    filter: "all",
    currentUserId: "u-owner",
    modal: null,
    selectedPersonId: null,
    candidates: [],
    inviteResult: null,
    reentryResult: null,
    ...overrides,
  };
}

describe("space people screen", () => {
  it("renders the directory with search, filters, people and pending invites", () => {
    const html = peopleContentHtml(model());
    assert.match(html, /Поиск по имени/);
    assert.match(html, /data-filter="all"/);
    assert.match(html, /Анна Петрова/);
    assert.match(html, /Иван Админ/);
    assert.match(html, /Пользователь/);
    assert.match(html, /Администратор/);
    assert.match(html, /Ожидают входа/);
    assert.match(html, /data-action="people-invite-revoke"/);
    assert.match(html, /data-action="people-invite-replace"/);
    assert.match(html, /data-people-page/);
  });

  it("hides invite revocation when the viewer is not an invite owner", () => {
    const base = model();
    const html = peopleContentHtml({ ...base, data: { ...base.data!, canInvite: false } });
    assert.match(html, /Ожидают входа/);
    assert.equal(html.includes('data-action="people-invite-revoke"'), false);
  });

  it("shows an empty state and does not render people rows when there are no members", () => {
    const base = model();
    const html = peopleContentHtml({ ...base, data: { ...base.data!, members: [] } });
    assert.match(html, /В этом пространстве пока никого нет/);
    assert.equal(html.includes('id="people-rows"'), false);
  });

  it("renders the person sheet with role, room toggles and actions", () => {
    const html = peopleContentHtml(model({ modal: "person", selectedPersonId: "u1" }));
    assert.match(html, /data-modal="person"/);
    assert.match(html, /id="person-role"/);
    assert.match(html, /data-action="person-role-save" data-id="u1"/);
    assert.match(html, /data-change="person-room-toggle"/);
    assert.match(html, /data-room-id="r1"/);
    assert.match(html, /Всё пространство/);
    assert.match(html, /data-action="person-direct" data-id="u1"/);
    assert.match(html, /data-action="person-reentry-link" data-id="u1"/);
    assert.match(html, /data-action="person-remove" data-id="u1"/);
  });

  it("shows the personal-chat toggle for a tenant member in the person sheet", () => {
    const base = model();
    const withChat = {
      ...base,
      modal: "person" as const,
      selectedPersonId: "u1",
      data: {
        ...base.data!,
        members: base.data!.members.map((m) => (m.userId === "u1" ? { ...m, chatAccess: false, chatAccessEditable: true } : m)),
      },
    };
    const off = peopleContentHtml(withChat);
    assert.match(off, /data-change="person-chat-access" data-user-id="u1"/);
    assert.match(off, /Дать доступ к личному чату/);
    assert.equal(/data-change="person-chat-access" data-user-id="u1" checked/.test(off), false);

    const onModel = {
      ...withChat,
      data: { ...withChat.data, members: withChat.data.members.map((m) => (m.userId === "u1" ? { ...m, chatAccess: true } : m)) },
    };
    const on = peopleContentHtml(onModel);
    assert.match(on, /data-change="person-chat-access" data-user-id="u1" checked/);

    // админ — статичная подпись, без тумблера
    const adminHtml = peopleContentHtml(model({ modal: "person", selectedPersonId: "u2" }));
    assert.equal(adminHtml.includes('data-change="person-chat-access"'), false);
    assert.match(adminHtml, /Доступен по роли/);

    // viewer — без тумблера и без возможности выдать
    const viewerBase = model();
    const viewerHtml = peopleContentHtml({
      ...viewerBase,
      modal: "person",
      selectedPersonId: "u1",
      data: {
        ...viewerBase.data!,
        members: viewerBase.data!.members.map((m) => (m.userId === "u1" ? { ...m, tenantRole: "viewer", chatAccess: false, chatAccessEditable: false } : m)),
      },
    });
    assert.equal(viewerHtml.includes('data-change="person-chat-access"'), false);
    assert.match(viewerHtml, /Наблюдателю личный чат недоступен/);
  });

  it("renders the direct-login link result modal for an existing person", () => {
    const html = peopleContentHtml(model({
      modal: "reentry-result",
      reentryResult: {
        url: "https://example.test/app/?reentry=TOKEN123",
        expiresAt: "2026-12-31T00:00:00.000Z",
        maxUses: 2,
        displayName: "Анна Петрова",
      },
    }));
    assert.match(html, /data-modal="reentry-result"/);
    assert.match(html, /Ссылка для входа готова/);
    assert.match(html, /https:\/\/example\.test\/app\/\?reentry=TOKEN123/);
    assert.match(html, /Анна Петрова/);
    assert.match(html, /data-action="people-share"/);
    assert.match(html, /data-action="people-copy"/);
    assert.match(html, /class="invite-qr-svg"/);
  });

  it("renders the add-existing modal with candidates and manageable rooms", () => {
    const html = peopleContentHtml(model({
      modal: "add",
      candidates: [{ userId: "u3", displayName: "Мария", role: "member", hasTelegram: false }],
    }));
    assert.match(html, /data-modal="people-add"/);
    assert.match(html, /Мария/);
    assert.match(html, /name="people-candidate"/);
    assert.match(html, /name="people-add-room" value="r1"/);
    assert.equal(html.includes('name="people-add-room" value="r2"'), false);
    assert.match(html, /data-action="people-add-submit"/);
  });

  it("renders the invite flow and result for the owner only", () => {
    const invite = peopleContentHtml(model({ modal: "invite" }));
    assert.match(invite, /data-modal="people-invite"/);
    assert.match(invite, /id="people-invite-role"/);
    assert.match(invite, /data-action="people-invite-create"/);
    const result = peopleContentHtml(model({
      modal: "invite-result",
      inviteResult: { code: "A7K2M9QX", url: "https://example.test/app/?invite=A7K2M9QX", expiresAt: "2026-12-31T00:00:00.000Z", role: "member", spaceName: "Основное", roomCount: 1 },
    }));
    assert.match(result, /A7K2M9QX/);
    assert.match(result, /data-action="people-copy" data-kind="link"/);
    assert.match(result, /data-action="people-copy" data-kind="code"/);
    assert.match(result, /data-action="people-share"/);
    assert.match(result, /class="invite-qr-svg"/);

    const base = model();
    const nonOwner = peopleContentHtml({ ...base, modal: "invite", data: { ...base.data!, canInvite: false } });
    assert.equal(nonOwner.includes('data-modal="people-invite"'), false);
  });
});
