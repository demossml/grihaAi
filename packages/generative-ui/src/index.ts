import { defineCatalog, defineSchema } from "@json-render/core";
import { z } from "zod";

const tone = z.enum(["default", "success", "warning", "danger"]);
const columnType = z.enum(["text", "number", "money", "date", "percent", "badge", "progress"]);
const cell = z.union([z.string(), z.number(), z.boolean(), z.null()]);

const schema = defineSchema((s) => ({
  spec: s.object({
    root: s.string(),
    elements: s.record(
      s.object({
        type: s.ref("catalog.components"),
        props: s.propsOf("catalog.components"),
        children: s.array(s.string()),
      }),
    ),
  }),
  catalog: s.object({
    components: s.map({
      props: s.zod(),
      slots: s.array(s.string()),
      description: s.string(),
    }),
    actions: s.map({
      params: s.zod(),
      description: s.string(),
    }),
  }),
}));

/** Trusted component catalog for in-chat generative UI. No arbitrary HTML/JS. */
export const grihaUiCatalog = defineCatalog(schema, {
  components: {
    Stack: {
      props: z.object({ gap: z.enum(["sm", "md", "lg"]).optional() }),
      slots: ["default"],
      description: "Vertical container for child elements.",
    },
    Card: {
      props: z.object({ title: z.string().optional(), description: z.string().optional() }),
      slots: ["default"],
      description: "Card container with optional title.",
    },
    Heading: {
      props: z.object({ text: z.string(), level: z.union([z.literal(2), z.literal(3)]).optional() }),
      description: "Section heading.",
    },
    Text: {
      props: z.object({ text: z.string() }),
      description: "Short text paragraph.",
    },
    Callout: {
      props: z.object({
        title: z.string().optional(),
        text: z.string(),
        tone: tone.optional(),
      }),
      description: "Highlighted note or warning.",
    },
    MetricGrid: {
      props: z.object({
        title: z.string().optional(),
        items: z.array(
          z.object({
            label: z.string(),
            value: z.string(),
            hint: z.string().optional(),
            tone: tone.optional(),
          }),
        ),
      }),
      description: "KPI cards with label/value/hint.",
    },
    DataTable: {
      props: z.object({
        title: z.string().optional(),
        columns: z.array(
          z.object({
            key: z.string(),
            label: z.string(),
            type: columnType.optional(),
          }),
        ),
        rows: z.array(z.record(z.string(), cell)),
        pageSize: z.number().int().min(3).max(100).optional(),
        filterBy: z.array(z.string()).optional(),
      }),
      description: "Interactive table: client-side sort, filter and pagination.",
    },
    LineChart: {
      props: z.object({
        title: z.string().optional(),
        x: z.array(z.string()),
        series: z.array(
          z.object({
            name: z.string(),
            data: z.array(z.number().nullable()),
          }),
        ),
      }),
      description: "Line chart with interactive tooltip and legend.",
    },
    BarChart: {
      props: z.object({
        title: z.string().optional(),
        x: z.array(z.string()),
        series: z.array(
          z.object({
            name: z.string(),
            data: z.array(z.number().nullable()),
          }),
        ),
        stacked: z.boolean().optional(),
      }),
      description: "Bar chart with interactive tooltip and legend.",
    },
    PieChart: {
      props: z.object({
        title: z.string().optional(),
        items: z.array(z.object({ label: z.string(), value: z.number() })),
      }),
      description: "Donut/pie chart for category shares.",
    },
  },
  actions: {
    refresh: {
      params: z.object({}),
      description: "Ask the assistant to refresh this widget.",
    },
  },
});

export const UI_COMPONENT_NAMES = Object.freeze([
  "Stack",
  "Card",
  "Heading",
  "Text",
  "Callout",
  "MetricGrid",
  "DataTable",
  "LineChart",
  "BarChart",
  "PieChart",
]);

export const UI_TOOL_DESCRIPTION = [
  "Показать в чате интерактивный виджет (график, таблицу, KPI-дашборд) вместо длинного текста.",
  "Используй, когда пользователь просит результаты/продажи/метрики/сравнение/таблицу/график/дашборд или когда данные удобнее показать визуально.",
  "Спека формата json-render: {root, elements: {id: {type, props, children?}}}; root указывает на верхний элемент; children - обязательный массив id дочерних элементов (для листьев []).",
  `Компоненты: ${UI_COMPONENT_NAMES.join(", ")}.`,
  "Props: Stack{gap}; Card{title?,description?}; Heading{text,level?}; Text{text}; Callout{text,title?,tone?}; MetricGrid{items:[{label,value,hint?,tone?}]}; DataTable{columns:[{key,label,type?}],rows:[{...}],pageSize?,filterBy?}; LineChart/BarChart{title?,x:[string],series:[{name,data:[number|null]}]}; PieChart{title?,items:[{label,value}]}.",
  "Не передавай HTML, JS или URL-скрипты. Данные должны быть уже получены из инструментов; не выдумывай цифры.",
  "После вызова render_ui дай короткий текстовый вывод (1-2 предложения) или оставь его пустым - виджет будет прикреплён к ответу.",
].join(" ");

