import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { normalizeUserId } from "../../src/types/users.js";
import { getCleaningNotifier, setCleaningNotifier } from "../../src/services/cleaning/notify.js";
import { buildContextTrace } from "../../src/runtime/observability/context-trace.js";
import { resolveReportDataScope } from "../../src/services/documents/reportDataScope.js";
import { deleteOwnerNote } from "../../src/services/learning/notes-access.js";
import {
  applyGenerationBudgetToModelConfig,
  budgetToRuntimeParams,
} from "../../src/runtime/generation/apply-to-config.js";
import { buildExpenseReport } from "../../src/services/documents/expenseReport.js";
import {
  buildButtonsRow,
  buildCleaningChecklist,
  buildDecisionCard,
  buildExpenseTable,
  escapeRichHtml,
  renderRichHtml,
  renderRichToText,
  toRichPayload,
  type TelegramRichButton,
  type TelegramRichMessage,
} from "../../src/services/telegram/TelegramRichRenderer.js";
import type { GenerationBudget } from "../../src/runtime/generation/types.js";
import type { TelegramMemoryItem } from "@griha/shared-types";

describe("small decision helpers", () => {
  it("normalizes user ids, notifier bridge and context trace", () => {
    assert.equal(normalizeUserId(" 123 "), "123");
    assert.equal(normalizeUserId(42), "42");
    assert.equal(getCleaningNotifier(), null);
    const fn = async () => true;
    setCleaningNotifier(fn);
    assert.equal(getCleaningNotifier(), fn);
    setCleaningNotifier(null);
    assert.equal(getCleaningNotifier(), null);
    assert.deepEqual(buildContextTrace([{ sourceType: "message", sourceId: "m1", selected: true }]), {
      sources: [{ sourceType: "message", sourceId: "m1", selected: true }],
      estimatedTokens: undefined,
      truncated: undefined,
      truncationReason: undefined,
    });
    assert.deepEqual(
      buildContextTrace([], { estimatedTokens: 10, truncated: true, truncationReason: "limit" }),
      { sources: [], estimatedTokens: 10, truncated: true, truncationReason: "limit" },
    );
  });

  it("resolves report data scope for groups and private chats", () => {
    const missingGroup = resolveReportDataScope({ ctxChatType: "group" });
    assert.equal(missingGroup.ok, false);
    if (!missingGroup.ok) assert.equal(missingGroup.code, "MISSING_CHAT_ID");
    assert.deepEqual(
      resolveReportDataScope({ ctxChatType: "supergroup", ctxChatId: "-1", ctxThreadId: "t", argsThreadId: "t2" }),
      { ok: true, chatId: "-1", threadId: "t2", source: "ctx_group" },
    );
    assert.deepEqual(
      resolveReportDataScope({ ctxChatType: "channel", ctxChatId: "-1", ctxThreadId: "t" }),
      { ok: true, chatId: "-1", threadId: "t", source: "ctx_group" },
    );
    assert.deepEqual(
      resolveReportDataScope({ ctxChatType: "group", ctxChatId: "-1", argsChatId: "-2" }),
      { ok: false, code: "CHAT_MISMATCH", message: "В группе нельзя запрашивать данные другой группы." },
    );
    const missingPrivate = resolveReportDataScope({ ctxChatType: "private" });
    assert.equal(missingPrivate.ok, false);
    if (!missingPrivate.ok) assert.equal(missingPrivate.code, "MISSING_CHAT_ID");
    const missingUnknown = resolveReportDataScope({});
    assert.equal(missingUnknown.ok, false);
    if (!missingUnknown.ok) assert.equal(missingUnknown.code, "MISSING_CHAT_ID");
    assert.deepEqual(
      resolveReportDataScope({ ctxChatType: "private", ctxChatId: "-1", argsChatId: "-2", argsThreadId: "t" }),
      { ok: true, chatId: "-2", threadId: "t", source: "args_private" },
    );
  });

  it("guards owner note deletion and generation params", async () => {
    const deps = {
      canManage: async () => true,
      listOwnerNotes: async () => [{
        id: "abcdef123456",
        userId: "u1",
        content: "note",
        category: "other" as const,
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
      }],
      deleteNote: async () => {},
    };
    assert.deepEqual(await deleteOwnerNote({}, deps), { ok: false, reason: "no-user", text: "Нет контекста пользователя." });
    assert.deepEqual(
      await deleteOwnerNote({ userId: "u1", noteId: "a" }, { ...deps, canManage: async () => false }),
      { ok: false, reason: "forbidden", text: "Удалять заметки может только владелец или админ." },
    );
    assert.deepEqual(await deleteOwnerNote({ userId: "u1", noteId: " " }, deps), {
      ok: false,
      reason: "invalid",
      text: "Нужен id заметки (см. list_client_notes).",
    });
    assert.deepEqual(await deleteOwnerNote({ userId: "u1", noteId: "zzz" }, deps), {
      ok: false,
      reason: "not-found",
      text: 'Заметка "zzz" не найдена.',
    });
    let deleted = "";
    assert.deepEqual(
      await deleteOwnerNote(
        { userId: "u1", noteId: "abc" },
        { ...deps, deleteNote: async (id: string) => { deleted = id; } },
      ),
      { ok: true, text: "Заметка abcdef12 удалена." },
    );
    assert.equal(deleted, "abcdef123456");

    const budget = {
      temperature: 0.2,
      initialMaxTokens: 100,
      policyVersion: "v1",
    } as GenerationBudget;
    assert.deepEqual(budgetToRuntimeParams(budget), { temperature: 0.2, maxTokens: 100, policyVersion: "v1" });
    assert.equal(budgetToRuntimeParams(budget, { maxTokens: 50 }).maxTokens, 50);
    const config = { provider: "mock", model: "m", apiKey: "secret" };
    const next = applyGenerationBudgetToModelConfig(config, budget);
    assert.deepEqual(next, config);
    assert.notEqual(next, config);
  });
});

