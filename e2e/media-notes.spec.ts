import { expect, test, type Page } from "@playwright/test";

async function loginOwner(page: Page): Promise<void> {
  await page.goto("/app/");
  await page.locator('[data-action="dev-login"]').click();
  await expect(page.locator(".thread-mode")).toBeVisible();
}

async function ensureMockProvider(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const listRes = await fetch("/api/app/providers", { credentials: "include" });
    const list = (await listRes.json()) as { providers?: Array<{ id: string; kind: string; enabled?: boolean }> };
    const existing = list.providers?.find((provider) => provider.kind === "mock" && provider.enabled);
    if (existing) return;
    const createRes = await fetch("/api/app/providers", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "mock", label: "Mock E2E", models: { main: "mock" }, enabled: true }),
    });
    const created = (await createRes.json()) as { provider?: { id: string } };
    if (created.provider?.id) {
      await fetch(`/api/app/providers/${encodeURIComponent(created.provider.id)}/activate`, { method: "POST", credentials: "include" });
    }
  });
}

test("records and plays a voice message", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await loginOwner(page);
  await ensureMockProvider(page);
  // Voice note is recorded by holding the send button (hold-to-talk), not a separate button.
  const send = page.locator("#send-btn");
  await expect(send).toBeVisible();
  const box = await send.boundingBox();
  if (!box) throw new Error("send button has no bounding box");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await expect(page.locator(".note-stage.voice")).toBeVisible({ timeout: 8_000 });
  await expect(page.locator("#note-timer")).toHaveText(/0:0[1-9]/, { timeout: 8_000 });
  await page.mouse.up();
  await expect(page.locator(".voice-note").first()).toBeVisible({ timeout: 15_000 });
  await expect(page.locator(".voice-note .note-duration").first()).toHaveText(/^\d+:\d{2}$/);
  await page.locator(".voice-note [data-action=\"note-toggle\"]").first().click();
  await expect(page.locator(".voice-note [data-action=\"note-speed\"]").first()).toBeVisible();
  expect(pageErrors).toEqual([]);
});

test("records and renders a video circle", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.addInitScript(() => {
    const mediaDevices = navigator.mediaDevices;
    const original = mediaDevices.getUserMedia.bind(mediaDevices);
    mediaDevices.getUserMedia = async (constraints?: MediaStreamConstraints) => {
      if (!constraints || !constraints.video) return original(constraints);
      const canvas = document.createElement("canvas");
      canvas.width = 320;
      canvas.height = 320;
      const context2d = canvas.getContext("2d");
      let tick = 0;
      const draw = (): void => {
        if (!context2d) return;
        context2d.fillStyle = `hsl(${(tick += 17) % 360} 70% 50%)`;
        context2d.fillRect(0, 0, canvas.width, canvas.height);
      };
      draw();
      const timer = window.setInterval(draw, 40);
      const stream = canvas.captureStream(25);
      stream.getVideoTracks()[0]?.addEventListener("ended", () => clearInterval(timer));
      if (constraints.audio) {
        try {
          const audioStream = await original({ audio: constraints.audio });
          for (const track of audioStream.getAudioTracks()) stream.addTrack(track);
        } catch {
          /* video-only fallback */
        }
      }
      return stream;
    };
  });
  await loginOwner(page);
  await ensureMockProvider(page);
  await expect(page.locator('[data-action="record-video-note"]')).toBeVisible();

  await page.locator('[data-action="record-video-note"]').click();
  await expect(page.locator("#note-camera-preview")).toBeVisible({ timeout: 10_000 });
  await page.locator('[data-action="note-camera-start"]').click();
  await expect(page.locator("#note-timer")).toHaveText(/0:0[1-9]/, { timeout: 8_000 });
  await page.locator('[data-action="note-stop"]').click();
  await expect(page.locator(".video-note").first()).toBeVisible({ timeout: 20_000 });
  await expect(page.locator(".video-note .video-note-ring-progress").first()).toBeVisible();
  await page.locator(".video-note [data-action=\"note-mute\"]").first().click();
  expect(pageErrors).toEqual([]);
});
