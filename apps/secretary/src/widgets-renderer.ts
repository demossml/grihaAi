import * as echarts from "echarts/core";
import { BarChart, LineChart, PieChart } from "echarts/charts";
import { GridComponent, LegendComponent, TooltipComponent } from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";

echarts.use([LineChart, BarChart, PieChart, GridComponent, TooltipComponent, LegendComponent, CanvasRenderer]);

type UiElement = {
  type: string;
  props?: Record<string, unknown>;
  children?: string[];
};
type UiSpec = {
  root?: string;
  elements?: Record<string, UiElement>;
};

const COLORS = ["#2563eb", "#16a34a", "#d97706", "#dc2626", "#7c3aed", "#0891b2", "#be185d"];

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function renderMetrics(props: Record<string, unknown>): HTMLElement {
  const wrap = el("div", "ui-metrics");
  const items = Array.isArray(props.items) ? props.items : [];
  for (const raw of items) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    const card = el("div", `ui-metric${typeof item.tone === "string" ? ` tone-${item.tone}` : ""}`);
    card.append(el("div", "ui-metric-label", asString(item.label)));
    card.append(el("div", "ui-metric-value", asString(item.value)));
    if (typeof item.hint === "string" && item.hint) card.append(el("div", "ui-metric-hint", item.hint));
    wrap.append(card);
  }
  return wrap;
}

function renderTable(props: Record<string, unknown>): HTMLElement {
  const wrap = el("div", "ui-table-wrap");
  if (typeof props.title === "string" && props.title) wrap.append(el("div", "ui-title", props.title));
  const columns = (Array.isArray(props.columns) ? props.columns : []).filter(
    (column): column is { key: string; label: string; type?: string } =>
      Boolean(column) && typeof column === "object" && typeof (column as { key?: unknown }).key === "string",
  );
  const rows = (Array.isArray(props.rows) ? props.rows : []).filter(
    (row): row is Record<string, unknown> => Boolean(row) && typeof row === "object" && !Array.isArray(row),
  );
  const pageSize = Math.max(3, Math.min(100, Math.floor(asNumber(props.pageSize, 10))));
  const filterBy = Array.isArray(props.filterBy) ? props.filterBy.filter((v): v is string => typeof v === "string") : [];
  let sortKey = "";
  let sortDir: 1 | -1 = 1;
  let page = 0;
  let query = "";

  const toolbar = el("div", "ui-table-toolbar");
  const search = el("input", "ui-table-search");
  search.placeholder = "Фильтр...";
  search.setAttribute("aria-label", "Фильтр таблицы");
  toolbar.append(search);
  wrap.append(toolbar);

  const body = el("div", "ui-table-body");
  wrap.append(body);

  const render = () => {
    const normalizedQuery = query.trim().toLowerCase();
    let filtered = rows;
    if (normalizedQuery) {
      const keys = filterBy.length ? filterBy : columns.map((column) => column.key);
      filtered = rows.filter((row) =>
        keys.some((key) => String(row[key] ?? "").toLowerCase().includes(normalizedQuery)),
      );
    }
    if (sortKey) {
      filtered = [...filtered].sort((a, b) => {
        const left = a[sortKey];
        const right = b[sortKey];
        const comparison = typeof left === "number" && typeof right === "number" ? left - right : String(left ?? "").localeCompare(String(right ?? ""));
        return comparison * sortDir;
      });
    }
    const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
    if (page >= totalPages) page = totalPages - 1;
    const pageRows = filtered.slice(page * pageSize, page * pageSize + pageSize);
    const table = el("table", "ui-table");
    const thead = el("thead");
    const headRow = el("tr");
    for (const column of columns) {
      const th = el("th", column.type ? `ui-col-${column.type}` : "", column.label);
      th.tabIndex = 0;
      th.setAttribute("role", "button");
      th.title = "Сортировать";
      th.addEventListener("click", () => {
        if (sortKey === column.key) sortDir = sortDir === 1 ? -1 : 1;
        else {
          sortKey = column.key;
          sortDir = 1;
        }
        render();
      });
      th.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          th.click();
        }
      });
      headRow.append(th);
    }
    thead.append(headRow);
    table.append(thead);
    const tbody = el("tbody");
    for (const row of pageRows) {
      const tr = el("tr");
      for (const column of columns) tr.append(el("td", column.type ? `ui-col-${column.type}` : "", String(row[column.key] ?? "")));
      tbody.append(tr);
    }
    table.append(tbody);
    body.replaceChildren(table);
    const footer = el("div", "ui-table-footer");
    footer.append(el("span", "tiny", `${filtered.length} строк`));
    const pager = el("div", "ui-table-pager");
    const prev = el("button", "btn small sec", "←");
    prev.disabled = page === 0;
    prev.addEventListener("click", () => {
      page -= 1;
      render();
    });
    const next = el("button", "btn small sec", "→");
    next.disabled = page >= totalPages - 1;
    next.addEventListener("click", () => {
      page += 1;
      render();
    });
    pager.append(prev, el("span", "tiny", `${page + 1} / ${totalPages}`), next);
    footer.append(pager);
    body.append(footer);
  };
  search.addEventListener("input", () => {
    query = search.value;
    page = 0;
    render();
  });
  render();
  return wrap;
}