describe("expense report builder", () => {
  it("builds all sections, item pricing, unresolved docs and formatting", () => {
    const text = buildExpenseReport(
      [
        {
          docDate: "2026-01-01",
          supplier: "Магазин",
          currency: "RUB",
          items: [{ name: "Гвозди", qty: 2, sum: 100 }, { name: "Шуруп", sum: 50.5 }],
          needsReview: false,
        },
        { docDate: "2026-01-02", supplier: "Доставка", currency: "RUB", total: 300, needsReview: false },
        { docDate: "2026-01-03", supplier: "Грузчик", currency: "RUB", items: [{ name: "Работа", sum: 200 }], needsReview: false },
        { docDate: "2026-01-04", supplier: "Кофемашина", currency: "RUB", total: 1000, items: [{ name: "Аппарат", qty: 1, sum: 1000 }], needsReview: false },
        { docDate: "2026-01-05", supplier: "Без суммы", currency: "RUB", needsReview: true },
        { docDate: "2026-01-06", supplier: "Неполные", currency: "RUB", items: [{ name: "x" }], needsReview: true },
      ],
      { groupTitle: "ремонт", periodLabel: "январь" },
    );
    assert.match(text, /Отчёт по расходам — ремонт/);
    assert.match(text, /Период: январь/);
    assert.match(text, /ЗАКУПКА МАТЕРИАЛА/);
    assert.match(text, /Магазин — 150,50 RUB/);
    assert.match(text, /• Гвозди 2× — 100,00/);
    assert.match(text, /Итого — закупка материала 150,50 RUB/);
    assert.match(text, /УСЛУГИ/);
    assert.match(text, /Доставка — 300,00 RUB/);
    assert.match(text, /Грузчик — 200,00 RUB/);
    assert.match(text, /Итого — услуги 500,00 RUB/);
    assert.match(text, /ЗАКУПКА ОБОРУДОВАНИЯ/);
    assert.match(text, /Итого — закупка оборудования 1 000,00 RUB/);
    assert.match(text, /ИТОГО ЗА ПЕРИОД 1 650,50 RUB/);
    assert.match(text, /Нужна проверка/);
    assert.match(text, /- Без суммы \(2026-01-05\)/);

    const empty = buildExpenseReport([], {});
    assert.match(empty, /группа "ремонт"/);
    assert.match(empty, /весь период/);
    assert.match(empty, /ИТОГО ЗА ПЕРИОД 0,00 RUB/);
    const unknownService = buildExpenseReport([
      { docDate: "2026-01-01", supplier: "Услуги", currency: "", total: 10, needsReview: false },
      { docDate: "2026-01-01", supplier: undefined, currency: "USD", total: 5, needsReview: false },
    ]);
    assert.match(unknownService, /Услуги/);
    assert.match(unknownService, /\? — 5,00 USD/);
  });
});

