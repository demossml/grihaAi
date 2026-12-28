/** Space people directory actions: add existing users, invite/revoke, person profile edits. */
import { state } from "../state.js";
import type { PeopleAccessLinkResult, PeopleFilter, PeopleInviteResult } from "../types.js";

export interface PeopleActionContext {
  apiFetch: <T>(path: string, options?: RequestInit) => Promise<T>;
  render: () => void;
  toast: (text: string, kind?: "ok" | "error") => void;
  loadPeople: () => Promise<void>;
  loadPeopleCandidates: () => Promise<void>;
  openRoom: (id: string) => Promise<void>;
  openScreen: (screen: "rooms") => Promise<void>;
}

function currentSpaceId(): string {
  return state.peopleData?.space.id ?? state.activeSpaceId ?? "";
}

function pwaAppUrl(param: "invite" | "reentry", value: string): string {
  const base = state.meta?.appBaseUrl?.trim().replace(/\/+$/, "");
  if (base) {
    if (/\/app$/i.test(base)) return `${base}/?${param}=${encodeURIComponent(value)}`;
    try {
      const parsed = new URL(base);
      if (parsed.pathname === "" || parsed.pathname === "/") return `${parsed.origin}/app/?${param}=${encodeURIComponent(value)}`;
    } catch {
      /* fall through to current origin */
    }
    return `${base}/?${param}=${encodeURIComponent(value)}`;
  }
  const prefix = location.pathname.startsWith("/pult/app") ? "/pult/app/" : "/app/";
  return `${location.origin}${prefix}?${param}=${encodeURIComponent(value)}`;
}

function pwaInviteUrl(code: string): string {
  return pwaAppUrl("invite", code);
}

function pwaReentryUrl(token: string): string {
  return pwaAppUrl("reentry", token);
}

let inviteReplaceInFlight = false;

function selectedValues(selector: string): string[] {
  return [...document.querySelectorAll<HTMLInputElement>(selector)]
    .filter((input) => input.checked && !input.disabled)
    .map((input) => input.value)
    .filter(Boolean);
}

