import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { chatBulkModalHtml, intentsModalHtml, programsSectionHtml } from "./panels.js";
import { devicesScreenHtml } from "./ops.js";
import { searchScreenHtml } from "./search.js";
import { calendarScreenHtml } from "./calendar.js";

describe("G5-33 intents UI", () => {
  it("renders create form and active intents with cancel", () => {
    const html = intentsModalHtml({
      open: true,
      loading: false,
      intents: [{ id: "i1", triggerKeyword: "договор", actionText: "проверить сроки", status: "active", createdAt: "2026-01-01T00:00:00.000Z" }],
    });
    assert.match(html, /data-action="intent-create"/);
    assert.match(html, /id="intent-trigger"/);
    assert.match(html, /id="intent-action"/);
    assert.match(html, /data-action="intent-cancel" data-id="i1"/);
    assert.match(html, /договор/);
    assert.match(html, /проверить сроки/);
  });
});

describe("G5-20 bulk chat UI", () => {
  it("renders selection, stale selector and actions", () => {
    const html = chatBulkModalHtml({
      open: true,
      conversations: [
        { id: "c1", channel: "pwa", title: "Старый чат", updatedAt: "2025-01-01T00:00:00.000Z" },
        { id: "c2", channel: "pwa", title: "Новый чат", updatedAt: "2026-01-01T00:00:00.000Z", pinned: true },
      ],
      selection: ["c1"],
      hasUndo: true,
    });
    assert.match(html, /data-action="bulk-select-stale"/);
    assert.match(html, /data-change="bulk-chat-toggle" data-id="c1" checked/);
    assert.match(html, /data-action="bulk-apply" data-mode="archive"/);
    assert.match(html, /data-action="bulk-apply" data-mode="delete"/);
    assert.match(html, /data-action="bulk-undo"/);
    assert.match(html, /Выбрано: 1/);
  });
});

describe("G5-34 programs UI", () => {
  it("renders program form, note and list", () => {
    const html = programsSectionHtml({
      loading: false,
      orders: [{ id: "o1", name: "Контроль", scope: "Проверять счета", triggers: ["счёт"], approvalGates: ["отправка"], enabled: true, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" }],
    });
    assert.match(html, /Программы/);
    assert.match(html, /data-action="program-create"/);
    assert.match(html, /data-action="program-toggle" data-id="o1"/);
    assert.match(html, /data-action="program-delete" data-id="o1"/);
    assert.match(html, /approval gates/);
    const tasks = calendarScreenHtml({
      view: "tasks",
      selectedDate: "2026-01-01",
      today: "2026-01-01",
      days: [],
      tasks: [],
      reminders: [],
      programs: { orders: [], loading: false },
    });
    assert.match(tasks, /Программы/);
    assert.match(tasks, /data-action="calendar-view" data-view="tasks"/);
  });
});

describe("G5-16 device pairing UI", () => {
  it("renders pairing code, timer expiry and pending actions", () => {
    const future = new Date(Date.now() + 45_000).toISOString();
    const html = devicesScreenHtml({
      devices: [],
      pairCode: "123456",
      pairExpiresAt: future,
      pending: [{ id: "p1", expiresAt: future, createdAt: new Date().toISOString() }],
    });
    assert.match(html, /data-action="device-pair-start"/);
    assert.match(html, /123456/);
    assert.match(html, /data-action="device-pair-confirm" data-decision="approve" data-id="p1"/);
    assert.match(html, /data-action="device-pair-confirm" data-decision="deny" data-id="p1"/);
  });

  it("disables expired pending buttons", () => {
    const past = new Date(Date.now() - 1000).toISOString();
    const html = devicesScreenHtml({ devices: [], pairCode: null, pending: [{ id: "p1", expiresAt: past, createdAt: past }] });
    assert.match(html, /data-decision="approve" data-id="p1" disabled/);
    assert.match(html, /истёк/);
  });
});

describe("G5-29 sources filter UI", () => {
  it("renders sources panel with active chips and reset", () => {
    const html = searchScreenHtml({
      query: "кофе tag:важное source:telegram",
      results: {
        query: "кофе",
        total: 1,
        groups: { conversations: [], messages: [], tasks: [], memory: [], widgets: [] },
        items: [{ id: "k1", title: "Документ", source: "telegram", tags: ["важное"], folder: "work" }],
      },
    });
    assert.match(html, /data-panel="sources"/);
    assert.match(html, /Источники/);
    assert.match(html, /data-action="search-filter-remove" data-token="tag:важное"/);
    assert.match(html, /data-action="search-filter-reset"/);
    assert.match(html, /data-action="search-add-filter" data-token="folder:work"/);
  });
});
