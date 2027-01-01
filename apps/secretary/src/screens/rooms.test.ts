import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { filterRooms, roomsListHtml, roomsScreenHtml, type RoomsScreenModel } from "./rooms.js";

function model(overrides: Partial<RoomsScreenModel> = {}): RoomsScreenModel {
  return {
    spaces: [{ id: "s1", name: "Business", icon: "🏠", role: "space_owner" }],
    activeSpaceId: "s1",
    spacesLoading: false,
    rooms: [
      {
        id: "r1",
        title: "Barista",
        type: "group",
        postingMode: "all_members",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ],
    spaceMembers: [{ userId: "u2", displayName: "Employee", role: "member" }],
    currentUserId: "u1",
    createRoomOpen: false,
    createRoomMode: "group",
    canManage: true,
    ...overrides,
  };
}

describe("rooms screen", () => {
  it("shows only the room list and plus before opening the create sheet", () => {
    const html = roomsScreenHtml(model());
    assert.match(html, /data-action="open-create-room"/);
    assert.match(html, /class="chat-item room-card"/);
    assert.equal(html.includes('id="room-title"'), false);
    assert.equal(html.includes('id="space-name"'), false);
    assert.equal(html.includes('data-action="create-room-templates"'), false);
    assert.equal(html.includes('data-action="create-space"'), false);
  });

  it("renders the create sheet with tabs and closes via backdrop", () => {
    const group = roomsScreenHtml(model({ createRoomOpen: true, createRoomMode: "group" }));
    assert.match(group, /data-backdrop="create-room"/);
    assert.match(group, /data-action="close-create-room"/);
    assert.match(group, /id="room-title"/);
    assert.match(group, /data-action="set-create-room-mode" data-mode="direct"/);
    assert.match(group, /data-action="create-room"/);

    const direct = roomsScreenHtml(model({ createRoomOpen: true, createRoomMode: "direct" }));
    assert.match(direct, /id="direct-user"/);
    assert.match(direct, /data-action="create-direct"/);

    const space = roomsScreenHtml(model({ createRoomOpen: true, createRoomMode: "space" }));
    assert.match(space, /id="space-name"/);
    assert.match(space, /data-action="create-space"/);
    assert.equal(space.includes("space-default-rooms"), false);
  });

  it("asks to create a space first when none exists", () => {
    const html = roomsScreenHtml(model({ spaces: [], activeSpaceId: null, createRoomOpen: true, createRoomMode: "group" }));
    assert.match(html, /Сначала создайте пространство/);
    assert.match(html, /data-action="create-space"/);
    assert.equal(html.includes('data-action="set-create-room-mode"'), false);
  });

  it("hides room creation and space members from non-admin users", () => {
    const html = roomsScreenHtml(model({ canManage: false, createRoomOpen: true, createRoomMode: "direct" }));
    assert.match(html, /data-action="open-room"/);
    assert.equal(html.includes('data-action="open-create-room"'), false);
    assert.equal(html.includes('data-modal="create-room"'), false);
    assert.equal(html.includes('id="direct-user"'), false);
    assert.equal(html.includes('id="space-name"'), false);
    assert.equal(html.includes("Employee"), false);
  });
});

describe("W-P6: поиск по комнатам", () => {
  it("фильтр по названию/описанию без учёта регистра и ё", () => {
    const rooms = [
      { id: "r1", title: "Ёлка", type: "group", postingMode: "all_members", updatedAt: "2026-01-01T00:00:00.000Z", description: "Новый год" },
      { id: "r2", title: "Barista", type: "group", postingMode: "all_members", updatedAt: "2026-01-02T00:00:00.000Z", lastMessage: { preview: "Смена открыта" } },
    ] as unknown as RoomsScreenModel["rooms"];
    assert.deepEqual(filterRooms(rooms, "елка").map((r) => r.id), ["r1"]);
    assert.deepEqual(filterRooms(rooms, "смена").map((r) => r.id), ["r2"]);
    assert.equal(filterRooms(rooms, "").length, 2);
  });
  it("экран рендерит поле поиска, список и пустой результат", () => {
    const html = roomsScreenHtml(model({ query: "zzz" }));
    assert.match(html, /data-input="rooms-query"/);
    assert.match(html, /placeholder="Поиск по комнатам"/);
    assert.match(html, /id="rooms-list-2027"/);
    assert.match(html, /Ничего не найдено/);
    assert.match(roomsScreenHtml(model({ query: "bar" })), /Barista/);
    assert.doesNotMatch(roomsListHtml([]), /room-card/);
  });
});
