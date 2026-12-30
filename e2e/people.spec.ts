import { expect, test, type Page } from "@playwright/test";

async function loginOwner(page: Page): Promise<void> {
  await page.goto("/app/");
  await page.locator('[data-action="dev-login"]').click();
  await expect(page.locator(".thread-mode")).toBeVisible();
}

async function openPeopleTab(page: Page): Promise<void> {
  await expect(page.locator(".thread-mode, .rooms-page, .bottomnav").first()).toBeVisible();
  const back = page.locator('.thread-appbar [data-action="chat-back"]');
  if (await back.count()) await back.click();
  await expect(page.locator(".thread-mode")).toHaveCount(0);
  if (!(await page.locator(".rooms-page").count())) {
    const roomsNav = page.locator('.bottomnav [data-action="nav"][data-screen="rooms"]');
    await expect(roomsNav).toBeVisible();
    await roomsNav.click();
  }
  await expect(page.locator(".rooms-page")).toBeVisible();
  await page.locator('[data-action="switch-rooms-tab"][data-tab="people"]').click();
  await expect(page.locator(".people-page")).toBeVisible();
}

test("owner invites a person into a space room, manages their rooms/role, removes and re-adds them", async ({ page, browser }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));

  await loginOwner(page);
  const roomId = await page.evaluate(async () => {
    const spacesRes = await fetch("/api/app/spaces", { credentials: "include" });
    const spacesBody = (await spacesRes.json()) as { spaces: Array<{ id: string }> };
    const spaceId = spacesBody.spaces[0]?.id;
    if (!spaceId) return "";
    const res = await fetch(`/api/app/spaces/${encodeURIComponent(spaceId)}/rooms`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Комната людей E2E", visibility: "members", postingMode: "all_members", aiMode: "mention_only" }),
    });
    const body = (await res.json()) as { room?: { id: string } };
    return body.room?.id ?? "";
  });
  expect(roomId).not.toBe("");

  await openPeopleTab(page);
  await expect(page.locator('[data-action="people-invite-open"]')).toBeVisible();
  await expect(page.locator('[data-action="people-add-open"]')).toBeVisible();
  await expect(page.locator('[data-action="person-open"]').first()).toBeVisible();

  await page.locator('[data-action="people-invite-open"]').click();
  const inviteModal = page.locator('[data-modal="people-invite"]');
  await expect(inviteModal).toBeVisible();
  await inviteModal.locator(`input[name="people-invite-room"][value="${roomId}"]`).check();
  await inviteModal.locator('[data-action="people-invite-create"]').click();

  const resultModal = page.locator('[data-modal="people-invite-result"]');
  await expect(resultModal).toBeVisible();
  const code = (await resultModal.locator(".invite-code").innerText()).trim();
  const inviteLink = (await resultModal.locator(".invite-link").innerText()).trim();
  expect(code).toMatch(/^[A-Z2-9]{8}$/);
  expect(inviteLink).toContain(`#invite=${encodeURIComponent(code)}`);
  await resultModal.getByRole("button", { name: "Готово" }).click();
  await expect(resultModal).toHaveCount(0);
  await expect(page.locator(".people-pending")).toContainText("Ожидают входа");
  await expect(page.locator(".people-pending")).toContainText("Комната людей E2E");

  const memberContext = await browser.newContext();
  const memberPage = await memberContext.newPage();
  const memberErrors: string[] = [];
  memberPage.on("pageerror", (error) => memberErrors.push(error.message));
  await memberPage.goto(inviteLink);
  await memberPage.locator("#invite-name").fill("Анна E2E");
  await memberPage.locator('[data-action="claim-invite"]').click();
  await expect(memberPage.locator(".rooms-page")).toBeVisible();
  await memberPage.locator(".room-card", { hasText: "Комната людей E2E" }).click();
  await expect(memberPage.locator(".thread-mode")).toBeVisible();
  await memberPage.locator("#composer-input").fill("Привет из People E2E");
  await memberPage.locator("#send-btn").click();
  await expect(memberPage.locator(".msg.user", { hasText: "Привет из People E2E" })).toBeVisible({ timeout: 5_000 });
  await memberContext.close();

  await page.reload();
  await openPeopleTab(page);
  const annaCard = page.locator('[data-action="person-open"]', { hasText: "Анна E2E" });
  await expect(annaCard).toBeVisible();
  await expect(annaCard).toContainText("комнат");
  await annaCard.click();

  const sheet = page.locator('[data-modal="person"]');
  await expect(sheet).toBeVisible();

  await page.locator("#person-role").selectOption("viewer");
  await page.locator('[data-action="person-role-save"]').click();
  await expect(page.locator(".toast")).toContainText("Роль обновлена");
  await expect(page.locator("#person-role")).toHaveValue("viewer");

  const roomToggle = () => page.locator(`[data-modal="person"] input[data-change="person-room-toggle"][data-room-id="${roomId}"]`);
  const currentMemberRooms = async (): Promise<boolean> => {
    return page.evaluate(async (targetRoomId) => {
      const checkbox = document.querySelector<HTMLInputElement>('[data-modal="person"] input[data-change="person-room-toggle"]');
      const targetId = checkbox?.dataset.userId ?? "";
      const spacesRes = await fetch("/api/app/spaces", { credentials: "include" });
      const spacesBody = (await spacesRes.json()) as { spaces: Array<{ id: string }> };
      const spaceId = spacesBody.spaces[0]?.id;
      const res = await fetch(`/api/app/spaces/${encodeURIComponent(spaceId!)}/people`, { credentials: "include" });
      const body = (await res.json()) as { members: Array<{ userId: string; rooms: Array<{ id: string }> }> };
      return body.members.find((person) => person.userId === targetId)?.rooms.some((room) => room.id === targetRoomId) ?? false;
    }, roomId);
  };
  await expect(roomToggle()).toBeChecked();
  await roomToggle().uncheck();
  await expect.poll(currentMemberRooms).toBe(false);
  await expect(roomToggle()).not.toBeChecked();
  await roomToggle().check();
  await expect.poll(currentMemberRooms).toBe(true);
  await expect(roomToggle()).toBeChecked();
  await page.locator('[data-action="people-close-modal"]').first().click();
  await expect(page.locator('[data-action="person-open"]', { hasText: "Анна E2E" })).toContainText("Наблюдатель");

  await page.locator('[data-action="person-open"]', { hasText: "Анна E2E" }).click();
  page.once("dialog", (dialog) => void dialog.accept());
  await page.locator('[data-action="person-remove"]').click();
  await expect(page.locator(".toast")).toContainText("Человек удалён из пространства");
  await expect(page.locator('[data-action="person-open"]', { hasText: "Анна E2E" })).toHaveCount(0);

  await page.locator('[data-action="people-add-open"]').click();
  const addModal = page.locator('[data-modal="people-add"]');
  await expect(addModal).toBeVisible();
  const candidateRow = addModal.locator("label.people-candidate-row", { hasText: "Анна E2E" });
  await expect(candidateRow).toBeVisible();
  await candidateRow.locator('input[name="people-candidate"]').check();
  await addModal.locator('[data-action="people-add-submit"]').click();
  await expect(addModal).toHaveCount(0);
  await expect(page.locator('[data-action="person-open"]', { hasText: "Анна E2E" })).toBeVisible();

  expect(pageErrors).toEqual([]);
  expect(memberErrors).toEqual([]);
});