export const UI_SYSTEM_RULE = [
  "Для данных, которым нужен график, таблица, KPI или дашборд (например «покажи результаты по сегодня», «сравни продажи», «выручка по часам»),",
  "вызывай инструмент render_ui со спекой из разрешённых компонентов и не дублируй все цифры длинным текстом;",
  "для простых ответов виджет не нужен. Никакого HTML/JS в виджете.",
].join(" ");

export interface UiValidationResult {
  ok: boolean;
  spec?: unknown;
  errors: string[];
}

function normalizeElement(element: unknown): unknown {
  if (!element || typeof element !== "object" || Array.isArray(element)) return element;
  const record = element as Record<string, unknown>;
  const { type, children, props, ...rest } = record;
  const normalizedChildren =
    children === undefined
      ? []
      : typeof children === "string"
        ? [children]
        : Array.isArray(children)
          ? children.filter((child): child is string => typeof child === "string")
          : [];
  const normalizedProps =
    props && typeof props === "object" && !Array.isArray(props)
      ? props
      : Object.keys(rest).length > 0
        ? rest
        : {};
  return { type, props: normalizedProps, children: normalizedChildren };
}

function normalizeUiSpec(input: unknown): unknown {
  if (!input || typeof input !== "object" || Array.isArray(input)) return input;
  const record = input as Record<string, unknown>;
  const elements = record.elements;
  if (!elements || typeof elements !== "object" || Array.isArray(elements)) return input;
  const normalizedElements = Object.fromEntries(
    Object.entries(elements as Record<string, unknown>).map(([id, element]) => [id, normalizeElement(element)]),
  );
  return { ...record, elements: normalizedElements };
}

export function validateUiSpec(input: unknown): UiValidationResult {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, errors: ["ui_spec_must_be_object"] };
  }
  const normalized = normalizeUiSpec(input);
  let size = 0;
  try {
    size = JSON.stringify(input).length;
  } catch {
    return { ok: false, errors: ["ui_spec_not_json"] };
  }
  if (size > 80_000) return { ok: false, errors: ["ui_spec_too_large"] };
  const result = grihaUiCatalog.validate(normalized);
  if (!result.success) {
    return {
      ok: false,
      errors: (result.error?.issues ?? []).slice(0, 20).map((issue) => `${issue.path.join(".") || "spec"}: ${issue.message}`),
    };
  }
  const raw = normalized as { root?: unknown; elements?: Record<string, { type?: unknown; props?: unknown; children?: unknown }> };
  if (typeof raw.root !== "string" || !raw.elements || typeof raw.elements !== "object") {
    return { ok: false, errors: ["ui_spec_root_or_elements_invalid"] };
  }
  const entries = Object.entries(raw.elements);
  if (entries.length === 0 || entries.length > 80) return { ok: false, errors: ["ui_spec_elements_count_invalid"] };
  if (!raw.elements[raw.root]) return { ok: false, errors: ["ui_spec_root_not_found"] };
  const componentSchemas = (grihaUiCatalog.data as { components?: Record<string, { props?: z.ZodType }> }).components ?? {};
  const errors: string[] = [];
  for (const [id, element] of entries) {
    if (!element || typeof element !== "object") {
      errors.push(`${id}: element_must_be_object`);
      continue;
    }
    const type = typeof element.type === "string" ? element.type : "";
    const propsSchema = componentSchemas[type]?.props;
    if (!propsSchema) {
      errors.push(`${id}: unknown_component:${type}`);
      continue;
    }
    const propsResult = propsSchema.safeParse(element.props);
    if (!propsResult.success) {
      for (const issue of propsResult.error.issues.slice(0, 5)) {
        errors.push(`${id}.props.${issue.path.join(".") || "value"}: ${issue.message}`);
      }
    }
    if (!Array.isArray(element.children) || element.children.some((child) => typeof child !== "string")) {
      errors.push(`${id}.children: must be array of element ids`);
      continue;
    }
    for (const child of element.children) {
      if (!raw.elements[child]) errors.push(`${id}.children: unknown element ${child}`);
    }
  }
  if (errors.length > 0) return { ok: false, errors: errors.slice(0, 30) };
  return { ok: true, spec: result.data, errors: [] };
}

export function uiCatalogPrompt(): string {
  return grihaUiCatalog.prompt({ mode: "inline" });
}
