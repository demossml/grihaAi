import { Hono } from "hono";
import type { SecretaryStore } from "@griha/secretary-data";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";
import {
  getSecretaryRoomContextPayload,
  getSecretaryRoomMediaPayload,
  listSecretaryRoomsPayload,
  searchSecretaryRoomsPayload,
} from "../../app/rooms/secretary-context.js";

function errorStatus(code: string): number {
  if (code === "capability_denied" || code === "cross_room_access_disabled") return 403;
  if (code === "room_not_found" || code === "message_not_found") return 404;
  if (code === "validation_error") return 400;
  return 400;
}

function sendPayload(c: { json: (body: unknown, status?: number) => Response }, payload: Record<string, unknown>): Response {
  if (payload.ok === false) throw new AppError(errorStatus(String(payload.error ?? "validation_error")), String(payload.error ?? "validation_error"));
  return c.json(payload);
}

export function createSecretaryRoomRoutes(store: SecretaryStore): Hono {
  const app = new Hono();

  app.get("/", (c) => {
    try {
      const user = appUser(c);
      return sendPayload(c, listSecretaryRoomsPayload(store, user, {
        limit: c.req.query("limit"),
        includeArchived: c.req.query("includeArchived"),
      }));
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/search", (c) => {
    try {
      const user = appUser(c);
      return sendPayload(c, searchSecretaryRoomsPayload(store, user, {
        query: c.req.query("q") ?? c.req.query("query") ?? "",
        roomId: c.req.query("roomId"),
        from: c.req.query("from"),
        to: c.req.query("to"),
        limit: c.req.query("limit"),
      }));
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/:roomId/context", (c) => {
    try {
      const user = appUser(c);
      return sendPayload(c, getSecretaryRoomContextPayload(store, user, {
        roomId: c.req.param("roomId"),
        from: c.req.query("from"),
        to: c.req.query("to"),
        before: c.req.query("before"),
        beforeId: c.req.query("beforeId"),
        limit: c.req.query("limit"),
      }));
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/:roomId/messages/:messageId/media", (c) => {
    try {
      const user = appUser(c);
      return sendPayload(c, getSecretaryRoomMediaPayload(store, user, {
        roomId: c.req.param("roomId"),
        messageId: c.req.param("messageId"),
      }));
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  return app;
}
