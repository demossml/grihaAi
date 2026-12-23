import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { validateUiSpec } from "./index.js";

const validSpec = {
  root: "dashboard",
  elements: {
    dashboard: {
      type: "Stack",
      props: { gap: "md" },
      children: ["metrics", "chart"],
    },
    metrics: {
      type: "MetricGrid",
      props: {
        items: [{ label: "Выручка", value: "128 400 ₽" }],
      },
      children: [],
    },
    chart: {
      type: "LineChart",
      props: {
        title: "Выручка по часам",
        x: ["09:00", "10:00"],
        series: [{ name: "Выручка", data: [100, 200] }],
      },
      children: [],
    },
  },
};

describe("generative UI catalog", () => {
  it("accepts valid dashboard specs", () => {
    const result = validateUiSpec(validSpec);
    assert.equal(result.ok, true, result.errors.join("; "));
  });

  it("rejects unknown components and malformed charts", () => {
    const unknown = validateUiSpec({ root: "a", elements: { a: { type: "Script", props: {}, children: [] } } });
    assert.equal(unknown.ok, false);
    const badChart = validateUiSpec({
      root: "c",
      elements: { c: { type: "LineChart", props: { x: ["a"], series: [{ name: "x", data: ["bad"] }] }, children: [] } },
    });
    assert.equal(badChart.ok, false);
  });

  it("normalizes omitted children and direct props", () => {
    const result = validateUiSpec({
      root: "root",
      elements: {
        root: { type: "Stack", gap: "sm", children: "title" },
        title: { type: "Heading", text: "Отчёт", children: [] },
      },
    });
    assert.equal(result.ok, true, result.errors.join("; "));
  });

  it("rejects oversized specs", () => {
    const huge = { root: "t", elements: { t: { type: "Text", props: { text: "x".repeat(90_000) }, children: [] } } };
    assert.equal(validateUiSpec(huge).ok, false);
  });
});
