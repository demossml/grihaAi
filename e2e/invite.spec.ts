import { expect, test, type Page } from "@playwright/test";

interface CreatedInvite {
  invite?: { code: string; expiresAt: string };
  error?: string;
}

async function loginOwner(page: Page): Promise<void> {
  await page.goto("/app/");
  await page.locator('[data-action="dev-login"]').click();
  await expect(page.locator(".thread-mode")).toBeVisible();
}

async function createInvite(page: Page, payload: Record<string, unknown> = {}): Promise<{ code: string; expiresAt: string }> {
  const result = await page.evaluate(async (body) => {
    const res = await fetch("/api/app/invites", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return (await res.json()) as CreatedInvite;
  }, payload);
  expect(result.error).toBeUndefined();
  expect(result.invite?.code).toMatch(/^[A-Z2-9]{8}$/);
  return result.invite!;
}

test("invite link registers a member without Telegram, name is required and member lands on rooms", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));

  await loginOwner(page);
  const roomStatus = await page.evaluate(async () => {
    const spacesRes = await fetch("/api/app/spaces", { credentials: "include" });
    const spacesBody = (await spacesRes.json()) as { spaces: Array<{ id: string }> };
    const spaceId = spacesBody.spaces[0]?.id;
    if (!spaceId) return 0;
    const res = await fetch(`/api/app/spaces/${encodeURIComponent(spaceId)}/rooms`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Общая комната E2E", visibility: "space" }),
    });
    return res.status;
  });
  expect(roomStatus).toBe(201);
  const created = await createInvite(page);
  const ttlMs = Date.parse(created.expiresAt) - Date.now();
  expect(ttlMs).toBeGreaterThan(23 * 3_600_000);
  expect(ttlMs).toBeLessThanOrEqual(24 * 3_600_000 + 5_000);

  await page.context().clearCookies();
  await page.goto(`/app/?invite=${encodeURIComponent(created.code)}`);
  await expect(page.locator("#invite-code")).toHaveValue(created.code);
  await expect(page.locator("#invite-name")).toBeVisible();

  // Name is mandatory: no registration without it.
  await page.locator('[data-action="claim-invite"]').click();
  await expect(page.locator(".error-banner")).toContainText("Укажите, как к вам обращаться");
  await expect(page.locator(".bottomnav")).toHaveCount(0);

  await page.locator("#invite-name").fill("Анна");
  await page.locator('[data-action="claim-invite"]').click();
  await expect(page.locator(".rooms-page")).toBeVisible();
  await expect(page.locator(".bottomnav")).toBeVisible();
  await expect(page.locator('.bottomnav [data-action="nav"][data-screen="rooms"]')).toBeVisible();
  await expect(page.locator('.bottomnav [data-action="nav"][data-screen="chat"]')).toHaveCount(0);
  await expect(page.locator('.bottomnav [data-action="nav"][data-screen="tasks"]')).toHaveCount(0);
  await expect(page.locator('[data-action="open-create-room"]')).toHaveCount(0);
  expect(new URL(page.url()).searchParams.get("invite")).toBeNull();

  const state = await page.evaluate(async () => {
    const meRes = await fetch("/api/app/me", { credentials: "include" });
    const me = (await meRes.json()) as { user: { role: string; displayName?: string }; capabilities: string[] };
    const chat = await fetch("/api/app/chat", { credentials: "include" });
    const spaces = await fetch("/api/app/spaces", { credentials: "include" });
    const chatBody = (await chat.json()) as { error?: string; details?: { capability?: string } };
    return {
      me,
      chatStatus: chat.status,
      chatError: chatBody.error,
      chatCapability: chatBody.details?.capability,
      spacesStatus: spaces.status,
    };
  });
  expect(state.me.user.role).toBe("member");
  expect(state.me.user.displayName).toBe("Анна");
  expect(state.me.capabilities).toContain("rooms");
  expect(state.me.capabilities).not.toContain("chat");
  expect(state.me.capabilities).not.toContain("tasks");
  expect(state.chatStatus).toBe(403);
  expect(state.chatError).toBe("capability_denied");
  expect(state.chatCapability).toBe("chat");
  expect(state.spacesStatus).toBe(200);

  // Member can use rooms: open the shared room and send a message.
  const roomCard = page.locator(".room-card", { hasText: "Общая комната E2E" });
  await expect(roomCard).toBeVisible();
  await roomCard.click();
  await expect(page.locator(".thread-mode")).toBeVisible();
  await expect(page.locator('[data-action="room-invite"]')).toHaveCount(0);
  await page.locator('[data-action="room-members"]').click();
  await expect(page.locator("#room-member-select")).toHaveCount(0);
  await expect(page.locator('[data-action="room-member-add"]')).toHaveCount(0);
  await page.locator('[data-action="room-members"]').click();
  await page.locator("#composer-input").fill("Привет из комнаты");
  await page.locator("#send-btn").click();
  await expect(page.locator(".msg.user", { hasText: "Привет из комнаты" })).toBeVisible({ timeout: 5_000 });

  // Invalid code does not let anyone in.
  await page.context().clearCookies();
  await page.goto("/app/?invite=BADCODE1");
  await page.locator("#invite-name").fill("Пётр");
  await page.locator('[data-action="claim-invite"]').click();
  await expect(page.locator(".error-banner")).toContainText("Приглашение недействительно");
  await expect(page.locator(".bottomnav")).toHaveCount(0);
  expect(pageErrors).toEqual([]);
});