test("admin sees People and can add existing users, but has no invite-code button", async ({ page, browser }) => {
  await loginOwner(page);
  const inviteResult = await page.evaluate(async () => {
    const res = await fetch("/api/app/invites", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ role: "admin", ttlHours: 1 }),
    });
    return (await res.json()) as { invite?: { code: string } };
  });
  expect(inviteResult.invite?.code).toMatch(/^[A-Z2-9]{8}$/);

  const adminContext = await browser.newContext();
  const adminPage = await adminContext.newPage();
  await adminPage.goto(`/app/#invite=${encodeURIComponent(inviteResult.invite!.code)}`);
  await adminPage.locator("#invite-name").fill("Админ E2E");
  await adminPage.locator('[data-action="claim-invite"]').click();
  await expect(adminPage.locator(".thread-mode")).toBeVisible();
  await openPeopleTab(adminPage);
  await expect(adminPage.locator('[data-action="people-add-open"]')).toBeVisible();
  await expect(adminPage.locator('[data-action="people-invite-open"]')).toHaveCount(0);
  await adminContext.close();
});

test("desktop sidebar People, invite QR/share and replace pending code", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await loginOwner(page);
  const sidebarPeople = page.locator('.app-sidebar [data-action="nav-people"]');
  await expect(sidebarPeople).toBeVisible();
  await sidebarPeople.click();
  await expect(page.locator(".people-page")).toBeVisible();
  await expect(page.locator(".app-sidebar [data-action='nav-people']")).toHaveClass(/active/);

  // Keep this test independent from pending invites left by other e2e specs (shared fixture DB).
  await page.evaluate(async () => {
    const res = await fetch("/api/app/invites", { credentials: "include" });
    const body = (await res.json()) as { invites?: Array<{ id: string; usedAt?: string; revokedAt?: string }> };
    for (const invite of body.invites ?? []) {
      if (!invite.usedAt && !invite.revokedAt) {
        await fetch(`/api/app/invites/${encodeURIComponent(invite.id)}`, { method: "DELETE", credentials: "include" });
      }
    }
  });
  await page.reload();
  await page.locator(".app-sidebar [data-action='nav-people']").click();
  await expect(page.locator(".people-page")).toBeVisible();

  await page.locator('[data-action="people-invite-open"]').click();
  const inviteModal = page.locator('[data-modal="people-invite"]');
  await expect(inviteModal).toBeVisible();
  await inviteModal.locator('[data-action="people-invite-create"]').click();

  const result = page.locator('[data-modal="people-invite-result"]');
  await expect(result).toBeVisible();
  await expect(result.locator(".invite-qr-svg")).toBeVisible();
  await expect(result.locator('[data-action="people-share"]')).toBeVisible();
  const firstCode = (await result.locator(".invite-code").innerText()).trim();
  expect(firstCode).toMatch(/^[A-Z2-9]{8}$/);
  await result.getByRole("button", { name: "Готово" }).click();
  await expect(result).toHaveCount(0);
  await expect(page.locator("[data-pending-invite]")).toHaveCount(1);

  await page.locator('[data-action="people-invite-replace"]').click();
  const replaced = page.locator('[data-modal="people-invite-result"]');
  await expect(replaced).toBeVisible();
  const secondCode = (await replaced.locator(".invite-code").innerText()).trim();
  expect(secondCode).not.toBe(firstCode);
  const oldStatus = await page.evaluate(async (code) => {
    const res = await fetch("/api/app/auth/invite/claim", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code, displayName: "Old code" }),
    });
    return res.status;
  }, firstCode);
  expect(oldStatus).toBe(400);
  await replaced.getByRole("button", { name: "Готово" }).click();
  await expect(page.locator("[data-modal='people-invite-result']")).toHaveCount(0);
  page.once("dialog", (dialog) => void dialog.accept());
  await page.locator('[data-action="people-invite-revoke"]').click();
  await expect(page.locator("[data-pending-invite]")).toHaveCount(0);
});

