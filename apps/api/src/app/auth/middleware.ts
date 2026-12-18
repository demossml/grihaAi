import type { MiddlewareHandler } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import type { AuthSession, User } from "@griha/secretary-core";
import type { SecretaryStore } from "@griha/secretary-data";

export const APP_SESSION_COOKIE = "griha_app_session";

declare module "hono" {
  interface ContextVariableMap {
    appUser?: User;
    appSession?: AuthSession;
  }
}


export function setSessionCookie(c: Parameters<typeof setCookie>[0], token: string, expiresAt: string): void {
  const maxAge = Math.max(0, Math.floor((Date.parse(expiresAt) - Date.now()) / 1000));
  setCookie(c, APP_SESSION_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "Lax",
    path: "/",
    maxAge,
  });
}

export function clearSessionCookie(c: Parameters<typeof deleteCookie>[0]): void {
  deleteCookie(c, APP_SESSION_COOKIE, { path: "/" });
}

export function requireAppSession(store: SecretaryStore): MiddlewareHandler {
  return async (c, next) => {
    const token = getCookie(c, APP_SESSION_COOKIE);
    if (!token) {
      return c.json({ ok: false, error: "app_auth_required" }, 401);
    }
    const found = store.getSession(token);
    if (!found) {
      clearSessionCookie(c);
      return c.json({ ok: false, error: "app_auth_required" }, 401);
    }
    c.set("appUser", found.user);
    c.set("appSession", found.session);
    await next();
  };
}

export function appUser(c: { get: (key: "appUser") => User | undefined }): User {
  const user = c.get("appUser");
  if (!user) throw new Error("app user missing");
  return user;
}