test("invite code can be entered manually; admin gets all resources but cannot create invite codes", async ({ page }) => {
  await loginOwner(page);
  const created = await createInvite(page, { role: "admin", ttlHours: 1 });

  await page.context().clearCookies();
  await page.goto("/app/");
  await expect(page.locator("#invite-code")).toBeVisible();
  await page.locator("#invite-code").fill(created.code);
  await page.locator("#invite-name").fill("Босс");
  await page.locator('[data-action="claim-invite"]').click();
  await expect(page.locator(".thread-mode")).toBeVisible();
  await page.locator('[data-action="chat-back"]').click();
  await expect(page.locator(".bottomnav")).toBeVisible();
  await expect(page.locator('.bottomnav [data-action="nav"][data-screen="chat"]')).toBeVisible();
  await expect(page.locator('.bottomnav [data-action="nav"][data-screen="rooms"]')).toBeVisible();

  const state = await page.evaluate(async () => {
    const meRes = await fetch("/api/app/me", { credentials: "include" });
    const me = (await meRes.json()) as { user: { role: string; displayName?: string }; capabilities: string[] };
    const inviteRes = await fetch("/api/app/invites", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    const inviteBody = (await inviteRes.json()) as { error?: string; details?: { capability?: string } };
    return { me, inviteStatus: inviteRes.status, inviteError: inviteBody.error, inviteCapability: inviteBody.details?.capability };
  });
  expect(state.me.user.role).toBe("admin");
  expect(state.me.user.displayName).toBe("Босс");
  expect(state.me.capabilities).toContain("chat");
  expect(state.me.capabilities).toContain("remote.control");
  expect(state.me.capabilities).not.toContain("invites.manage");
  expect(state.inviteStatus).toBe(403);
  expect(state.inviteError).toBe("capability_denied");
  expect(state.inviteCapability).toBe("invites.manage");
});

test("room invite keeps the invite space active instead of the previously selected one", async ({ page }) => {
  await loginOwner(page);
  const created = await page.evaluate(async () => {
    type PostBody = { space?: { id?: string }; room?: { id?: string }; token?: string };
    const post = async (url: string, body: unknown): Promise<{ status: number; body: PostBody }> => {
      const res = await fetch(url, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      return { status: res.status, body: (await res.json()) as PostBody };
    };
    const spaceA = await post("/api/app/spaces", { name: "Пространство A" });
    const spaceB = await post("/api/app/spaces", { name: "Пространство B" });
    const room = await post(`/api/app/spaces/${spaceB.body.space?.id ?? ""}/rooms`, { title: "Комната B", visibility: "space" });
    const invite = await post(`/api/app/rooms/${room.body.room?.id ?? ""}/invites`, { role: "editor", maxUses: 1 });
    return {
      spaceA: String(spaceA.body.space?.id ?? ""),
      spaceB: String(spaceB.body.space?.id ?? ""),
      roomId: String(room.body.room?.id ?? ""),
      token: String(invite.body.token ?? ""),
      statuses: [spaceA.status, spaceB.status, room.status, invite.status],
    };
  });
  expect(created.statuses).toEqual([201, 201, 201, 201]);
  await page.evaluate((spaceA) => localStorage.setItem("griha_active_space", spaceA), created.spaceA);
  await page.goto(`/app/?e2e=room-invite#invite=${encodeURIComponent(created.token)}`);
  await expect(page.locator(".thread-mode")).toBeVisible();
  await expect(page.locator(".room-title-line", { hasText: "Комната B" })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("griha_active_space"))).toBe(created.spaceB);
});
