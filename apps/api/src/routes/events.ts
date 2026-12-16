import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import type { GrihaEnvironmentDescriptor } from "@griha/shared-types";
import { requireAnyAuth, requireScope } from "../auth.js";
import type { ControlPlaneProvider } from "../types.js";
import type { AuthStore } from "../auth-store.js";
import { loadEnvironment } from "../environment.js";

/**
 * Environment identity + durable event stream.
 * GET /api/events?since=N returns events after cursor N (JSON). With
 * `Accept: text/event-stream` it streams new events with SSE; clients resync
 * by reconnecting with the last seq they processed.
 */
export function eventsRoutes(
  provider: ControlPlaneProvider,
  apiKey: string | undefined,
  authStore: AuthStore | undefined,
  environmentOverride?: GrihaEnvironmentDescriptor,
): Hono {
  const app = new Hono();
  app.use("*", requireAnyAuth(apiKey, authStore));

  app.get("/environment", requireScope("read"), async (c) =>
    c.json(environmentOverride ?? loadEnvironment()),
  );

  app.get("/events", requireScope("read"), async (c) => {
    const since = Number(c.req.query("since") ?? "0");
    const limit = Math.min(Number(c.req.query("limit") ?? "500") || 500, 1000);
    const startSeq = Number.isFinite(since) && since >= 0 ? Math.floor(since) : 0;
    const accept = c.req.header("Accept") ?? "";
    if (!accept.includes("text/event-stream")) {
      const events = provider.listEvents ? await provider.listEvents(startSeq, limit) : [];
      return c.json({ cursor: events.at(-1)?.seq ?? startSeq, events });
    }
    return streamSSE(c, async (stream) => {
      let cursor = startSeq;
      let closed = false;
      stream.onAbort(() => {
        closed = true;
      });
      while (!closed) {
        const events = provider.listEvents ? await provider.listEvents(cursor, limit) : [];
        for (const event of events) {
          await stream.writeSSE({
            event: "domain",
            id: String(event.seq),
            data: JSON.stringify(event),
          });
          cursor = event.seq;
        }
        if (events.length === 0) {
          await stream.writeSSE({ event: "heartbeat", data: "{}" });
        }
        await stream.sleep(1000);
      }
    });
  });

  return app;
}