function renderChart(type: "line" | "bar" | "pie", props: Record<string, unknown>): HTMLElement {
  const wrap = el("div", "ui-chart-wrap");
  if (typeof props.title === "string" && props.title) wrap.append(el("div", "ui-title", props.title));
  const canvas = el("div", "ui-chart");
  wrap.append(canvas);
  const chart = echarts.init(canvas);
  let option: Record<string, unknown>;
  if (type === "pie") {
    const items = (Array.isArray(props.items) ? props.items : []).filter(
      (item): item is { label: string; value: number } => Boolean(item) && typeof item === "object",
    );
    option = {
      color: COLORS,
      tooltip: { trigger: "item" },
      legend: { bottom: 0, textStyle: { fontSize: 11 } },
      series: [
        {
          type: "pie",
          radius: ["42%", "68%"],
          center: ["50%", "44%"],
          label: { fontSize: 11 },
          data: items.map((item) => ({ name: asString(item.label), value: asNumber(item.value) })),
        },
      ],
    };
  } else {
    const x = Array.isArray(props.x) ? props.x.map((value) => String(value)) : [];
    const series = (Array.isArray(props.series) ? props.series : []).filter(
      (item): item is { name: string; data: Array<number | null> } => Boolean(item) && typeof item === "object",
    );
    option = {
      color: COLORS,
      tooltip: { trigger: "axis" },
      legend: { bottom: 0, textStyle: { fontSize: 11 } },
      grid: { left: 8, right: 12, top: 12, bottom: 48, containLabel: true },
      xAxis: { type: "category", data: x, axisLabel: { fontSize: 10 } },
      yAxis: { type: "value", axisLabel: { fontSize: 10 } },
      series: series.map((item) => ({
        name: asString(item.name),
        type,
        smooth: type === "line",
        stack: type === "bar" && props.stacked === true ? "total" : undefined,
        data: Array.isArray(item.data) ? item.data.map((value) => (value === null ? null : asNumber(value))) : [],
      })),
    };
  }
  chart.setOption(option);
  if (typeof ResizeObserver !== "undefined") {
    const observer = new ResizeObserver(() => chart.resize());
    observer.observe(canvas);
  }
  return wrap;
}

function renderNode(spec: UiSpec, id: string, depth: number): HTMLElement {
  const element = spec.elements?.[id];
  if (!element || depth > 12) return el("div", "ui-missing", "Виджет недоступен");
  const props = element.props ?? {};
  let node: HTMLElement;
  switch (element.type) {
    case "Stack": {
      node = el("div", `ui-stack${typeof props.gap === "string" ? ` gap-${props.gap}` : ""}`);
      for (const child of element.children ?? []) node.append(renderNode(spec, child, depth + 1));
      return node;
    }
    case "Card": {
      node = el("div", "ui-card");
      if (typeof props.title === "string" && props.title) node.append(el("div", "ui-title", props.title));
      if (typeof props.description === "string" && props.description) node.append(el("div", "tiny", props.description));
      for (const child of element.children ?? []) node.append(renderNode(spec, child, depth + 1));
      return node;
    }
    case "Heading": {
      const level = props.level === 3 ? "h3" : "h2";
      return el(level, "ui-heading", asString(props.text));
    }
    case "Text":
      return el("p", "ui-text", asString(props.text));
    case "Callout": {
      node = el("div", `ui-callout${typeof props.tone === "string" ? ` tone-${props.tone}` : ""}`);
      if (typeof props.title === "string" && props.title) node.append(el("div", "ui-title", props.title));
      node.append(el("div", "ui-text", asString(props.text)));
      return node;
    }
    case "MetricGrid":
      node = renderMetrics(props);
      if (typeof props.title === "string" && props.title) {
        const wrap = el("div", "ui-section");
        wrap.append(el("div", "ui-title", props.title), node);
        return wrap;
      }
      return node;
    case "DataTable":
      return renderTable(props);
    case "LineChart":
      return renderChart("line", props);
    case "BarChart":
      return renderChart("bar", props);
    case "PieChart":
      return renderChart("pie", props);
    default:
      return el("div", "ui-missing", `Неизвестный компонент: ${element.type}`);
  }
}

function mountAll(): void {
  const mounts = document.querySelectorAll<HTMLElement>(".griha-ui-mount:not([data-mounted])");
  for (const mount of mounts) {
    mount.dataset.mounted = "1";
    const raw = mount.dataset.grihaUi;
    if (!raw) continue;
    try {
      const spec = JSON.parse(raw) as UiSpec;
      if (!spec.root || !spec.elements) continue;
      mount.replaceChildren(renderNode(spec, spec.root, 0));
      mount.classList.add("mounted");
    } catch {
      mount.textContent = "Ошибка отображения виджета";
    }
  }
}

declare global {
  interface Window {
    GrihaWidgets?: { mountAll: () => void };
  }
}

window.GrihaWidgets = { mountAll };
document.addEventListener("DOMContentLoaded", mountAll);