describe("TelegramRichRenderer", () => {
  it("escapes HTML and renders every rich block type", () => {
    assert.equal(escapeRichHtml(`<&>"`), "&lt;&amp;&gt;&quot;");
    const buttons: TelegramRichButton[][] = [
      [
        { type: "url", text: "URL", url: "https://x?a=1&b=2", style: "primary" },
        { type: "callback_data", text: "CB", data: "d<1", style: "success" },
        { type: "web_app", text: "Web", url: "https://w" },
      ],
      [
        { type: "copy_text", text: "Copy", copyText: "c" },
        { type: "switch_inline_query", text: "Inline", query: "q" },
        { type: "switch_inline_query_current_chat", text: "Chat" },
        { type: "disabled", text: "Off", style: "danger" },
      ],
    ];
    const rich: TelegramRichMessage = {
      title: "Title <x>",
      blocks: [
        { type: "heading", level: 2, text: "Head" },
        { type: "paragraph", text: "Para" },
        { type: "table", headers: ["A", "B"], rows: [["1", "2"]] },
        { type: "table", rows: [["only"]] },
        { type: "checklist", items: [{ text: "done", done: true }, { text: "todo" }] },
        { type: "list", items: ["a", "b"] },
        { type: "list", ordered: true, items: ["1", "2"] },
        { type: "details", summary: "More", open: true, blocks: [{ type: "paragraph", text: "inside" }] },
        { type: "quote", text: "Quote", cite: "Me", expandable: true },
        { type: "divider" },
        { type: "buttons", rows: buttons },
        { type: "media", kind: "photo", url: "https://img", caption: "Cap" },
        { type: "media", kind: "video", url: "https://vid" },
        { type: "media", kind: "audio", url: "https://aud" },
        { type: "media", kind: "document", url: "https://doc" },
        { type: "footer", text: "Foot" },
        { type: "card", title: "Card", fields: [{ label: "L", value: "V" }] },
      ],
    };
    const html = renderRichHtml(rich);
    assert.match(html, /<h2>Title &lt;x&gt;<\/h2>/);
    assert.match(html, /<h2>Head<\/h2>/);
    assert.match(html, /<p>Para<\/p>/);
    assert.match(html, /<table><tr><th>A<\/th>/);
    assert.match(html, /<table><tr><td>only<\/td><\/tr><\/table>/);
    assert.match(html, /type="checkbox" checked/);
    assert.match(html, /<ol>/);
    assert.match(html, /<details open>/);
    assert.match(html, /<blockquote expandable>/);
    assert.match(html, /<hr\/>/);
    assert.match(html, /<tg-button-row>/);
    assert.match(html, /<img src="https:\/\/img"\/>/);
    assert.match(html, /<tg-document src="https:\/\/doc"><\/tg-document>/);
    assert.match(html, /<footer>Foot<\/footer>/);
    assert.match(html, /<h3>Card<\/h3>/);
    assert.equal(renderRichHtml({ blocks: [] }), "<p></p>");
    assert.equal(toRichPayload(rich).html, html);

    const text = renderRichToText(rich);
    assert.match(text, /<b>Title &lt;x&gt;<\/b>/);
    assert.match(text, /A \| B/);
    assert.match(text, /✅ done/);
    assert.match(text, /1\. 1/);
    assert.match(text, /\[photo\] Cap/);
    assert.match(text, /\[url\]|\[URL\]/);
    assert.match(text, /L: V/);
    assert.match(text, /<blockquote>Quote<\/blockquote>/);
    assert.match(text, /───/);
    assert.equal(renderRichToText({ blocks: [] }), "");
  });

  it("builds reusable rich messages and caps nested details depth", () => {
    const expense = buildExpenseTable("Expenses", [
      { merchant: "A", amount: 1.5, currency: "USD", date: "2026-01-01" },
      { merchant: "B", amount: 2 },
    ]);
    assert.equal(expense.title, "Expenses");
    assert.equal(renderRichHtml(expense).includes("<td>B</td>"), true);
    const checklist = buildCleaningChecklist("Clean", [{ text: "one", done: true }]);
    assert.equal(checklist.blocks[0]?.type, "checklist");
    const item: TelegramMemoryItem = {
      id: "m1",
      chatId: "-1",
      kind: "decision",
      text: "Do it",
      status: "confirmed",
      owner: "Owner",
      dueAt: "2026-01-01",
      confidence: 1,
      sourceMessageIds: ["m1", "m2"],
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
    };
    const card = buildDecisionCard(item);
    assert.equal(card.blocks[0]?.type, "card");
    assert.equal(renderRichHtml(card).includes("Владелец"), true);
    const minimalCard = buildDecisionCard({ ...item, owner: undefined, dueAt: undefined, sourceMessageIds: [] });
    assert.equal(renderRichHtml(minimalCard).includes("Источник"), false);
    assert.equal(buildButtonsRow([], "Buttons").title, "Buttons");
    assert.equal(buildButtonsRow([]).title, undefined);

    // 17 nested details levels; rendering stops beyond depth 16.
    let nested: TelegramRichMessage = { blocks: [{ type: "paragraph", text: "deep" }] };
    for (let i = 0; i < 17; i += 1) {
      nested = { blocks: [{ type: "details", summary: `d${i}`, blocks: nested.blocks }] };
    }
    const html = renderRichHtml(nested);
    assert.equal((html.match(/<details/g) ?? []).length, 16);
  });
});
