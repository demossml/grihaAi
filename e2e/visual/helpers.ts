import { expect, type Page } from "@playwright/test";

export interface VisualCase {
  readonly name: string;
  readonly url: string;
  readonly viewport: { width: 360 | 768 | 1280; height: number };
  readonly theme: "light" | "dark";
  readonly settleMs?: number;
  readonly mask?: readonly string[];
}

export async function captureVisual(page: Page, testCase: VisualCase): Promise<void> {
  await page.setViewportSize(testCase.viewport);
  await page.goto(testCase.url);
  await page.evaluate((theme) => {
    document.body.classList.toggle("dark", theme === "dark");
    document.documentElement.dataset.theme = theme;
  }, testCase.theme);
  await page.waitForTimeout(testCase.settleMs ?? 400);
  const masks = (testCase.mask ?? []).map((selector) => page.locator(selector));
  await expect(page).toHaveScreenshot(`${testCase.name}-${testCase.theme}-${testCase.viewport.width}.png`, {
    animations: "disabled",
    maxDiffPixelRatio: 0.01,
    mask: masks,
  });
}
