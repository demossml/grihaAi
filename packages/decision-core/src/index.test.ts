import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DECISION_ROUTER_VERSION,
  FORBIDDEN_MODEL_TOOLS,
  buildDecisionPlan,
  decisionRouterMode,
  enforceDecisionRouter,
  explainDecision,
  inheritFollowUpPlan,
  isForbiddenModelTool,
  toolManifestFor,
  type DecisionInput,
} from "./index.js";

function input(text: string, overrides: Partial<DecisionInput> = {}): DecisionInput {
  return {
    tenantId: "tenant-1",
    userId: "user-1",
    chatId: "chat-1",
    sessionId: "session-1",
    channel: "telegram",
    mode: "auto",
    text,
    ...overrides,
  };
}

describe("AgentDecisionCore", () => {
  it("keeps plain chat in chat mode without tools", () => {
    const plan = buildDecisionPlan(input("Привет, как дела?"));
    assert.equal(plan.intent.domain, "chat");
    assert.equal(plan.mode, "chat");
    assert.equal(plan.allowedTools.length, 0);
    assert.equal(plan.output.maxOutputTokens, 300);
    assert.equal(plan.routerVersion, DECISION_ROUTER_VERSION);
  });

  it("routes explicit memory writes to personal memory and memory_save", () => {
    const plan = buildDecisionPlan(input("Запомни, что я люблю кофе по утрам"));
    assert.equal(plan.intent.domain, "memory");
    assert.equal(plan.intent.action, "memory.write");
    assert.equal(plan.skill?.id, "core");
    assert.ok(plan.allowedTools.includes("memory_save"));
    assert.ok(plan.memoryPlan.read.some((item) => item.scope === "personal"));
    assert.equal(plan.memoryPlan.write[0]?.scope, "personal");
    assert.equal(plan.memoryPlan.write[0]?.kind, "preference");
  });

  it("routes group memory writes to chat scope", () => {
    const plan = buildDecisionPlan(input("Запомни, что решили по релизу", { isGroupChat: true, chatId: "-1001" }));
    assert.equal(plan.intent.domain, "memory");
    assert.equal(plan.memoryPlan.write[0]?.scope, "group");
    assert.ok(plan.memoryPlan.read.some((item) => item.scope === "group"));
  });

  it("routes receipt memorization with an image to expense recording", () => {
    const plan = buildDecisionPlan(input("Запомни вот этот чек", {
      attachments: [{ kind: "image", mime: "image/jpeg", name: "receipt.jpg" }],
    }));
    assert.equal(plan.intent.domain, "finance");
    assert.equal(plan.intent.action, "expense.record");
    assert.deepEqual(plan.allowedTools, ["expense_add"]);
  });

  it("routes expense recording and summaries to finance", () => {
    const record = buildDecisionPlan(input("Запиши расход 450 рублей на кофе"));
    assert.equal(record.intent.domain, "finance");
    assert.equal(record.intent.action, "expense.record");
    assert.equal(record.skill?.id, "expenses");
    assert.deepEqual(record.allowedTools, ["expense_add"]);
    assert.equal(record.mode, "agent");
    assert.equal(record.approval.required, false);
    assert.equal(record.memoryPlan.write[0]?.store, "finance");

    const summary = buildDecisionPlan(input("Сколько я потратил за месяц?"));
    assert.equal(summary.intent.domain, "finance");
    assert.equal(summary.intent.action, "expense.summary");
    assert.ok(summary.allowedTools.includes("finance_summary"));
    assert.ok(summary.allowedTools.includes("expense_list"));
  });

  it("adds coffee sales seller tool for seller rating requests", () => {
    const plan = buildDecisionPlan(
      input(
        "Так, мне надо построить рейтинг по продавцам параметры: это продажа десертов, продажа, общая продажа и продажа с картой.",
        {
          availableTools: [
            "expense_add",
            "expense_list",
            "finance_summary",
            "invoice_add",
            "invoice_list",
            "invoice_set_status",
            "coffee_sales_sellers",
            "http_request",
          ],
        },
      ),
    );
    assert.equal(plan.mode, "agent");
    assert.ok(plan.allowedTools.includes("coffee_sales_sellers"));
    assert.ok(plan.allowedTools.includes("http_request"));
    assert.equal(plan.allowedTools.includes("invoice_add"), false, "coffee sales intent must not leak invoice tools");
  });

  it("routes PWA tool-intent phrases to base/domain tools", () => {
    const available = [
      "http_request", "web_fetch", "web_search", "memory_save", "memory_search",
      "task_create", "task_list", "reminder_create", "reminder_list", "reminder_cancel",
      "cron_create", "cron_list", "coffee_timesheet_get", "coffee_timesheet_periods",
      "coffee_timesheet_status", "evolution_start_investigation", "evolution_list_errors",
      "evolution_logs_query", "evolution_logs_sql",
    ];
    const timesheet = buildDecisionPlan(input("Где мой табель кто завтра работает", { channel: "pwa", availableTools: available }));
    assert.equal(timesheet.mode, "agent");
    assert.ok(timesheet.allowedTools.includes("coffee_timesheet_get"));
    assert.ok(timesheet.allowedTools.includes("http_request"));

    const context = buildDecisionPlan(input("запиши себе в контекст Мы работаем только с Багратиона не спрашивай", { channel: "pwa", availableTools: available }));
    assert.equal(context.intent.domain, "memory");
    assert.ok(context.allowedTools.includes("memory_save"));

    const contour = buildDecisionPlan(input("отправь это в исследовательский контр", { channel: "pwa", availableTools: available }));
    assert.equal(contour.intent.domain, "evolution");
    assert.equal(contour.allowedTools[0], "evolution_start_investigation");
    assert.ok(contour.allowedTools.includes("evolution_start_investigation"));

    const memoryWrite = buildDecisionPlan(input("запиши в память, что я люблю кофе", { channel: "pwa", availableTools: available }));
    assert.equal(memoryWrite.intent.domain, "memory");
    assert.equal(memoryWrite.intent.action, "memory.write");
    assert.ok(memoryWrite.allowedTools.includes("memory_save"));

    const memoryRead = buildDecisionPlan(input("найди в памяти что я люблю", { channel: "pwa", availableTools: available }));
    assert.equal(memoryRead.intent.domain, "memory");
    assert.equal(memoryRead.intent.action, "memory.read");
    assert.ok(memoryRead.allowedTools.includes("memory_search"));

    const web = buildDecisionPlan(input("поищи в интернете новости", { channel: "pwa", availableTools: available }));
    assert.equal(web.intent.domain, "web");
    assert.equal(web.intent.action, "http.search");
    assert.ok(web.allowedTools.includes("web_search"));
    assert.ok(web.allowedTools.includes("web_fetch"));
  });

  it("routes Telegram CLI requests to tgcli tools", () => {
    const available = [
      "tgcli_status", "tgcli_auth_start", "tgcli_auth_code", "tgcli_auth_password",
      "tgcli_logout", "tgcli_chats", "tgcli_messages", "tgcli_search", "tgcli_send",
      "http_request", "web_fetch", "web_search",
      "knowledge_save", "knowledge_list", "knowledge_search", "knowledge_read", "knowledge_delete",
    ];
    const start = buildDecisionPlan(input("Подключи Telegram CLI", { channel: "pwa", availableTools: available }));
    assert.equal(start.intent.domain, "tgcli");
    assert.equal(start.intent.action, "tgcli.auth.start");
    assert.ok(start.allowedTools.includes("tgcli_auth_start"));
    assert.ok(start.allowedTools.includes("tgcli_status"));

    const service = buildDecisionPlan(input("Гриша я хочу подключить Telegram-сервис", { channel: "pwa", availableTools: available }));
    assert.equal(service.intent.domain, "tgcli");
    assert.equal(service.intent.action, "tgcli.auth.start");
    assert.ok(service.allowedTools.includes("tgcli_status"));

    const knowledge = buildDecisionPlan(input("сохрани этот файл как инструкцию по внешнему API", { channel: "pwa", availableTools: available }));
    assert.equal(knowledge.intent.domain, "knowledge");
    assert.equal(knowledge.intent.action, "knowledge.write");
    assert.ok(knowledge.allowedTools.includes("knowledge_save"));

    const chats = buildDecisionPlan(input("покажи мои чаты в телеграм", { channel: "pwa", availableTools: available }));
    assert.equal(chats.intent.domain, "tgcli");
    assert.equal(chats.intent.action, "tgcli.chats");
    assert.ok(chats.allowedTools.includes("tgcli_chats"));

    const send = buildDecisionPlan(input("отправь сообщение в телеграм другу", { channel: "pwa", availableTools: available }));
    assert.equal(send.intent.domain, "tgcli");
    assert.equal(send.intent.action, "tgcli.send");
    assert.equal(send.approval.required, true);
  });

  it("routes error-transfer requests to Evolution tools", () => {
    const transfer = buildDecisionPlan(input("Какие ошибки у тебя произошли передай их в исследовательский контур"));
    assert.equal(transfer.intent.domain, "evolution");
    assert.equal(transfer.mode, "agent");
    assert.ok(transfer.allowedTools.includes("evolution_start_investigation"));
    assert.ok(transfer.allowedTools.includes("evolution_list_errors"));

    const contour = buildDecisionPlan(input("подними исследовательский контур"));
    assert.equal(contour.intent.domain, "evolution");
    assert.ok(contour.allowedTools.includes("evolution_start_investigation"));

    const pastTense = buildDecisionPlan(input("Гриша ты ошибался что было не так"));
    assert.equal(pastTense.intent.domain, "evolution");
    assert.equal(pastTense.intent.action, "evolution.feedback");

    const status = buildDecisionPlan(input("что там с расследованием"));
    assert.equal(status.intent.domain, "evolution");
    assert.ok(status.allowedTools.includes("evolution_get_investigation"));

    const makeRequest = buildDecisionPlan(input("Ты сейчас можешь сделать запрос"));
    assert.equal(makeRequest.intent.domain, "web");
    assert.ok(makeRequest.allowedTools.includes("http_request"));
  });

  it("routes coffee sales queries and backend health checks to callable tools", () => {
    const sales = buildDecisionPlan(input("Вытащи продажи за сегодня по кофейне из API 6.7 Coffee"));
    assert.equal(sales.mode, "agent");
    assert.ok(sales.allowedTools.includes("coffee_sales_sellers"));
    assert.ok(sales.allowedTools.includes("http_request"));
    assert.equal(sales.skill?.id, "coffee-external-api");

    const localSales = buildDecisionPlan(input("Вытащи продажи за сегодня по кофейне"));
    assert.equal(localSales.intent.domain, "finance");
    assert.ok(localSales.allowedTools.includes("http_request"));

    const health = buildDecisionPlan(input("Сделай один простой запрос Скажи мне работает у нас доступ к нашему бэк"));
    assert.equal(health.intent.domain, "web");
    assert.deepEqual(health.allowedTools, ["http_request"]);
  });

  it("inherits the previous tool allowlist for conversational follow-ups", () => {
    const previous = buildDecisionPlan(input("Вытащи продажи за сегодня по кофейне"));
    const followUp = buildDecisionPlan(input("Багратиона"));
    assert.equal(followUp.intent.domain, "chat");
    assert.deepEqual(followUp.allowedTools, []);
    const effective = inheritFollowUpPlan(followUp, previous);
    assert.deepEqual(effective.allowedTools, previous.allowedTools);
    assert.equal(effective.mode, "agent");
    assert.ok(effective.trace.reasons.includes("inherited_followup_tools"));
  });

  it("never widens an admin plan through follow-up inheritance", () => {
    const previous = buildDecisionPlan(input("Вытащи продажи за сегодня по кофейне"));
    const admin = buildDecisionPlan(input("Установи политику approval для платежей"));
    const effective = inheritFollowUpPlan(admin, previous);
    assert.equal(effective.intent.domain, "admin");
    assert.deepEqual(effective.allowedTools, []);
  });

  it("marks invoice payment as approval-gated and exposes canonical invoice tools", () => {
    const plan = buildDecisionPlan(input("Оплати счёт invoice-1"));
    assert.equal(plan.intent.domain, "finance");
    assert.equal(plan.intent.action, "invoice.pay");
    assert.equal(plan.approval.required, true);
    assert.ok(plan.allowedTools.includes("invoice_set_status"));
    assert.ok(plan.allowedTools.includes("invoice_list"));
    assert.ok(!plan.allowedTools.includes("approval_grant"));
  });

  it("resolves canonical tools to platform aliases", () => {
    const plan = buildDecisionPlan(input("Запиши расход 100 рублей", { channel: "telegram", availableTools: ["secretary_record_expense", "expenses_sum"] }));
    assert.deepEqual(plan.allowedTools, ["secretary_record_expense"]);
    assert.equal(toolManifestFor("secretary_record_expense")?.name, "expense_add");
  });

  it("never exposes approval or policy mutation tools to the model", () => {
    for (const name of FORBIDDEN_MODEL_TOOLS) assert.equal(isForbiddenModelTool(name), true);
    const plan = buildDecisionPlan(input("Установи политику approval для платежей"));
    assert.equal(plan.intent.domain, "admin");
    assert.equal(plan.intent.action, "policy.set");
    assert.equal(plan.approval.required, true);
    assert.deepEqual(plan.allowedTools, []);
  });

  it("selects reminder, calendar, group and web tools by intent", () => {
    assert.ok(buildDecisionPlan(input("Напомни завтра позвонить маме")).allowedTools.includes("reminder_create"));
    assert.ok(buildDecisionPlan(input("Напоминай каждое утро в 9 делать зарядку")).allowedTools.includes("cron_create"));
    assert.ok(buildDecisionPlan(input("Покажи события календаря")).allowedTools.includes("calendar_list"));
    const group = buildDecisionPlan(input("Что решили в чате?", { isGroupChat: true, chatId: "-1001" }));
    assert.equal(group.intent.domain, "group");
    // W4-12 (TLS-03): group_catchup is not in TOOL_CATALOG, so no ghost tool is promised.
    assert.equal(group.allowedTools.includes("group_catchup"), false);
    const web = buildDecisionPlan(input("Собери сводку по кофейне"));
    assert.equal(web.intent.domain, "web");
    assert.deepEqual(web.allowedTools, ["http_request"]);
  });

  it("removes web tools when the http-client skill is disabled", () => {
    const plan = buildDecisionPlan(input("Собери сводку по кофейне", { disabledSkills: ["http-client", "coffee-external-api"] }));
    assert.equal(plan.skill, null);
    assert.deepEqual(plan.allowedTools, []);
  });

  it("supports off/shadow/enforce rollout modes", () => {
    assert.equal(decisionRouterMode({}), "enforce");
    assert.equal(decisionRouterMode({ GRIHA_DECISION_ROUTER: "shadow" }), "shadow");
    assert.equal(decisionRouterMode({ GRIHA_DECISION_ROUTER: "off" }), "off");
    assert.equal(enforceDecisionRouter({ GRIHA_DECISION_ROUTER: "shadow" }), false);
    assert.equal(enforceDecisionRouter({ GRIHA_DECISION_ROUTER: "enforce" }), true);
  });

  it("respects skill allow-list and produces an explainable plan", () => {
    const plan = buildDecisionPlan(input("Запомни это", { skillAllowList: ["expenses"] }));
    assert.equal(plan.skill, null);
    assert.match(explainDecision(plan), /domain=memory action=memory\.write/);
    assert.match(explainDecision(plan), /memoryRead=session/);
  });

  it("routes Evolution owner commands and feedback to evolution tools", () => {
    const investigate = buildDecisionPlan(
      input("Гриша, подними контур исследования", {
        availableTools: ["evolution_start_investigation", "evolution_get_investigation", "evolution_logs_query"],
      }),
    );
    assert.equal(investigate.intent.domain, "evolution");
    assert.ok(investigate.allowedTools.includes("evolution_start_investigation"));

    const feedback = buildDecisionPlan(
      input("Гриша, ты ошибся, ответ неправильный", {
        availableTools: ["evolution_start_investigation", "evolution_get_investigation"],
      }),
    );
    assert.equal(feedback.intent.domain, "evolution");
    assert.equal(feedback.intent.action, "evolution.feedback");
    assert.ok(feedback.allowedTools.includes("evolution_start_investigation"));
  });
});