test("command palette keyboard Enter opens People", async ({ page }) => {
  await loginOwner(page);
  await page.keyboard.press("Control+k");
  const input = page.locator("#command-palette-input");
  await expect(input).toBeVisible();
  await input.fill("Люди");
  await input.press("Enter");
  await expect(page.locator(".people-page")).toBeVisible();
  await expect(page.locator(".topbar .title")).toContainText("Люди");
});

test("people palette click, deep link and manifest shortcut open People", async ({ page }) => {
  await loginOwner(page);
  await page.keyboard.press("Control+k");
  const input = page.locator("#command-palette-input");
  await input.fill("Люди");
  await page.locator('.ui-palette-item[data-id="nav:people"]').click();
  await expect(page.locator(".people-page")).toBeVisible();

  const spaceId = await page.evaluate(async () => {
    const res = await fetch("/api/app/spaces", { credentials: "include" });
    const body = (await res.json()) as { spaces: Array<{ id: string }> };
    return body.spaces[0]?.id ?? "";
  });
  expect(spaceId).not.toBe("");
  await page.goto(`/app/?tab=people&space=${encodeURIComponent(spaceId)}`);
  await expect(page.locator(".people-page")).toBeVisible();
  await page.goto("/app/?shortcut=people");
  await expect(page.locator(".people-page")).toBeVisible();
  await page.goto("/app/?tab=people&space=missing-space");
  await expect(page.locator(".people-page, .rooms-page").first()).toBeVisible();
  await expect(page.locator('[data-action="dev-login"]')).toHaveCount(0);
});
