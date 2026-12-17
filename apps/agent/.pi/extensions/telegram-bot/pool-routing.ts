import {
  isGenerationPolicyEnabled,
  resolveGenerationBudget,
  type GenerationBudget,
} from "../../../src/runtime/generation/index.js";
import {
  isFlashRouterEnabled,
  routeMessage,
  type RoutingContext,
  type RoutingDecision,
} from "../../../src/runtime/routing/index.js";
import {
  detectFormatIntent,
  type FormatIntent,
} from "../../../src/runtime/routing/format-intent.js";
import {
  createCallFlash,
  type CallFlashFn,
  type FlashCallDeps,
} from "./pool-call-flash.js";

/**
 * Phase 2.1: сбор RoutingContext для pool. Только короткие поля, без истории.
 * userText обрезается до 1500 символов (classifier не должен видеть весь ход).
 */
export interface PoolRoutingInput {
  text: string;
  hasImage?: boolean;
  hasVoice?: boolean;
  chatType?: string;
}

export function buildRoutingContext(input: PoolRoutingInput): RoutingContext {
  const ct = input.chatType;
  const chatType =
    ct === "private" || ct === "group" || ct === "supergroup" || ct === "channel"
      ? ct
      : "unknown";
  return {
    userText: (input.text ?? "").slice(0, 1500),
    hasImage: !!input.hasImage,
    hasVoice: !!input.hasVoice,
    hostHint: "unknown",
    chatType,
  };
}

export interface PoolRoutingResult {
  decision: RoutingDecision | null;
  budget: GenerationBudget | null;
}

/**
 * Phase 2.1/2.2: маршрутизация перед prompt. Fail-safe — никогда не роняет ход.
 *
 * - оба флага OFF → { null, null } (ноль накладных, старый путь 1:1);
 * - policy on → decision + budget (complexity/kind из decision);
 * - flash on → routeMessage (rule → flash_llm → fallback); callFlash создаётся
 *   из `flash`-конфига (apiKey) или передаётся явно через opts.callFlash;
 * - любой throw → { null, null } (legacy prompt продолжается).
 */
export async function preparePoolRouting(
  input: PoolRoutingInput,
  opts?: {
    env?: NodeJS.ProcessEnv;
    callFlash?: CallFlashFn;
    /** Flash-конфиг (apiKey/baseUrl/model) + инъекция fetch для тестов. */
    flash?: FlashCallDeps & { fetchFn?: typeof fetch };
  },
): Promise<PoolRoutingResult> {
  const env = opts?.env ?? process.env;
  const flashOn = isFlashRouterEnabled(env);
  const policyOn = isGenerationPolicyEnabled(env);

  if (!flashOn && !policyOn) {
    return { decision: null, budget: null };
  }

  try {
    const rctx = buildRoutingContext(input);
    let callFlash = opts?.callFlash;
    // Phase 2.2: при флаге on + apiKey строим реальный callFlash (иначе rule+fallback).
    if (flashOn && !callFlash && opts?.flash?.apiKey) {
      callFlash = createCallFlash({
        apiKey: opts.flash.apiKey,
        baseUrl: opts.flash.baseUrl,
        model: opts.flash.model,
        fetchFn: opts.flash.fetchFn,
      });
    }
    const decision = await routeMessage(rctx, { env, callFlash });
    const budget = policyOn
      ? resolveGenerationBudget({
          complexity: decision.complexity,
          kind: decision.kind,
        })
      : null;
    return { decision, budget };
  } catch {
    // fail-safe: routing never breaks the turn
    return { decision: null, budget: null };
  }
}

/**
 * Phase Flash contract: служебная строка для report_dispatch — агент должен
 * брать данные из tools/БД, а не выдумывать суммы/строки отчёта.
 */
export const REPORT_DISPATCH_GUIDANCE =
  "[ROUTE] report_dispatch: this is a data/report request. Call the report tools " +
  "(report_data_expenses / report_data_problems) to read real data from the DB. " +
  "Do NOT invent totals, line items or numbers — only report what the tools return. " +
  "If there is no data, say so plainly.\n" +
  "FORMAT: do NOT create or send any file (PDF/document) unless the user explicitly " +
  "asked for a PDF, document, file, табель or timesheet. If the user asks for a web page, dashboard, " +
  "interactive card or Mini App, use send_mini_app and do NOT send PDF. " +
  "For табель/timesheet use coffee_timesheet_pdf or generate_report reportType='timesheet-report' (PDF). " +
  "Use send_widget only when the user explicitly asks for an HTML widget. " +
  "Otherwise answer in the chat with text.\n" +
  "REPORT: call a data tool at most once, render at most once, then answer. " +
  "Do not retry the same report tool after success. " +
  "If a tool returns an error or timeout — explain briefly and stop, do not loop.";

export function applyRouteGuidance(
  message: string,
  decision: { kind: string } | null | undefined,
): string {
  if (!decision || decision.kind !== "report_dispatch") return message;
  if (message.includes("[ROUTE] report_dispatch")) return message;
  return `${REPORT_DISPATCH_GUIDANCE}\n\n${message}`;
}

/** Служебная строка контракта формата: что именно просил пользователь. */
export function buildFormatGuidance(intent: FormatIntent): string | null {
  if (intent.widgetRequested) {
    return (
      "[FORMAT] user_requested=telegram_web_app. If the user asks for an interactive widget built from " +
      "data (табель, расходы, таблица, согласования, отчёт), use mini_widget_create (template + data or " +
      "document) and then mini_widget_send to the current chat. Otherwise use send_mini_app (web_app button " +
      "in private, t.me link/URL button in group). Do NOT use send_widget unless the user explicitly asked " +
      "for an HTML widget. Do NOT create, attach or send a PDF or any file. If the required group data " +
      "is unavailable, ask for the group from /groups — do not offer PDF as a mandatory fallback."
    );
  }
  if (intent.chatOnly) {
    return (
      "[FORMAT] user_requested=chat_only. Answer in the chat with text only. " +
      "Do NOT create, attach or send any file (no PDF, no document, no image)."
    );
  }
  if (intent.explicitFormats.length === 0) return null;
  const formats = intent.explicitFormats.join(", ");
  const toolHint = intent.explicitFormats.includes("xlsx")
    ? " Use export_expenses_excel for expenses from the DB and export_excel for any other table; the tools write real Excel formulas."
    : "";
  return (
    `[FORMAT] user_requested=${formats}. This format is mandatory.` +
    toolHint +
    " Never substitute PDF or any other format. If no tool can produce it, " +
    "say plainly that you will create or connect the required tool and then do it — " +
    "do not silently switch formats."
  );
}

export function applyOutputFormatGuidance(message: string): string {
  if (message.includes("[FORMAT]")) return message;
  const intent = detectFormatIntent(message);
  if (/табел|timesheet/i.test(message) && !intent.widgetRequested && !intent.chatOnly) {
    const guidance =
      "[FORMAT] user_requested=timesheet_pdf. Для табеля по умолчанию верни PDF: " +
      "если табель 6.7 Coffee — вызови coffee_timesheet_pdf (он сам возьмёт реальные данные /timesheet и прикрепит красивый PDF); " +
      "если данные табеля пришли из другого источника — вызови generate_report с reportType='timesheet-report' и data (rows, employees, summary). " +
      "Не создавай Mini App виджет (mini_widget_create) и не отвечай просто текстом, если не просили «виджет/интерактивный/Mini App». " +
      "Никогда не выдумывай цифры.";
    return `${guidance}\n\n${message}`;
  }
  const guidance = buildFormatGuidance(intent);
  return guidance ? `${guidance}\n\n${message}` : message;
}
