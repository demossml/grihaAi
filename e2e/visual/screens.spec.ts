import { test } from "@playwright/test";
import { captureVisual, type VisualCase } from "./helpers.js";

// Visual-сетка создаёт/сравнивает эталоны. Запуск: VISUAL=1 npm run test:e2e -- visual
const enabled = process.env.VISUAL === "1";

const viewports = [360, 768, 1280] as const;
const themes = ["light", "dark"] as const;

test.describe("visual grid", () => {
  test.skip(!enabled, "Set VISUAL=1 to run screenshot comparisons");

  for (const theme of themes) {
    for (const width of viewports) {
      const testCase: VisualCase = {
        name: "login",
        url: "/app/",
        viewport: { width, height: width === 360 ? 780 : 900 },
        theme,
        mask: [],
      };
      test(`login ${theme} ${width}`, async ({ page }) => {
        await captureVisual(page, testCase);
      });
    }
  }
});