export async function handlePeopleAction(action: string, el: HTMLElement, ctx: PeopleActionContext): Promise<boolean> {
  const isAdmin = state.me?.user.role === "owner" || state.me?.user.role === "admin";
  const spaceId = currentSpaceId();
  switch (action) {
    case "nav-people": {
      if (!isAdmin) {
        ctx.toast("Недоступно для вашей роли", "error");
        return true;
      }
      state.roomsTab = "people";
      state.peopleModal = null;
      state.selectedPersonId = null;
      await ctx.openScreen("rooms");
      return true;
    }
    case "switch-rooms-tab": {
      if (!isAdmin) return true;
      const tab = el.dataset.tab === "people" ? "people" : "rooms";
      state.roomsTab = tab;
      if (tab === "people") await ctx.loadPeople();
      ctx.render();
      return true;
    }
    case "people-refresh": {
      await ctx.loadPeople();
      ctx.render();
      return true;
    }
    case "people-filter": {
      const filter = el.dataset.filter as PeopleFilter | undefined;
      if (filter === "all" || filter === "admins" || filter === "members" || filter === "viewers" || filter === "no_rooms") {
        state.peopleFilter = filter;
        state.peopleModal = null;
        state.selectedPersonId = null;
        ctx.render();
      }
      return true;
    }
    case "people-close-modal": {
      if (state.peopleModal === "invite-result") state.peopleInviteResult = null;
      if (state.peopleModal === "reentry-result") state.peopleReentryResult = null;
      state.peopleModal = null;
      state.selectedPersonId = null;
      ctx.render();
      return true;
    }
    case "people-add-open": {
      if (!isAdmin || !spaceId) return true;
      await ctx.loadPeopleCandidates();
      state.peopleModal = "add";
      state.selectedPersonId = null;
      ctx.render();
      return true;
    }
    case "people-add-submit": {
      if (!isAdmin || !spaceId) return true;
      const userIds = selectedValues('input[name="people-candidate"]:checked');
      if (userIds.length === 0) {
        ctx.toast("Выберите хотя бы одного человека", "error");
        return true;
      }
      const roleSelect = document.getElementById("people-add-role") as HTMLSelectElement | null;
      const role = roleSelect?.value === "viewer" ? "viewer" : "member";
      const roomIds = selectedValues('input[name="people-add-room"]:checked');
      const res = await ctx.apiFetch<{ ok: true; added: string[] }>(`/spaces/${encodeURIComponent(spaceId)}/people`, {
        method: "POST",
        body: JSON.stringify({ userIds, role, ...(roomIds.length ? { roomIds } : {}) }),
      });
      state.peopleModal = null;
      await ctx.loadPeople();
      ctx.render();
      ctx.toast(`Добавлено: ${res.added.length}`);
      return true;
    }
    case "people-invite-open": {
      if (!state.peopleData?.canInvite || !spaceId) {
        ctx.toast("Коды приглашения создаёт суперадмин", "error");
        return true;
      }
      state.peopleModal = "invite";
      state.selectedPersonId = null;
      ctx.render();
      return true;
    }
    case "people-invite-create": {
      if (!isAdmin || !state.peopleData?.canInvite || !spaceId) return true;
      const roleSelect = document.getElementById("people-invite-role") as HTMLSelectElement | null;
      const ttlSelect = document.getElementById("people-invite-ttl") as HTMLSelectElement | null;
      const role = roleSelect?.value === "admin" ? "admin" : "member";
      const ttlHours = Number(ttlSelect?.value ?? "24") || 24;
      const roomIds = selectedValues('input[name="people-invite-room"]:checked');
      const res = await ctx.apiFetch<{ ok: true; invite: { id: string; code: string; expiresAt: string } }>("/invites", {
        method: "POST",
        body: JSON.stringify({ role, spaceId, ttlHours, ...(roomIds.length ? { roomIds } : {}) }),
      });
      const result: PeopleInviteResult = {
        code: res.invite.code,
        url: pwaInviteUrl(res.invite.code),
        expiresAt: res.invite.expiresAt,
        role,
        spaceName: state.peopleData?.space.name ?? "пространство",
        roomCount: roomIds.length,
      };
      state.peopleInviteResult = result;
      state.peopleModal = "invite-result";
      await ctx.loadPeople();
      ctx.render();
      return true;
    }
    case "people-copy": {
      const reentry = state.peopleModal === "reentry-result" ? state.peopleReentryResult : null;
      if (reentry) {
        try {
          await navigator.clipboard.writeText(reentry.url);
          ctx.toast("Ссылка для входа скопирована");
        } catch {
          ctx.toast("Не удалось скопировать", "error");
        }
        return true;
      }
      const result = state.peopleInviteResult;
      if (!result) return true;
      const text = el.dataset.kind === "code" ? result.code : result.url;
      try {
        await navigator.clipboard.writeText(text);
        ctx.toast(el.dataset.kind === "code" ? "Код скопирован" : "Ссылка скопирована");
      } catch {
        ctx.toast("Не удалось скопировать", "error");
      }
      return true;
    }
    case "people-share": {
      const reentry = state.peopleModal === "reentry-result" ? state.peopleReentryResult : null;
      if (reentry) {
        const share = (navigator as Navigator & { share?: (data: { title?: string; text?: string; url?: string }) => Promise<void> }).share;
        if (typeof share === "function") {
          try {
            await share.call(navigator, {
              title: "Вход в Гришу",
              text: `Персональная ссылка для входа${reentry.displayName ? ` для ${reentry.displayName}` : ""}. Откройте её — вход выполнится автоматически:`,
              url: reentry.url,
            });
            ctx.toast("Ссылка отправлена");
            return true;
          } catch (error) {
            if (error instanceof DOMException && error.name === "AbortError") return true;
          }
        }
        try {
          await navigator.clipboard.writeText(reentry.url);
          ctx.toast("Ссылка для входа скопирована — можно вставить в чат");
        } catch {
          ctx.toast("Не удалось поделиться", "error");
        }
        return true;
      }
      const result = state.peopleInviteResult;
      if (!result) return true;
      const share = (navigator as Navigator & { share?: (data: { title?: string; text?: string; url?: string }) => Promise<void> }).share;
      if (typeof share === "function") {
        try {
          await share.call(navigator, {
            title: "Приглашение в Гришу",
            text: `Код приглашения: ${result.code}. Откройте ссылку и укажите имя:`,
            url: result.url,
          });
          ctx.toast("Приглашение отправлено");
          return true;
        } catch (error) {
          if (error instanceof DOMException && error.name === "AbortError") return true;
        }
      }
      try {
        await navigator.clipboard.writeText(`${result.url}\nКод: ${result.code}`);
        ctx.toast("Ссылка и код скопированы — можно вставить в чат");
      } catch {
        ctx.toast("Не удалось поделиться", "error");
      }
      return true;
    }
    case "people-invite-replace": {
      if (!isAdmin || !spaceId || !state.peopleData?.canInvite) return true;
      if (inviteReplaceInFlight) return true;
      const inviteId = el.dataset.id ?? "";
      const pending = state.peopleData.pendingInvites.find((item) => item.id === inviteId);
      if (!pending) return true;
      const spaceName = state.peopleData.space.name;
      inviteReplaceInFlight = true;
      try {
        const res = await ctx.apiFetch<{ ok: true; invite: { id: string; code: string; expiresAt: string } }>("/invites", {
          method: "POST",
          body: JSON.stringify({ role: pending.role, spaceId, ttlHours: 24, ...(pending.roomIds.length ? { roomIds: pending.roomIds } : {}) }),
        });
        let revoked = true;
        try {
          await ctx.apiFetch(`/invites/${encodeURIComponent(inviteId)}`, { method: "DELETE" });
        } catch {
          revoked = false;
        }
        const result: PeopleInviteResult = {
          code: res.invite.code,
          url: pwaInviteUrl(res.invite.code),
          expiresAt: res.invite.expiresAt,
          role: pending.role,
          spaceName,
          roomCount: pending.roomIds.length,
        };
        const sameSpace =
          state.screen === "rooms" &&
          state.roomsTab === "people" &&
          state.activeSpaceId === spaceId &&
          state.peopleData?.space.id === spaceId;
        if (!sameSpace) {
          ctx.toast(`Новый код создан: ${res.invite.code}. Ссылка: ${result.url}`, "error");
          return true;
        }
        state.peopleInviteResult = result;
        state.peopleModal = "invite-result";
        ctx.render();
        await ctx.loadPeople();
        const stillActive =
          state.screen === "rooms" &&
          state.roomsTab === "people" &&
          state.activeSpaceId === spaceId &&
          state.peopleData?.space.id === spaceId &&
          state.peopleModal === "invite-result" &&
          state.peopleInviteResult?.code === res.invite.code;
        if (!stillActive) {
          ctx.toast(`Новый код создан: ${res.invite.code}. Ссылка: ${result.url}`, "error");
          return true;
        }
        ctx.render();
        ctx.toast(revoked ? "Старый код отозван, создан новый" : "Новый код создан, но старый не удалось отозвать");
        return true;
      } finally {
        inviteReplaceInFlight = false;
      }
    }
    case "people-invite-revoke": {
      if (!isAdmin || !spaceId) return true;
      const inviteId = el.dataset.id ?? "";
      if (!inviteId) return true;
      if (!window.confirm("Отозвать это приглашение? Код перестанет работать.")) return true;
      await ctx.apiFetch(`/invites/${encodeURIComponent(inviteId)}`, { method: "DELETE" });
      await ctx.loadPeople();
      ctx.render();
      ctx.toast("Приглашение отозвано");
      return true;
    }
    case "person-rooms-focus": {
      const rooms = document.querySelector<HTMLElement>(".people-sheet .person-rooms");
      rooms?.scrollIntoView({ block: "center", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
      const first = rooms?.querySelector<HTMLInputElement>('input[data-change="person-room-toggle"]:not([disabled])');
      first?.focus({ preventScroll: true });
      return true;
    }
    case "person-reentry-link": {
      if (!isAdmin) return true;
      const userId = el.dataset.id ?? "";
      if (!userId) return true;
      const person = state.peopleData?.members.find((member) => member.userId === userId);
      if (!person) return true;
      const res = await ctx.apiFetch<{ ok: true; link: { code: string; expiresAt: string; maxUses: number } }>(`/members/${encodeURIComponent(userId)}/reentry-link`, {
        method: "POST",
        body: JSON.stringify({ ttlHours: 24, maxUses: 2 }),
      });
      const result: PeopleAccessLinkResult = {
        url: pwaReentryUrl(res.link.code),
        expiresAt: res.link.expiresAt,
        maxUses: res.link.maxUses,
        displayName: person.displayName,
      };
      state.peopleReentryResult = result;
      state.peopleModal = "reentry-result";
      state.selectedPersonId = null;
      ctx.render();
      return true;
    }
    case "person-open": {
      const userId = el.dataset.id ?? "";
      if (!userId || !isAdmin) return true;
      state.selectedPersonId = userId;
      state.peopleModal = "person";
      ctx.render();
      return true;
    }
    case "person-role-save": {
      if (!isAdmin || !spaceId) return true;
      const userId = el.dataset.id ?? "";
      const roleSelect = document.getElementById("person-role") as HTMLSelectElement | null;
      const role = roleSelect?.value === "viewer" ? "viewer" : "member";
      if (!userId) return true;
      await ctx.apiFetch(`/spaces/${encodeURIComponent(spaceId)}/members/${encodeURIComponent(userId)}`, {
        method: "PATCH",
        body: JSON.stringify({ role }),
      });
      await ctx.loadPeople();
      ctx.render();
      ctx.toast("Роль обновлена");
      return true;
    }
    case "person-remove": {
      if (!isAdmin || !spaceId) return true;
      const userId = el.dataset.id ?? "";
      if (!userId) return true;
      if (!window.confirm("Удалить человека из пространства? Он потеряет доступ к его комнатам.")) return true;
      await ctx.apiFetch(`/spaces/${encodeURIComponent(spaceId)}/members/${encodeURIComponent(userId)}`, { method: "DELETE" });
      state.peopleModal = null;
      state.selectedPersonId = null;
      await ctx.loadPeople();
      ctx.render();
      ctx.toast("Человек удалён из пространства");
      return true;
    }
    case "person-direct": {
      if (!isAdmin || !spaceId) return true;
      const userId = el.dataset.id ?? "";
      if (!userId) return true;
      const res = await ctx.apiFetch<{ ok: true; room: { id: string } }>(`/spaces/${encodeURIComponent(spaceId)}/direct`, {
        method: "POST",
        body: JSON.stringify({ userId }),
      });
      state.peopleModal = null;
      state.selectedPersonId = null;
      await ctx.openRoom(res.room.id);
      return true;
    }
    default:
      return false;
  }
}
